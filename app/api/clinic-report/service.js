"use strict";
// Clinic reports: an overview with monthly trends, and row-level reports
// (each downloadable as Excel). Dates are clinic-local (Asia/Kolkata).
import xlsx from "xlsx";
import { select, one } from "../../db/sql.js";
import { notFound } from "../../lib/app-error.js";

const TZ = "Asia/Kolkata";
const local = (col) => `(${col} AT TIME ZONE '${TZ}')::date`;
const int = (v) => Number(v ?? 0);

async function assertClinic(ctx, clinicId) {
  const clinic = await one(`SELECT id, name FROM clinics WHERE id = :clinicId AND practice_id = :practiceId`, { clinicId, practiceId: ctx.practiceId });
  if (!clinic) throw notFound("Clinic not found.");
  return clinic;
}

// Per-treatment billed (sum of plan items) and paid.
const TREATMENT_MONEY = `
  SELECT t.id, t.patient_id, t.clinic_id, t.service_id, t.added_by, t.created_at, t.status,
         coalesce((SELECT sum(tp.total_cost) FROM treatment_plans tp WHERE tp.treatment_id = t.id), 0)::bigint AS billed,
         coalesce((SELECT sum(tp.discount) FROM treatment_plans tp WHERE tp.treatment_id = t.id), 0)::bigint AS discount,
         coalesce((SELECT sum(p.amount_paid) FROM treatment_payments p WHERE p.treatment_id = t.id), 0)::bigint AS paid
    FROM treatments t WHERE t.clinic_id = :clinicId`;

