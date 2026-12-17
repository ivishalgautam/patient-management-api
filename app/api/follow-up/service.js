"use strict";
// Follow-ups and the "Today" to-do list.
import { select, one } from "../../db/sql.js";
import { badRequest, notFound } from "../../lib/app-error.js";
import { clinicToday } from "../../lib/booking-rules.js";

const COLUMNS = `f.id, f.clinic_id, f.patient_id, f.treatment_id, to_char(f.due_date, 'YYYY-MM-DD') AS due_date, f.reason, f.notes,
  f.assigned_to, a.fullname AS assigned_to_name, f.status, f.outcome, f.done_at, d.fullname AS done_by_name,
  f.created_at, pu.fullname AS patient_name, pu.country_code, pu.mobile_number, p.case_number, s.name AS service_name`;
const FROM = `follow_ups f
  JOIN patients p ON p.id = f.patient_id JOIN users pu ON pu.id = p.user_id
  LEFT JOIN users a ON a.id = f.assigned_to LEFT JOIN users d ON d.id = f.done_by
  LEFT JOIN treatments t ON t.id = f.treatment_id LEFT JOIN services s ON s.id = t.service_id`;

// filter: patient (all for one patient), or due = overdue | today | upcoming | open | done.
export async function listFollowUps(ctx, { clinic_id, patient_id, due = "open", assigned_to }) {
  const today = await clinicToday();
  const where = ["f.practice_id = :practiceId"];
  if (clinic_id) where.push("f.clinic_id = :clinic_id");
  if (patient_id) where.push("f.patient_id = :patient_id");
  if (assigned_to) where.push("f.assigned_to = :assigned_to");
  const byDue = {
    overdue: "f.status = 'open' AND f.due_date < :today",
    today: "f.status = 'open' AND f.due_date = :today",
    upcoming: "f.status = 'open' AND f.due_date > :today",
    open: "f.status = 'open'",
    done: "f.status <> 'open'",
    all: "TRUE",
  };
  if (!byDue[due]) throw badRequest("Unknown filter.");
  where.push(byDue[due]);
  return select(
    `SELECT ${COLUMNS} FROM ${FROM} WHERE ${where.join(" AND ")}
      ORDER BY ${due === "done" ? "f.done_at DESC NULLS LAST" : "f.due_date, f.created_at"} LIMIT 500`,
    { practiceId: ctx.practiceId, clinic_id, patient_id, assigned_to, today },
  );
}

const getFollowUp = async (ctx, id) => {
  const row = await one(`SELECT ${COLUMNS} FROM ${FROM} WHERE f.id = :id AND f.practice_id = :practiceId`, { id, practiceId: ctx.practiceId });
  if (!row) throw notFound("Follow-up not found.");
  return row;
};

export async function createFollowUp(ctx, input) {
  const row = await one(
    `INSERT INTO follow_ups (practice_id, clinic_id, patient_id, treatment_id, due_date, reason, notes, assigned_to, created_by)
     SELECT :practiceId, :clinic_id, :patient_id, :treatment_id, :due_date, :reason, :notes, :assigned_to, :userId
      WHERE EXISTS (SELECT 1 FROM clinics c WHERE c.id = :clinic_id AND c.practice_id = :practiceId)
     RETURNING id`,
    {
      practiceId: ctx.practiceId,
      userId: ctx.userId,
      clinic_id: input.clinic_id,
      patient_id: input.patient_id,
      treatment_id: input.treatment_id ?? null,
      due_date: input.due_date,
      reason: input.reason,
      notes: input.notes || null,
      assigned_to: input.assigned_to ?? null,
    },
  );
  if (!row) throw notFound("Clinic not found.");
  return getFollowUp(ctx, row.id);
}

export async function updateFollowUp(ctx, id, input) {
  const sets = [];
  for (const key of ["due_date", "reason", "notes", "assigned_to", "outcome"]) {
    if (input[key] !== undefined) sets.push(`${key} = :${key}`);
  }
  if (input.status !== undefined) {
    sets.push("status = :status");
    sets.push(input.status === "open" ? "done_at = NULL, done_by = NULL" : "done_at = now(), done_by = :userId");
  }
  if (!sets.length) return getFollowUp(ctx, id);
  const row = await one(
    `UPDATE follow_ups SET ${sets.join(", ")}, updated_at = now() WHERE id = :id AND practice_id = :practiceId RETURNING id`,
    { ...input, id, practiceId: ctx.practiceId, userId: ctx.userId },
  );
  if (!row) throw notFound("Follow-up not found.");
  return getFollowUp(ctx, id);
}

