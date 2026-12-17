"use strict";
// Consent forms. A consent is the template text filled in for one patient,
// frozen at creation, then signed (typed name + drawn signature) through a
// link: on the clinic's tablet or sent to the patient. Only the link
// token's hash is stored.
import crypto from "crypto";
import { select, one, exec } from "../../db/sql.js";
import config from "../../config/index.js";
import { badRequest, conflict, notFound } from "../../lib/app-error.js";

const LINK_DAYS = 14;
const hash = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");

export const DEFAULT_TEMPLATES = [
  {
    name: "General treatment consent",
    body: `I, {{patient_name}}, agree to dental examination and treatment at {{clinic_name}} by {{doctor_name}} and the clinic team.

The proposed treatment ({{treatment}}), its benefits, risks, costs and the alternatives, including no treatment, have been explained to me in a language I understand, and I have been able to ask questions.

I understand that dentistry is not an exact science and that results cannot be guaranteed. I agree to follow the instructions given to me and to tell the clinic about any change in my health or medicines.`,
  },
  {
    name: "Tooth extraction",
    body: `I, {{patient_name}}, consent to the removal of tooth/teeth {{teeth}} by {{doctor_name}} at {{clinic_name}}.

I understand the possible complications, including pain, swelling, bruising, bleeding, infection, dry socket, damage to nearby teeth or fillings, numbness or tingling of the lip, chin or tongue (usually temporary, rarely permanent), sinus involvement for upper teeth, and jaw stiffness.

I have disclosed my medical history and all medicines I take, including blood thinners. I will follow the after-care instructions given to me.`,
  },
  {
    name: "Root canal treatment",
    body: `I, {{patient_name}}, consent to root canal treatment of tooth/teeth {{teeth}} at {{clinic_name}}.

I understand that root canal treatment has a high but not complete success rate; that instruments can occasionally separate inside the canal; that the tooth may need retreatment, surgery or extraction in future; and that a crown is usually needed afterwards to protect the tooth from fracture.

Alternatives, including extraction, have been explained to me.`,
  },
  {
    name: "Dental implant",
    body: `I, {{patient_name}}, consent to dental implant surgery at {{clinic_name}} by {{doctor_name}}.

I understand the risks, including pain, swelling, infection, bleeding, nerve injury causing numbness, sinus involvement, and the possibility that the implant may not integrate with the bone and may need to be removed. Smoking and uncontrolled diabetes increase the risk of failure.

The treatment stages, timeline, costs and alternatives (bridge, denture, no treatment) have been explained to me.`,
  },
  {
    name: "Local anaesthesia",
    body: `I, {{patient_name}}, consent to the use of local anaesthesia for my treatment at {{clinic_name}}.

I understand the possible effects, including temporary numbness, a fast heartbeat, bruising at the injection site, and rarely allergic reaction or prolonged numbness. I have told the clinic about my allergies, heart conditions, pregnancy and medicines.`,
  },
];

async function ensureTemplates(practiceId) {
  const has = await one(`SELECT 1 AS x FROM consent_templates WHERE practice_id = :practiceId LIMIT 1`, { practiceId });
  if (has) return;
  for (const t of DEFAULT_TEMPLATES) {
    await exec(`INSERT INTO consent_templates (practice_id, name, body) VALUES (:practiceId, :name, :body) ON CONFLICT DO NOTHING`, { practiceId, ...t });
  }
}

export async function listTemplates(ctx) {
  await ensureTemplates(ctx.practiceId);
  return select(`SELECT id, name, body, updated_at FROM consent_templates WHERE practice_id = :practiceId ORDER BY lower(name)`, { practiceId: ctx.practiceId });
}

const dup = (e) => e?.original?.code === "23505" || e?.parent?.code === "23505";

export async function saveTemplate(ctx, id, { name, body }) {
  try {
    const row = id
      ? await one(`UPDATE consent_templates SET name = :name, body = :body, updated_at = now() WHERE id = :id AND practice_id = :practiceId RETURNING id, name, body`, {
          id,
          name,
          body,
          practiceId: ctx.practiceId,
        })
      : await one(`INSERT INTO consent_templates (practice_id, name, body) VALUES (:practiceId, :name, :body) RETURNING id, name, body`, { name, body, practiceId: ctx.practiceId });
    if (!row) throw notFound("Template not found.");
    return row;
  } catch (e) {
    if (dup(e)) throw conflict(`A template called "${name}" already exists.`);
    throw e;
  }
}

