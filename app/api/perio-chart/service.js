"use strict";
// Periodontal charts: one exam per row; per tooth mobility, furcation,
// implant/missing and, on the buccal and lingual sides, probing depth,
// gingival margin, bleeding and plaque at three sites (distal, mid, mesial).
import { select, one } from "../../db/sql.js";
import { notFound } from "../../lib/app-error.js";
import { clinicToday } from "../../lib/booking-rules.js";

const COLUMNS = `c.id, c.patient_id, to_char(c.exam_date, 'YYYY-MM-DD') AS exam_date, c.teeth, c.notes,
  c.created_by, u.fullname AS created_by_name, c.created_at, c.updated_at`;
const FROM = `perio_charts c LEFT JOIN users u ON u.id = c.created_by`;

// The tenant guard has checked the patient (or that it is the caller).
export const listCharts = ({ patient_id }) =>
  select(`SELECT ${COLUMNS} FROM ${FROM} WHERE c.patient_id = :patient_id ORDER BY c.exam_date DESC, c.created_at DESC`, { patient_id });

export async function getChart(id) {
  const row = await one(`SELECT ${COLUMNS} FROM ${FROM} WHERE c.id = :id`, { id });
  if (!row) throw notFound("Periodontal chart not found.");
  return row;
}

export async function createChart(ctx, input) {
  const row = await one(
    `INSERT INTO perio_charts (practice_id, patient_id, exam_date, teeth, notes, created_by)
     SELECT p.practice_id, p.id, :examDate, CAST(:teeth AS jsonb), :notes, :userId FROM patients p WHERE p.id = :patientId
     RETURNING id`,
    {
      patientId: input.patient_id,
      examDate: input.exam_date ?? (await clinicToday()),
      teeth: JSON.stringify(input.teeth),
      notes: input.notes || null,
      userId: ctx.userId,
    },
  );
  if (!row) throw notFound("Patient not found.");
  return getChart(row.id);
}

export async function updateChart(ctx, id, input) {
  const current = await getChart(id);
  await one(
    `UPDATE perio_charts SET exam_date = :examDate, teeth = CAST(:teeth AS jsonb), notes = :notes, updated_at = now()
      WHERE id = :id RETURNING id`,
    {
      id,
      examDate: input.exam_date ?? current.exam_date,
      teeth: JSON.stringify(input.teeth ?? current.teeth),
      notes: input.notes === undefined ? current.notes : input.notes || null,
    },
  );
  return getChart(id);
}

export async function deleteChart(ctx, id) {
  const row = await one(`DELETE FROM perio_charts WHERE id = :id RETURNING id`, { id });
  if (!row) throw notFound("Periodontal chart not found.");
  return { id };
}
