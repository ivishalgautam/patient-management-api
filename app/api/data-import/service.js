"use strict";
// Bulk import from another practice system (Dentee or any spreadsheet):
// the file is read into rows (preview), the user maps columns to fields,
// then rows are imported as patients, treatments or payments. Every row runs
// in its own savepoint, so a bad row is reported and skipped without
// undoing the rest; a dry run does all the work and rolls it back.
import xlsx from "xlsx";
import slugify from "slugify";
import { sequelize } from "../../db/postgres.js";
import { select, one } from "../../db/sql.js";
import { badRequest, notFound } from "../../lib/app-error.js";
import table from "../../db/models.js";
import { credentialGenerator } from "../../helpers/credential-generator.js";
import { KINDS, guessKind, suggestMapping } from "./fields.js";

export const MAX_ROWS = 20000;

// --- reading the file -------------------------------------------------------------

export function readWorkbook(buffer) {
  // raw: CSV text stays text (no US-style date guessing). Real Excel date
  // cells arrive as Date objects and become yyyy-mm-dd.
  const workbook = xlsx.read(buffer, { type: "buffer", cellDates: true, raw: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw badRequest("The file has no sheets.");
  const rows = xlsx.utils.sheet_to_json(sheet, { raw: true, defval: "" }).map((row) =>
    Object.fromEntries(Object.entries(row).map(([k, v]) => [k.trim(), cellText(v)])),
  );
  if (!rows.length) throw badRequest("The first sheet is empty.");
  if (rows.length > MAX_ROWS) throw badRequest(`Import at most ${MAX_ROWS} rows at a time.`);
  const headers = Object.keys(rows[0]).filter((h) => !h.startsWith("__EMPTY"));
  const kind = guessKind(headers);
  return {
    headers,
    rows,
    kind,
    suggestions: Object.fromEntries(Object.keys(KINDS).map((k) => [k, suggestMapping(k, headers)])),
  };
}

function cellText(v) {
  if (v instanceof Date) {
    // Excel dates are local midnight; nudge by 12h so time zones can't shift the day.
    const d = new Date(v.getTime() + 12 * 3600 * 1000);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  return v == null ? "" : String(v).trim();
}

export const describeKinds = () =>
  Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, { label: v.label, fields: v.fields.map(({ key, label }) => ({ key, label })) }]));

// --- value parsing ----------------------------------------------------------------

const text = (v) => {
  const s = String(v ?? "").trim();
  return s && s !== "-" && s.toLowerCase() !== "na" ? s : null;
};
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, "0");

// Accepts 2026-12-16, 16-Dec-2026, 16 Dec 2026, 16/12/2026 and 16-12-26
// (day first, as Indian clinics write dates).
export function parseDate(v) {
  const s = text(v);
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[\s\-/.]([A-Za-z]{3})[A-Za-z]*[\s\-/.,]+(\d{2,4})/);
  if (m) return valid(year(m[3]), MONTHS[m[2].toLowerCase()], +m[1]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) return valid(year(m[3]), +m[2], +m[1]);
  return null;
}
const year = (y) => (y.length === 2 ? 2000 + Number(y) - (Number(y) > 50 ? 100 : 0) : Number(y));
function valid(y, mo, d) {
  if (!mo || mo > 12 || !d || d > 31 || y < 1900 || y > 2100) return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCDate() === d ? `${y}-${pad(mo)}-${pad(d)}` : null;
}

export function parseMoney(v) {
  const s = text(v);
  if (!s) return 0;
  const n = Number(s.replace(/[₹,\s]|rs\.?|inr/gi, ""));
  return Number.isFinite(n) ? Math.round(n) : NaN;
}

export function parseGender(v) {
  const s = (text(v) ?? "").toLowerCase();
  if (/^(f|female|mrs\.?|ms\.?|miss|woman|girl)$/.test(s)) return "female";
  if (/^(m|male|mr\.?|man|boy|master)$/.test(s)) return "male";
  return s ? "other" : "";
}