export async function overview(ctx, { clinic_id: clinicId, from, to }) {
  await assertClinic(ctx, clinicId);
  const p = { clinicId, from, to };
  const inRange = (col) => `${local(col)} BETWEEN :from::date AND :to::date`;

  const [kpi, plans, appts, outstanding, monthly, sources, services] = await Promise.all([
    one(
      `SELECT
         (SELECT coalesce(sum(p.amount_paid), 0) FROM treatment_payments p JOIN treatments t ON t.id = p.treatment_id
           WHERE t.clinic_id = :clinicId AND ${inRange("p.created_at")})::bigint AS collected,
         (SELECT coalesce(sum(tp.total_cost), 0) FROM treatment_plans tp JOIN treatments t ON t.id = tp.treatment_id
           WHERE t.clinic_id = :clinicId AND ${inRange("tp.created_at")})::bigint AS billed,
         (SELECT coalesce(sum(tp.discount), 0) FROM treatment_plans tp JOIN treatments t ON t.id = tp.treatment_id
           WHERE t.clinic_id = :clinicId AND ${inRange("tp.created_at")})::bigint AS discounts,
         (SELECT count(*) FROM clinic_patient_mappings m WHERE m.clinic_id = :clinicId AND ${inRange("m.created_at")})::int AS new_patients,
         (SELECT count(*) FROM treatments t WHERE t.clinic_id = :clinicId AND ${inRange("t.created_at")})::int AS treatments`,
      p,
    ),
    one(
      `SELECT count(*)::int AS planned, count(tp.approved_at)::int AS approved,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM treatment_payments py WHERE py.treatment_id = tp.treatment_id))::int AS started
         FROM treatment_plans tp JOIN treatments t ON t.id = tp.treatment_id
        WHERE t.clinic_id = :clinicId AND ${inRange("tp.created_at")}`,
      p,
    ),
    one(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE status = 'completed')::int AS completed,
              count(*) FILTER (WHERE status = 'canceled')::int AS cancelled
         FROM bookings WHERE clinic_id = :clinicId AND date BETWEEN :from::date AND :to::date`,
      p,
    ),
    one(`SELECT coalesce(sum(greatest(billed - paid, 0)), 0)::bigint AS due, count(DISTINCT patient_id) FILTER (WHERE billed > paid)::int AS patients FROM (${TREATMENT_MONEY}) x`, p),
    select(
      `WITH months AS (
         SELECT to_char(m, 'YYYY-MM') AS month FROM generate_series(date_trunc('month', :to::date) - interval '11 months', date_trunc('month', :to::date), interval '1 month') m)
       SELECT months.month,
         (SELECT coalesce(sum(p.amount_paid), 0) FROM treatment_payments p JOIN treatments t ON t.id = p.treatment_id
           WHERE t.clinic_id = :clinicId AND to_char(${local("p.created_at")}, 'YYYY-MM') = months.month)::bigint AS collected,
         (SELECT coalesce(sum(tp.total_cost), 0) FROM treatment_plans tp JOIN treatments t ON t.id = tp.treatment_id
           WHERE t.clinic_id = :clinicId AND to_char(${local("tp.created_at")}, 'YYYY-MM') = months.month)::bigint AS billed,
         (SELECT count(*) FROM clinic_patient_mappings m WHERE m.clinic_id = :clinicId AND to_char(${local("m.created_at")}, 'YYYY-MM') = months.month)::int AS new_patients,
         (SELECT count(*) FROM bookings b WHERE b.clinic_id = :clinicId AND b.status <> 'canceled' AND to_char(b.date, 'YYYY-MM') = months.month)::int AS appointments
       FROM months ORDER BY months.month`,
      p,
    ),
    select(
      `SELECT coalesce(nullif(initcap(trim(pt.source)), ''), 'Not recorded') AS source, count(*)::int AS patients
         FROM clinic_patient_mappings m JOIN patients pt ON pt.id = m.patient_id
        WHERE m.clinic_id = :clinicId AND ${inRange("m.created_at")} GROUP BY 1 ORDER BY 2 DESC LIMIT 10`,
      p,
    ),
    select(
      `SELECT s.name, sum(p.amount_paid)::bigint AS amount FROM treatment_payments p JOIN treatments t ON t.id = p.treatment_id
         JOIN services s ON s.id = t.service_id WHERE t.clinic_id = :clinicId AND ${inRange("p.created_at")}
        GROUP BY s.name ORDER BY 2 DESC LIMIT 8`,
      p,
    ),
  ]);

  return {
    from,
    to,
    collected: int(kpi.collected),
    billed: int(kpi.billed),
    discounts: int(kpi.discounts),
    new_patients: kpi.new_patients,
    treatments: kpi.treatments,
    outstanding: int(outstanding.due),
    outstanding_patients: outstanding.patients,
    plans: { planned: plans.planned, approved: plans.approved, started: plans.started },
    appointments: appts,
    monthly: monthly.map((m) => ({ ...m, collected: int(m.collected), billed: int(m.billed) })),
    sources,
    services: services.map((s) => ({ ...s, amount: int(s.amount) })),
  };
}

// --- row reports -----------------------------------------------------------------

const PATIENT = `pu.fullname AS patient, pt.case_number AS case_no, pu.mobile_number AS mobile`;
const PATIENT_JOIN = (col) => `JOIN patients pt ON pt.id = ${col} JOIN users pu ON pu.id = pt.user_id`;

// key -> { title, columns: [[field, header, type]], sql }
export const REPORTS = {
  collection: {
    title: "Collection",
    columns: [["date", "Date", "date"], ["patient", "Patient"], ["case_no", "Case no."], ["treatment", "Treatment"], ["method", "Mode"], ["amount", "Amount", "money"], ["received_by", "Received by"], ["remarks", "Remarks"]],
    sql: `SELECT to_char(${local("p.created_at")}, 'YYYY-MM-DD') AS date, ${PATIENT}, s.name AS treatment, p.payment_method AS method,
                 p.amount_paid AS amount, ru.fullname AS received_by, p.remarks
            FROM treatment_payments p JOIN treatments t ON t.id = p.treatment_id JOIN services s ON s.id = t.service_id
            ${PATIENT_JOIN("t.patient_id")} LEFT JOIN users ru ON ru.id = p.added_by
           WHERE t.clinic_id = :clinicId AND ${local("p.created_at")} BETWEEN :from::date AND :to::date AND p.amount_paid > 0
           ORDER BY p.created_at`,
  },
  outstanding: {
    title: "Outstanding dues",
    ranged: false,
    columns: [["patient", "Patient"], ["case_no", "Case no."], ["mobile", "Mobile"], ["billed", "Billed", "money"], ["paid", "Paid", "money"], ["due", "Due", "money"], ["last_activity", "Last treatment", "date"]],
    sql: `SELECT ${PATIENT}, sum(x.billed)::bigint AS billed, sum(x.paid)::bigint AS paid, sum(x.billed - x.paid)::bigint AS due,
                 to_char(max(${local("x.created_at")}), 'YYYY-MM-DD') AS last_activity
            FROM (${TREATMENT_MONEY}) x ${PATIENT_JOIN("x.patient_id")}
           GROUP BY pu.fullname, pt.case_number, pu.mobile_number HAVING sum(x.billed - x.paid) > 0
           ORDER BY due DESC`,
  },
  doctors: {
    title: "Doctor / staff-wise",
    columns: [["name", "Doctor / staff"], ["treatments", "Treatments", "number"], ["patients", "Patients", "number"], ["billed", "Billed", "money"], ["discount", "Discounts", "money"], ["collected", "Collected", "money"]],
    sql: `SELECT u.fullname AS name, count(*)::int AS treatments, count(DISTINCT x.patient_id)::int AS patients,
                 sum(x.billed)::bigint AS billed, sum(x.discount)::bigint AS discount, sum(x.paid)::bigint AS collected
            FROM (${TREATMENT_MONEY} AND ${local("t.created_at")} BETWEEN :from::date AND :to::date) x JOIN users u ON u.id = x.added_by
           GROUP BY u.fullname ORDER BY billed DESC`,
  },
  "new-patients": {
    title: "New patients",
    columns: [["date", "Added on", "date"], ["patient", "Patient"], ["case_no", "Case no."], ["mobile", "Mobile"], ["gender", "Gender"], ["source", "Referred by"], ["city", "City"]],
    sql: `SELECT to_char(${local("m.created_at")}, 'YYYY-MM-DD') AS date, ${PATIENT}, pu.gender, pt.source, pt.city
            FROM clinic_patient_mappings m ${PATIENT_JOIN("m.patient_id")}
           WHERE m.clinic_id = :clinicId AND ${local("m.created_at")} BETWEEN :from::date AND :to::date AND pu.deleted_at IS NULL
           ORDER BY m.created_at`,
  },
  sources: {
    title: "Referral sources",
    columns: [["source", "Referred by"], ["patients", "New patients", "number"], ["billed", "Billed", "money"], ["collected", "Collected", "money"]],
    sql: `SELECT coalesce(nullif(initcap(trim(pt.source)), ''), 'Not recorded') AS source, count(DISTINCT m.patient_id)::int AS patients,
                 coalesce(sum(x.billed), 0)::bigint AS billed, coalesce(sum(x.paid), 0)::bigint AS collected
            FROM clinic_patient_mappings m JOIN patients pt ON pt.id = m.patient_id
            LEFT JOIN (${TREATMENT_MONEY}) x ON x.patient_id = m.patient_id
           WHERE m.clinic_id = :clinicId AND ${local("m.created_at")} BETWEEN :from::date AND :to::date
           GROUP BY 1 ORDER BY 2 DESC`,
  },
  "plan-conversion": {
    title: "Treatment plan conversion",
    columns: [["treatment", "Treatment"], ["planned", "Plan items", "number"], ["value", "Planned value", "money"], ["approved", "Approved", "number"], ["started", "Started (paid)", "number"], ["conversion", "Conversion", "percent"]],
    sql: `SELECT s.name AS treatment, count(*)::int AS planned, sum(tp.total_cost)::bigint AS value, count(tp.approved_at)::int AS approved,
                 count(*) FILTER (WHERE EXISTS (SELECT 1 FROM treatment_payments py WHERE py.treatment_id = tp.treatment_id))::int AS started,
                 round(100.0 * count(*) FILTER (WHERE EXISTS (SELECT 1 FROM treatment_payments py WHERE py.treatment_id = tp.treatment_id)) / count(*), 1) AS conversion
            FROM treatment_plans tp JOIN treatments t ON t.id = tp.treatment_id JOIN services s ON s.id = t.service_id
           WHERE t.clinic_id = :clinicId AND ${local("tp.created_at")} BETWEEN :from::date AND :to::date
           GROUP BY s.name ORDER BY planned DESC`,
  },
  appointments: {
    title: "Appointments",
    columns: [["date", "Date", "date"], ["time", "Time"], ["patient", "Patient"], ["case_no", "Case no."], ["mobile", "Mobile"], ["doctor", "Doctor"], ["status", "Status"]],
    sql: `SELECT to_char(b.date, 'YYYY-MM-DD') AS date, to_char(b.slot, 'HH24:MI') AS time, ${PATIENT}, du.fullname AS doctor, b.status
            FROM bookings b ${PATIENT_JOIN("b.patient_id")} LEFT JOIN doctors d ON d.id = b.doctor_id LEFT JOIN users du ON du.id = d.user_id
           WHERE b.clinic_id = :clinicId AND b.date BETWEEN :from::date AND :to::date
           ORDER BY b.date, b.slot`,
  },
};

export const describeReports = () => Object.entries(REPORTS).map(([key, r]) => ({ key, title: r.title, ranged: r.ranged !== false, columns: r.columns.map(([k, label, type]) => ({ key: k, label, type: type ?? "text" })) }));

export async function runReport(ctx, key, { clinic_id: clinicId, from, to }) {
  const def = REPORTS[key];
  if (!def) throw notFound("Unknown report.");
  const clinic = await assertClinic(ctx, clinicId);
  const rows = await select(def.sql, { clinicId, from, to });
  const money = def.columns.filter(([, , t]) => t === "money" || t === "number" || t === "percent").map(([k]) => k);
  const clean = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, money.includes(k) && v != null ? Number(v) : v])));
  const totals = Object.fromEntries(
    def.columns.filter(([, , t]) => t === "money" || t === "number").map(([k]) => [k, clean.reduce((s, r) => s + (r[k] ?? 0), 0)]),
  );
  return { key, title: def.title, clinic: clinic.name, from, to, ranged: def.ranged !== false, columns: describeReports().find((r) => r.key === key).columns, rows: clean, totals };
}

export function toWorkbook(report) {
  const header = report.columns.map((c) => c.label);
  const body = report.rows.map((r) => report.columns.map((c) => r[c.key] ?? ""));
  const totalRow = report.rows.length && Object.keys(report.totals).length ? [report.columns.map((c, i) => (i === 0 ? "Total" : report.totals[c.key] ?? ""))] : [];
  const title = [[`${report.title} · ${report.clinic}`], [report.ranged ? `${report.from} to ${report.to}` : `As of ${new Date().toISOString().slice(0, 10)}`], []];
  const sheet = xlsx.utils.aoa_to_sheet([...title, header, ...body, ...totalRow]);
  sheet["!cols"] = report.columns.map((c) => ({ wch: Math.max(c.label.length, c.type === "text" ? 22 : 12) }));
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, sheet, report.title.slice(0, 31));
  return xlsx.write(book, { type: "buffer", bookType: "xlsx" });
}
