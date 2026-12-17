"use strict";
// Print settings per clinic, and the one-page patient summary.
import { select, one } from "../../db/sql.js";
import { notFound } from "../../lib/app-error.js";

const FIELDS = ["logo_path", "signature_path", "doctor_name", "qualification", "registration_no", "tagline", "phone", "email", "website", "gstin", "footer_text", "accent_color", "paper", "preprinted", "top_margin_mm", "bottom_margin_mm"];

// Saved settings over sensible defaults taken from the clinic and its doctor.
export async function getSettings(ctx, clinicId) {
  const row = await one(
    `SELECT c.id AS clinic_id, c.name AS clinic_name, c.address AS clinic_address, c.contact_phone, du.fullname AS default_doctor,
            du.email AS default_email, s.*
       FROM clinics c LEFT JOIN doctors d ON d.id = c.doctor_id LEFT JOIN users du ON du.id = d.user_id
       LEFT JOIN print_settings s ON s.clinic_id = c.id
      WHERE c.id = :clinicId AND c.practice_id = :practiceId`,
    { clinicId, practiceId: ctx.practiceId },
  );
  if (!row) throw notFound("Clinic not found.");
  return {
    clinic_id: clinicId,
    clinic_name: row.clinic_name,
    clinic_address: row.clinic_address,
    saved: !!row.updated_at,
    logo_path: row.logo_path ?? null,
    signature_path: row.signature_path ?? null,
    doctor_name: row.doctor_name ?? (row.default_doctor ? `Dr. ${row.default_doctor.replace(/^dr\.?\s*/i, "")}` : ""),
    qualification: row.qualification ?? "",
    registration_no: row.registration_no ?? "",
    tagline: row.tagline ?? "",
    phone: row.phone ?? row.contact_phone ?? "",
    email: row.email ?? "",
    website: row.website ?? "",
    gstin: row.gstin ?? "",
    footer_text: row.footer_text ?? "",
    accent_color: row.accent_color ?? "#0f766e",
    paper: row.paper ?? "A4",
    preprinted: row.preprinted ?? false,
    top_margin_mm: row.top_margin_mm ?? 0,
    bottom_margin_mm: row.bottom_margin_mm ?? 0,
  };
}

export async function saveSettings(ctx, input) {
  const clinic = await one(`SELECT id FROM clinics WHERE id = :id AND practice_id = :practiceId`, { id: input.clinic_id, practiceId: ctx.practiceId });
  if (!clinic) throw notFound("Clinic not found.");
  const values = Object.fromEntries(FIELDS.map((f) => [f, input[f] === "" ? null : input[f] ?? null]));
  values.accent_color ??= "#0f766e";
  values.paper ??= "A4";
  values.preprinted ??= false;
  values.top_margin_mm ??= 0;
  values.bottom_margin_mm ??= 0;
  await one(
    `INSERT INTO print_settings (clinic_id, practice_id, ${FIELDS.join(", ")}, updated_at)
     VALUES (:clinic_id, :practiceId, ${FIELDS.map((f) => `:${f}`).join(", ")}, now())
     ON CONFLICT (clinic_id) DO UPDATE SET ${FIELDS.map((f) => `${f} = EXCLUDED.${f}`).join(", ")}, updated_at = now()
     RETURNING clinic_id`,
    { ...values, clinic_id: input.clinic_id, practiceId: ctx.practiceId },
  );
  return getSettings(ctx, input.clinic_id);
}

// Everything for a one-page clinical summary of a patient at a clinic.
export async function patientSummary(ctx, { patient_id: patientId, clinic_id: clinicId }) {
  const patient = await one(
    `SELECT p.id, u.fullname, u.gender, u.dob, u.mobile_number, u.email, p.case_number, p.blood_group, p.address, p.city,
            p.medical_alerts, p.occupation, to_char(p.registered_on, 'YYYY-MM-DD') AS registered_on
       FROM patients p JOIN users u ON u.id = p.user_id WHERE p.id = :patientId AND p.practice_id = :practiceId`,
    { patientId, practiceId: ctx.practiceId },
  );
  if (!patient) throw notFound("Patient not found.");
  const p = { patientId, clinicId };
  const [exam, findings, treatments, prescriptions, followUps, perio] = await Promise.all([
    one(
      `SELECT chief_complaint, medical_history, dental_history, examination, to_char(created_at, 'YYYY-MM-DD') AS date
         FROM comprehensive_examinations WHERE patient_id = :patientId ORDER BY created_at DESC LIMIT 1`,
      p,
    ),
    select(
      `SELECT tooth, category, finding, surfaces, note FROM dental_chart_findings WHERE patient_id = :patientId AND resolved_on IS NULL ORDER BY tooth`,
      p,
    ),
    select(
      `SELECT t.id, s.name AS service, t.status, to_char(t.created_at, 'YYYY-MM-DD') AS date,
              coalesce((SELECT sum(tp.total_cost) FROM treatment_plans tp WHERE tp.treatment_id = t.id), 0)::int AS billed,
              coalesce((SELECT sum(py.amount_paid) FROM treatment_payments py WHERE py.treatment_id = t.id), 0)::int AS paid,
              (SELECT string_agg(DISTINCT x ->> 'tooth', ', ') FROM treatment_plans tp, jsonb_array_elements(tp.affected_tooths) x WHERE tp.treatment_id = t.id) AS teeth
         FROM treatments t JOIN services s ON s.id = t.service_id
        WHERE t.patient_id = :patientId AND t.clinic_id = :clinicId ORDER BY t.created_at DESC LIMIT 30`,
      p,
    ),
    select(
      `SELECT to_char(pr.created_at, 'YYYY-MM-DD') AS date, pr.data FROM treatment_prescriptions pr JOIN treatments t ON t.id = pr.treatment_id
        WHERE t.patient_id = :patientId AND t.clinic_id = :clinicId ORDER BY pr.created_at DESC LIMIT 3`,
      p,
    ),
    select(
      `SELECT to_char(due_date, 'YYYY-MM-DD') AS due_date, reason FROM follow_ups WHERE patient_id = :patientId AND clinic_id = :clinicId AND status = 'open' ORDER BY due_date LIMIT 5`,
      p,
    ),
    one(`SELECT to_char(exam_date, 'YYYY-MM-DD') AS exam_date, teeth FROM perio_charts WHERE patient_id = :patientId ORDER BY exam_date DESC LIMIT 1`, p),
  ]);
  const billed = treatments.reduce((s, t) => s + t.billed, 0);
  const paid = treatments.reduce((s, t) => s + t.paid, 0);
  return { patient, exam, findings, treatments, prescriptions, follow_ups: followUps, perio, totals: { billed, paid, due: Math.max(0, billed - paid) } };
}