export async function deleteTemplate(ctx, id) {
  const row = await one(`DELETE FROM consent_templates WHERE id = :id AND practice_id = :practiceId RETURNING id`, { id, practiceId: ctx.practiceId });
  if (!row) throw notFound("Template not found.");
}

// --- patient consents ---------------------------------------------------------------

const fill = (text, values) => text.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) => values[key] ?? m);

const COLUMNS = `c.id, c.patient_id, c.clinic_id, c.treatment_id, c.title, c.body, c.status, c.signed_name, c.signer_relation,
  c.signed_at, c.expires_at, c.created_at, u.fullname AS created_by_name`;

export const listConsents = (ctx, patientId) =>
  select(
    `SELECT ${COLUMNS}, (c.signature IS NOT NULL) AS has_signature FROM patient_consents c LEFT JOIN users u ON u.id = c.created_by
      WHERE c.patient_id = :patientId AND c.practice_id = :practiceId ORDER BY c.created_at DESC`,
    { patientId, practiceId: ctx.practiceId },
  );

export async function getConsent(ctx, id) {
  const row = await one(`SELECT ${COLUMNS}, c.signature FROM patient_consents c LEFT JOIN users u ON u.id = c.created_by WHERE c.id = :id AND c.practice_id = :practiceId`, {
    id,
    practiceId: ctx.practiceId,
  });
  if (!row) throw notFound("Consent not found.");
  return row;
}

export async function createConsent(ctx, { patient_id, clinic_id, treatment_id, template_id, title, body }) {
  const facts = await one(
    `SELECT u.fullname AS patient_name, u.mobile_number AS patient_phone, c.name AS clinic_name, coalesce(ps.doctor_name, 'Dr. ' || regexp_replace(du.fullname, '^[[:space:]]*dr[.]?[[:space:]]*', '', 'i')) AS doctor_name
       FROM patients p JOIN users u ON u.id = p.user_id, clinics c
       LEFT JOIN doctors d ON d.id = c.doctor_id LEFT JOIN users du ON du.id = d.user_id
       LEFT JOIN print_settings ps ON ps.clinic_id = c.id
      WHERE p.id = :patient_id AND c.id = :clinic_id AND p.practice_id = :practiceId AND c.practice_id = :practiceId`,
    { patient_id, clinic_id, practiceId: ctx.practiceId },
  );
  if (!facts) throw notFound("Patient or clinic not found.");
  let treatment = null;
  if (treatment_id) {
    treatment = await one(
      `SELECT s.name, (SELECT string_agg(DISTINCT x ->> 'tooth', ', ') FROM treatment_plans tp, jsonb_array_elements(tp.affected_tooths) x WHERE tp.treatment_id = t.id) AS teeth
         FROM treatments t JOIN services s ON s.id = t.service_id WHERE t.id = :treatment_id AND t.patient_id = :patient_id`,
      { treatment_id, patient_id },
    );
    if (!treatment) throw notFound("Treatment not found for this patient.");
  }
  let template = null;
  if (template_id) {
    template = await one(`SELECT name, body FROM consent_templates WHERE id = :template_id AND practice_id = :practiceId`, { template_id, practiceId: ctx.practiceId });
    if (!template) throw notFound("Template not found.");
  }
  const sourceBody = body ?? template?.body;
  if (!sourceBody?.trim()) throw badRequest("Pick a template or write the consent text.");
  const values = {
    patient_name: facts.patient_name,
    clinic_name: facts.clinic_name,
    doctor_name: facts.doctor_name,
    treatment: treatment?.name ?? "as discussed",
    teeth: treatment?.teeth ?? "as discussed",
    date: new Date().toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" }),
  };
  const token = crypto.randomBytes(24).toString("base64url");
  const row = await one(
    `INSERT INTO patient_consents (practice_id, clinic_id, patient_id, treatment_id, template_id, title, body, token_hash, expires_at, created_by)
     VALUES (:practiceId, :clinic_id, :patient_id, :treatment_id, :template_id, :title, :body, :hash, now() + interval '${LINK_DAYS} days', :userId)
     RETURNING id`,
    {
      practiceId: ctx.practiceId,
      clinic_id,
      patient_id,
      treatment_id: treatment_id ?? null,
      template_id: template_id ?? null,
      title: title?.trim() || template?.name || "Consent",
      body: fill(sourceBody, values),
      hash: hash(token),
      userId: ctx.userId,
    },
  );
  return { ...(await getConsent(ctx, row.id)), url: `${config.app_url}/consent/${token}`, patient_phone: facts.patient_phone };
}

