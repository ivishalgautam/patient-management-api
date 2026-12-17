"use strict";
// Full dental chart: per-tooth findings for a patient (see the migration
// 20261217000100-dental-chart.js and catalog.js).
import { select, one, exec, withTransaction } from "../../db/sql.js";
import { badRequest, conflict, notFound } from "../../lib/app-error.js";
import table from "../../db/models.js";
import { clinicToday } from "../../lib/booking-rules.js";
import { CATEGORIES, SURFACES, findFinding } from "./catalog.js";

export const catalog = () => ({ categories: CATEGORIES, surfaces: SURFACES });

const COLUMNS = `f.id, f.patient_id, f.tooth, f.category, f.finding, f.surfaces, f.note,
  to_char(f.recorded_on, 'YYYY-MM-DD') AS recorded_on, to_char(f.resolved_on, 'YYYY-MM-DD') AS resolved_on,
  f.created_by, u.fullname AS created_by_name, f.created_at, f.updated_at,
  f.treatment_plan_id, tp.treatment_id, sv.name AS service_name`;
const FROM = `dental_chart_findings f
  LEFT JOIN users u ON u.id = f.created_by
  LEFT JOIN treatment_plans tp ON tp.id = f.treatment_plan_id
  LEFT JOIN treatments t ON t.id = tp.treatment_id
  LEFT JOIN services sv ON sv.id = t.service_id`;

// The tenant guard has already checked the patient belongs to the caller
// (or is the caller, for the patient app).
export function listFindings({ patient_id, include_resolved }) {
  return select(
    `SELECT ${COLUMNS} FROM ${FROM}
      WHERE f.patient_id = :patient_id ${include_resolved ? "" : "AND f.resolved_on IS NULL"}
      ORDER BY f.tooth, f.recorded_on DESC, f.created_at DESC`,
    { patient_id },
  );
}

const getFinding = (id) =>
  one(`SELECT ${COLUMNS} FROM ${FROM} WHERE f.id = :id`, { id });

function checkFinding(category, finding, surfaces) {
  const def = findFinding(category, finding);
  if (!def) throw badRequest(`Unknown finding "${category}/${finding}".`, { code: "UNKNOWN_FINDING" });
  if (def.surfaces && !surfaces.length) throw badRequest(`Pick at least one surface for ${def.label.toLowerCase()}.`, { code: "SURFACES_REQUIRED" });
  return def.surfaces ? surfaces : [];
}

export async function addFindings(ctx, input) {
  const surfaces = checkFinding(input.category, input.finding, input.surfaces);
  const recordedOn = input.recorded_on ?? (await clinicToday());
  const teeth = [...new Set(input.teeth)];
  return withTransaction(async (transaction) => {
    const ids = [];
    for (const tooth of teeth) {
      const row = await one(
        `INSERT INTO dental_chart_findings (practice_id, patient_id, tooth, category, finding, surfaces, note, recorded_on, created_by)
         SELECT p.practice_id, p.id, :tooth, :category, :finding, array_remove(ARRAY[:surfaces]::text[], NULL), :note, :recordedOn, :userId
           FROM patients p WHERE p.id = :patientId
         RETURNING id`,
        {
          tooth,
          category: input.category,
          finding: input.finding,
          // A NULL placeholder keeps ARRAY[...] valid when there are no surfaces.
          surfaces: surfaces.length ? surfaces : [null],
          note: input.note || null,
          recordedOn,
          userId: ctx.userId,
          patientId: input.patient_id,
        },
        { transaction },
      );
      if (!row) throw notFound("Patient not found.");
      ids.push(row.id);
    }
    return select(
      `SELECT ${COLUMNS} FROM ${FROM} WHERE f.id IN (:ids) ORDER BY f.tooth`,
      { ids },
      { transaction },
    );
  });
}

export async function updateFinding(ctx, id, input) {
  const current = await getFinding(id);
  if (!current) throw notFound("Finding not found.");
  const surfaces = input.surfaces ? checkFinding(current.category, current.finding, input.surfaces) : current.surfaces;
  const next = {
    surfaces: surfaces.length ? surfaces : [null],
    note: input.note === undefined ? current.note : input.note || null,
    recorded_on: input.recorded_on ?? current.recorded_on,
    resolved_on: input.resolved_on === undefined ? current.resolved_on : input.resolved_on,
  };
  await exec(
    `UPDATE dental_chart_findings
        SET surfaces = array_remove(ARRAY[:surfaces]::text[], NULL), note = :note, recorded_on = :recorded_on,
            resolved_on = :resolved_on, updated_at = now()
      WHERE id = :id`,
    { id, ...next },
  );
  return getFinding(id);
}