export async function deleteFollowUp(ctx, id) {
  const row = await one(`DELETE FROM follow_ups WHERE id = :id AND practice_id = :practiceId RETURNING id`, { id, practiceId: ctx.practiceId });
  if (!row) throw notFound("Follow-up not found.");
}

// Everything that needs doing today at a clinic, in one call.
export async function today(ctx, { clinic_id }) {
  const day = await clinicToday();
  const replacements = { practiceId: ctx.practiceId, clinic_id, today: day };
  const clinic = await one(`SELECT id FROM clinics WHERE id = :clinic_id AND practice_id = :practiceId`, replacements);
  if (!clinic) throw notFound("Clinic not found.");

  const [appointments, followUps, approvals, birthdays, dues] = await Promise.all([
    select(
      `SELECT b.id, to_char(b.slot, 'HH24:MI') AS slot, b.status, b.patient_id, pu.fullname AS patient_name, pu.country_code, pu.mobile_number,
              du.fullname AS doctor_name
         FROM bookings b JOIN patients p ON p.id = b.patient_id JOIN users pu ON pu.id = p.user_id
         LEFT JOIN doctors doc ON doc.id = b.doctor_id LEFT JOIN users du ON du.id = doc.user_id
        WHERE b.clinic_id = :clinic_id AND b.date = :today AND b.status <> 'canceled'
        ORDER BY b.slot`,
      replacements,
    ),
    select(`SELECT ${COLUMNS} FROM ${FROM} WHERE f.clinic_id = :clinic_id AND f.practice_id = :practiceId AND f.status = 'open' AND f.due_date <= :today ORDER BY f.due_date, f.created_at LIMIT 200`, replacements),
    select(
      `SELECT a.id, a.patient_id, a.status, a.total, a.decline_reason, a.created_at, a.responded_at, pu.fullname AS patient_name,
              pu.country_code, pu.mobile_number
         FROM plan_approvals a JOIN patients p ON p.id = a.patient_id JOIN users pu ON pu.id = p.user_id
        WHERE a.clinic_id = :clinic_id AND a.practice_id = :practiceId
          AND ((a.status = 'pending' AND a.created_at < now() - interval '2 days' AND a.expires_at > now())
            OR (a.status = 'declined' AND a.responded_at > now() - interval '7 days'))
        ORDER BY a.created_at LIMIT 100`,
      replacements,
    ),
    select(
      `SELECT p.id AS patient_id, pu.fullname AS patient_name, pu.country_code, pu.mobile_number,
              (substr(:today, 1, 4)::int - substr(pu.dob, 1, 4)::int) AS age
         FROM clinic_patient_mappings m JOIN patients p ON p.id = m.patient_id JOIN users pu ON pu.id = p.user_id
        WHERE m.clinic_id = :clinic_id AND pu.deleted_at IS NULL AND pu.dob ~ '^\\d{4}-\\d{2}-\\d{2}'
          AND substr(pu.dob, 6, 5) = substr(:today, 6, 5)
        ORDER BY pu.fullname LIMIT 100`,
      replacements,
    ),
    // Patients seen today who still owe money at this clinic.
    select(
      `SELECT x.patient_id, pu.fullname AS patient_name, x.due FROM (
         SELECT t.patient_id,
                sum(coalesce((SELECT sum(tp.total_cost) FROM treatment_plans tp WHERE tp.treatment_id = t.id), 0)
                  - coalesce((SELECT sum(py.amount_paid) FROM treatment_payments py WHERE py.treatment_id = t.id), 0))::int AS due
           FROM treatments t
          WHERE t.clinic_id = :clinic_id
            AND t.patient_id IN (SELECT b.patient_id FROM bookings b WHERE b.clinic_id = :clinic_id AND b.date = :today AND b.status <> 'canceled')
          GROUP BY t.patient_id) x
        JOIN patients p ON p.id = x.patient_id JOIN users pu ON pu.id = p.user_id
       WHERE x.due > 0 ORDER BY x.due DESC`,
      replacements,
    ),
  ]);
  return { date: day, appointments, follow_ups: followUps, approvals, birthdays, dues };
}