export function parseMobile(v) {
  let digits = String(v ?? "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

const PAY_MODES = { cash: "cash", upi: "upi", gpay: "upi", "google pay": "upi", paytm: "upi", phonepe: "upi" };
const payMode = (v) => PAY_MODES[(text(v) ?? "").toLowerCase()] ?? (text(v) ? "other" : "cash");

const ageToDob = (age, today) => {
  const n = Number.parseInt(age, 10);
  if (!Number.isFinite(n) || n < 0 || n > 120) return null;
  return `${Number(today.slice(0, 4)) - n}-01-01`;
};

// --- running ----------------------------------------------------------------------

class DryRun extends Error {
  constructor(result) {
    super("dry run");
    this.result = result;
  }
}

export async function runImport(ctx, actor, { kind, clinic_id, mapping, rows, fallback_service_id, dry_run }) {
  if (!KINDS[kind]) throw badRequest("Unknown import type.");
  if (rows.length > MAX_ROWS) throw badRequest(`Import at most ${MAX_ROWS} rows at a time.`);
  const clinic = await one(`SELECT id, practice_id FROM clinics WHERE id = :id`, { id: clinic_id });
  if (!clinic || clinic.practice_id !== ctx.practiceId) throw notFound("Clinic not found.");
  if (!mapping.case_number) throw badRequest("Map the case number column; it links patients, treatments and payments.");

  const get = (row, key) => (mapping[key] ? row[mapping[key]] : undefined);
  const env = { ctx, actor, clinic, get, fallback_service_id, today: new Date().toISOString().slice(0, 10) };
  const importRow = { patients: importPatient, treatments: importTreatment, payments: importPayment }[kind];
  const result = { kind, total: rows.length, created: 0, updated: 0, skipped: 0, errors: [] };

  try {
    await sequelize.transaction(async (transaction) => {
      env.transaction = transaction;
      env.cache = { services: new Map(), patients: new Map() };
      for (let i = 0; i < rows.length; i++) {
        try {
          // Savepoint: a failed row doesn't poison the transaction.
          const outcome = await sequelize.transaction({ transaction }, (sp) => importRow(rows[i], { ...env, transaction: sp }));
          result[outcome] += 1;
        } catch (error) {
          result.skipped += 1;
          if (result.errors.length < 200) result.errors.push({ row: i + 2, message: error.message });
        }
      }
      if (dry_run) throw new DryRun(result);
    });
  } catch (error) {
    if (error instanceof DryRun) return { ...error.result, dry_run: true };
    throw error;
  }
  return { ...result, dry_run: false };
}

const rowError = (message) => new Error(message);

async function findPatient(env, caseNumber) {
  const key = caseNumber.toLowerCase();
  if (env.cache.patients.has(key)) return env.cache.patients.get(key);
  const row = await one(
    `SELECT p.id, p.user_id FROM patients p WHERE p.practice_id = :practiceId AND lower(p.case_number) = :key`,
    { practiceId: env.ctx.practiceId, key },
    { transaction: env.transaction },
  );
  if (row) env.cache.patients.set(key, row);
  return row;
}

async function importPatient(row, env) {
  const { get, transaction } = env;
  const caseNumber = text(get(row, "case_number"));
  if (!caseNumber) throw rowError("Case number is empty.");
  const fullname =
    text(get(row, "fullname")) ?? [text(get(row, "first_name")), text(get(row, "last_name"))].filter(Boolean).join(" ").trim();
  if (!fullname) throw rowError("Name is empty.");
  const mobile = parseMobile(get(row, "mobile"));
  const email = text(get(row, "email"));
  const dob = parseDate(get(row, "dob")) ?? ageToDob(get(row, "age"), env.today);
  const alerts = (text(get(row, "medical_alerts")) ?? "")
    .split(/[,;|/]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const profile = {
    aadhaar: text(get(row, "aadhaar"))?.replace(/\s/g, "") ?? null,
    occupation: text(get(row, "occupation")),
    address: text(get(row, "address")),
    city: text(get(row, "city")),
    state: text(get(row, "state")),
    pincode: text(get(row, "pincode")),
    registered_on: parseDate(get(row, "registered_on")),
    source: text(get(row, "referral_source")),
    alerts,
  };

  const existing = await findPatient(env, caseNumber);
  if (existing) {
    // Fill gaps only: never overwrite what the clinic has already edited here.
    await sequelize.query(
      `UPDATE patients SET aadhaar = coalesce(aadhaar, :aadhaar), occupation = coalesce(occupation, :occupation),
              address = coalesce(address, :address), city = coalesce(city, :city), state = coalesce(state, :state),
              pincode = coalesce(pincode, :pincode), registered_on = coalesce(registered_on, :registered_on),
              source = CASE WHEN coalesce(source, '') = '' THEN coalesce(:source, '') ELSE source END,
              medical_alerts = CASE WHEN cardinality(medical_alerts) = 0 THEN ARRAY[:alerts]::text[] ELSE medical_alerts END,
              updated_at = now()
        WHERE id = :id`,
      { replacements: { ...profile, alerts: alerts.length ? alerts : [null], id: existing.id }, transaction },
    );
    await sequelize.query(`UPDATE patients SET medical_alerts = array_remove(medical_alerts, NULL) WHERE id = :id`, {
      replacements: { id: existing.id },
      transaction,
    });
    return "updated";
  }

  if (!mobile) throw rowError("Mobile number is missing or not valid.");
  const number = await table.PatientSequenceModel.next({ transaction });
  const { username, password } = credentialGenerator(number, fullname, mobile);
  const user = await table.UserModel.create(
    {
      body: {
        username,
        password,
        fullname,
        email: email ?? "",
        mobile_number: mobile,
        country_code: "91",
        gender: parseGender(get(row, "gender")),
        dob,
        role: "patient",
      },
    },
    { transaction },
  );
  const patient = await table.PatientModel.create({ body: { source: profile.source ?? "" } }, user.id, {
    transaction,
    practiceId: env.ctx.practiceId,
  });
  await sequelize.query(
    `UPDATE patients SET case_number = :caseNumber, aadhaar = :aadhaar, occupation = :occupation, address = :address,
            city = :city, state = :state, pincode = :pincode, registered_on = :registered_on,
            medical_alerts = array_remove(ARRAY[:alerts]::text[], NULL), imported_at = now()
      WHERE id = :id`,
    { replacements: { ...profile, caseNumber, alerts: alerts.length ? alerts : [null], id: patient.id }, transaction },
  );
  const mapped = await table.ClinicPatientMapModel.getByClinicPatientId(patient.id, env.clinic.id);
  if (!mapped) await table.ClinicPatientMapModel.create(patient.id, env.clinic.id, { transaction });
  env.cache.patients.set(caseNumber.toLowerCase(), { id: patient.id, user_id: user.id });
  return "created";
}

async function patientFor(row, env) {
  const caseNumber = text(env.get(row, "case_number"));
  if (!caseNumber) throw rowError("Case number is empty.");
  const patient = await findPatient(env, caseNumber);
  if (!patient) throw rowError(`No patient with case number ${caseNumber}; import patients first.`);
  const mapped = await table.ClinicPatientMapModel.getByClinicPatientId(patient.id, env.clinic.id);
  if (!mapped) await table.ClinicPatientMapModel.create(patient.id, env.clinic.id, { transaction: env.transaction });
  return patient;
}

async function serviceFor(name, env) {
  const key = slugify(name ?? "", { lower: true, strict: true });
  if (env.cache.services.has(key)) return env.cache.services.get(key);
  let service = key
    ? await one(`SELECT id, name FROM services WHERE slug = :key OR lower(name) = lower(:name) LIMIT 1`, { key, name })
    : null;
  if (!service && env.fallback_service_id) {
    service = await one(`SELECT id, name FROM services WHERE id = :id`, { id: env.fallback_service_id });
  }
  if (!service) throw rowError(`No treatment called "${name}" in the catalogue; pick a fallback treatment.`);
  env.cache.services.set(key, service);
  return service;
}

const DONE = /^(completed?|done|closed?|finished)$/i;

async function importTreatment(row, env) {
  const { get, transaction } = env;
  const patient = await patientFor(row, env);
  const name = text(get(row, "treatment"));
  if (!name) throw rowError("Treatment is empty.");
  const service = await serviceFor(name, env);
  const cost = parseMoney(get(row, "cost"));
  if (Number.isNaN(cost) || cost < 0) throw rowError("Cost is not a number.");
  const date = parseDate(get(row, "date"));
  const status = text(get(row, "status"));
  const closed = !status || DONE.test(status);
  const teeth = (text(get(row, "teeth")) ?? "")
    .split(/[^0-9]+/)
    .filter((t) => /^[1-8][1-8]$/.test(t))
    .map((tooth) => ({ tooth, color: "#E5484D" }));
  const notes = [
    service.name.toLowerCase() !== name.toLowerCase() ? `Imported as "${name}"` : null,
    text(get(row, "notes")),
  ]
    .filter(Boolean)
    .map((note) => ({ note }));

  const treatment = await table.TreatmentModel.create(
    { user_data: env.actor },
    { patient_id: patient.id, clinic_id: env.clinic.id, service_id: service.id },
    { transaction },
  );
  await sequelize.query(
    `UPDATE treatments SET status = :status, created_at = coalesce(:date::timestamptz, created_at) WHERE id = :id`,
    { replacements: { status: closed ? "close" : "active", date, id: treatment.id }, transaction },
  );
  const plan = await table.TreatmentPlanModel.create(
    { user_data: env.actor, body: { treatment_id: treatment.id, patient_id: patient.id, affected_tooths: teeth, total_cost: cost, notes } },
    { transaction },
  );
  if (date) {
    await sequelize.query(`UPDATE treatment_plans SET created_at = :date::timestamptz WHERE id = :id`, {
      replacements: { date, id: plan.id },
      transaction,
    });
  }
  return "created";
}

// A payment pays off the patient's oldest unpaid treatments at the clinic;
// anything left over becomes advance credit in the ledger.
async function importPayment(row, env) {
  const { get, transaction } = env;
  const patient = await patientFor(row, env);
  const amount = parseMoney(get(row, "amount"));
  if (Number.isNaN(amount) || amount <= 0) throw rowError("Amount is empty or not a number.");
  const date = parseDate(get(row, "date"));
  const method = payMode(get(row, "mode"));
  const remarks = [text(get(row, "reference")), text(get(row, "notes"))].filter(Boolean).join(" · ").slice(0, 255);

  const open = await select(
    `SELECT t.id,
            coalesce((SELECT sum(tp.total_cost) FROM treatment_plans tp WHERE tp.treatment_id = t.id), 0)
          - coalesce((SELECT sum(p.amount_paid) FROM treatment_payments p WHERE p.treatment_id = t.id), 0) AS due
       FROM treatments t WHERE t.patient_id = :patientId AND t.clinic_id = :clinicId
      ORDER BY t.created_at`,
    { patientId: patient.id, clinicId: env.clinic.id },
    { transaction },
  );
  let left = amount;
  for (const t of open) {
    const due = Number(t.due);
    if (left <= 0 || due <= 0) continue;
    const pay = Math.min(due, left);
    const payment = await table.TreatmentPaymentModel.create(
      {
        user_data: env.actor,
        body: { treatment_id: t.id, payment_type: pay === due ? "full" : "installment", payment_method: method, amount_paid: pay, remarks },
      },
      { transaction },
    );
    if (date) {
      await sequelize.query(`UPDATE treatment_payments SET created_at = :date::timestamptz WHERE id = :id`, {
        replacements: { date, id: payment.id },
        transaction,
      });
    }
    left -= pay;
  }
  if (left > 0) {
    await table.LedgerModel.create(
      {
        user_data: env.actor,
        body: {
          clinic_id: env.clinic.id,
          patient_id: patient.id,
          reference_type: "adjustment",
          entry_type: "credit",
          amount: left,
          description: `Imported payment${remarks ? ` (${remarks})` : ""}${date ? ` of ${date}` : ""}`,
        },
      },
      transaction,
    );
  }
  return "created";
}