export async function deleteFinding(ctx, id) {
  const row = await one(`DELETE FROM dental_chart_findings WHERE id = :id RETURNING id`, { id });
  if (!row) throw notFound("Finding not found.");
  return { id };
}

// Colour stored on the plan's affected teeth, one per chart category.
const PLAN_COLOURS = {
  caries: "#E5484D",
  restoration: "#3E7BFA",
  endodontic: "#8E4EC6",
  fracture: "#E5940B",
  condition: "#12A594",
  extraction: "#6B7280",
  denture: "#D6409F",
};

// The tenant guard checks the clinic; findings are scoped to the practice here.
// Turns charted findings into treatment work: finds the patient's active
// treatment for this service at the clinic (or starts one), adds a plan with
// the findings' teeth, cost and notes, and links the findings to that plan.
export async function createPlanFromFindings(ctx, req, input) {
  const findings = await select(`SELECT ${COLUMNS} FROM ${FROM} WHERE f.id IN (:ids) AND f.practice_id = :practiceId ORDER BY f.tooth`, {
    ids: input.finding_ids,
    practiceId: ctx.practiceId,
  });
  if (findings.length !== new Set(input.finding_ids).size) throw notFound("Some findings were not found.");
  const patientId = findings[0].patient_id;
  if (findings.some((f) => f.patient_id !== patientId)) throw badRequest("All findings must belong to one patient.");
  if (findings.some((f) => f.treatment_plan_id)) throw conflict("Some of these findings are already in a treatment plan.", { code: "ALREADY_PLANNED" });

  const [clinic, service] = await Promise.all([
    one(`SELECT id FROM clinics WHERE id = :id`, { id: input.clinic_id }),
    one(`SELECT id, name FROM services WHERE id = :id`, { id: input.service_id }),
  ]);
  if (!clinic) throw notFound("Clinic not found.");
  if (!service) throw notFound("Service not found.");

  const label = (f) => CATEGORIES.find((c) => c.key === f.category)?.findings.find((x) => x.key === f.finding)?.label ?? f.finding;

  return withTransaction(async (transaction) => {
    const mapped = await table.ClinicPatientMapModel.getByClinicPatientId(patientId, clinic.id);
    if (!mapped) await table.ClinicPatientMapModel.create(patientId, clinic.id, { transaction });

    let treatment = await one(
      `SELECT id FROM treatments WHERE patient_id = :patientId AND clinic_id = :clinicId AND service_id = :serviceId AND status = 'active'
        ORDER BY created_at DESC LIMIT 1`,
      { patientId, clinicId: clinic.id, serviceId: service.id },
      { transaction },
    );
    if (!treatment) {
      treatment = await table.TreatmentModel.create(
        req,
        { patient_id: patientId, clinic_id: clinic.id, service_id: service.id },
        { transaction },
      );
    }

    const teeth = new Map();
    for (const f of findings) if (!teeth.has(f.tooth)) teeth.set(f.tooth, PLAN_COLOURS[f.category] ?? "#FF0000");
    const notes = findings.map((f) => ({
      note: `${f.tooth}: ${label(f)}${f.surfaces?.length ? ` (${f.surfaces.join("")})` : ""}${f.note ? ` - ${f.note}` : ""}`,
    }));
    if (input.note) notes.push({ note: input.note });

    const planReq = {
      user_data: req.user_data,
      body: {
        treatment_id: treatment.id,
        patient_id: patientId,
        radiographic_diagnosis: [],
        affected_tooths: [...teeth].map(([tooth, color]) => ({ tooth: String(tooth), color })),
        total_cost: input.total_cost,
        notes,
      },
    };
    const plan = await table.TreatmentPlanModel.create(planReq, { transaction });
    await exec(
      `UPDATE dental_chart_findings SET treatment_plan_id = :planId, updated_at = now() WHERE id IN (:ids)`,
      { planId: plan.id, ids: input.finding_ids },
      { transaction },
    );
    return { treatment_id: treatment.id, treatment_plan_id: plan.id, service_name: service.name, findings: findings.length };
  });
}