export async function cancelConsent(ctx, id) {
  const row = await one(`UPDATE patient_consents SET status = 'cancelled' WHERE id = :id AND practice_id = :practiceId AND status = 'pending' RETURNING id`, {
    id,
    practiceId: ctx.practiceId,
  });
  if (!row) throw conflict("Only an unsigned consent can be cancelled.");
}

// --- public (signing link) -----------------------------------------------------

async function loadConsent(where, params) {
  const row = await one(
    `SELECT c.*, cl.name AS clinic_name, u.fullname AS patient_name FROM patient_consents c
       JOIN clinics cl ON cl.id = c.clinic_id JOIN patients p ON p.id = c.patient_id JOIN users u ON u.id = p.user_id
      WHERE ${where}`,
    params,
  );
  if (!row || row.status === "cancelled") throw notFound("This consent link is no longer valid.");
  return row;
}

const byToken = (token) => loadConsent("c.token_hash = :hash", { hash: hash(token) });
const mine = (ctx, id) => loadConsent("c.id = :id AND p.user_id = :userId", { id, userId: ctx.userId });

const publicShape = (c) => ({
  clinic_name: c.clinic_name,
  clinic_id: c.clinic_id,
  patient_name: c.patient_name,
  title: c.title,
  body: c.body,
  status: c.status === "pending" && new Date(c.expires_at) < new Date() ? "expired" : c.status,
  signed_name: c.signed_name,
  signer_relation: c.signer_relation,
  signed_at: c.signed_at,
  signature: c.signature,
});

export const publicView = async (token) => publicShape(await byToken(token));

async function signConsent(c, { signed_name, signer_relation, signature }, { ip }) {
  if (c.status === "signed") throw conflict("This consent is already signed.");
  if (new Date(c.expires_at) < new Date()) throw badRequest("This link has expired. Ask the clinic for a new one.");
  const row = await one(
    `UPDATE patient_consents SET status = 'signed', signed_name = :signed_name, signer_relation = :signer_relation, signature = :signature,
            signed_at = now(), signed_ip = :ip
      WHERE id = :id AND status = 'pending' RETURNING id`,
    { id: c.id, signed_name, signer_relation: signer_relation || null, signature, ip: ip ?? null },
  );
  if (!row) throw conflict("This consent was just signed.");
}

export async function sign(token, input, meta) {
  await signConsent(await byToken(token), input, meta);
  return publicView(token);
}

// --- patient app ---------------------------------------------------------------

export async function listMine(ctx) {
  const rows = await select(
    `SELECT c.*, cl.name AS clinic_name, u.fullname AS patient_name FROM patient_consents c
       JOIN clinics cl ON cl.id = c.clinic_id JOIN patients p ON p.id = c.patient_id JOIN users u ON u.id = p.user_id
      WHERE p.user_id = :userId AND c.status <> 'cancelled' ORDER BY c.created_at DESC LIMIT 50`,
    { userId: ctx.userId },
  );
  return rows.map((c) => ({ id: c.id, created_at: c.created_at, ...publicShape(c) }));
}

export async function signMine(ctx, id, input, meta) {
  await signConsent(await mine(ctx, id), input, meta);
  const c = await mine(ctx, id);
  return { id: c.id, created_at: c.created_at, ...publicShape(c) };
}
