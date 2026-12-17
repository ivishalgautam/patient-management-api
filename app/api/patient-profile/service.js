"use strict";
// Extended patient profile (case number, Aadhaar, address, occupation,
// referral source, medical alerts) and family links between patients.
import { select, one } from "../../db/sql.js";
import { badRequest, conflict, notFound } from "../../lib/app-error.js";

// relation as seen from patient_id; the other side sees the inverse.
const INVERSE = { parent: "child", child: "parent", spouse: "spouse", sibling: "sibling", guardian: "ward", ward: "guardian", other: "other" };
export const RELATIONS = Object.keys(INVERSE);

const PROFILE = `p.id, p.case_number, p.aadhaar, p.occupation, p.address, p.city, p.state, p.pincode, p.medical_alerts,
  to_char(p.registered_on, 'YYYY-MM-DD') AS registered_on, p.source AS referral_source, p.blood_group, p.emergency_contact`;

export async function getProfile(ctx, patientId) {
  const profile = await one(`SELECT ${PROFILE} FROM patients p WHERE p.id = :patientId AND p.practice_id = :practiceId`, {
    patientId,
    practiceId: ctx.practiceId,
  });
  if (!profile) throw notFound("Patient not found.");
  const family = await select(
    `SELECT r.id, CASE WHEN r.patient_id = :patientId THEN r.related_patient_id ELSE r.patient_id END AS patient_id,
            CASE WHEN r.patient_id = :patientId THEN r.relation ELSE :inverse::jsonb ->> r.relation END AS relation,
            u.fullname, u.mobile_number, op.case_number
       FROM patient_relations r
       JOIN patients op ON op.id = CASE WHEN r.patient_id = :patientId THEN r.related_patient_id ELSE r.patient_id END
       JOIN users u ON u.id = op.user_id
      WHERE (r.patient_id = :patientId OR r.related_patient_id = :patientId) AND u.deleted_at IS NULL
      ORDER BY u.fullname`,
    { patientId, inverse: JSON.stringify(INVERSE) },
  );
  return { ...profile, family };
}

export async function updateProfile(ctx, patientId, input) {
  const cols = {
    case_number: input.case_number,
    aadhaar: input.aadhaar,
    occupation: input.occupation,
    address: input.address,
    city: input.city,
    state: input.state,
    pincode: input.pincode,
    registered_on: input.registered_on,
    source: input.referral_source,
    medical_alerts: input.medical_alerts,
  };
  const sets = Object.entries(cols)
    .filter(([, v]) => v !== undefined)
    .map(([k]) => (k === "medical_alerts" ? `medical_alerts = ARRAY[:medical_alerts]::text[]` : k === "source" ? `source = coalesce(:source, '')` : `${k} = :${k}`));
  if (sets.length) {
    const values = Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v === "" ? null : v]));
    if (values.medical_alerts !== undefined) values.medical_alerts = values.medical_alerts?.length ? values.medical_alerts : [null];
    try {
      const row = await one(
        `UPDATE patients SET ${sets.join(", ")}, updated_at = now() WHERE id = :patientId AND practice_id = :practiceId RETURNING id`,
        { ...values, patientId, practiceId: ctx.practiceId },
      );
      if (!row) throw notFound("Patient not found.");
      if (input.medical_alerts !== undefined) {
        await one(`UPDATE patients SET medical_alerts = array_remove(medical_alerts, NULL) WHERE id = :patientId RETURNING id`, { patientId });
      }
    } catch (e) {
      if (e?.original?.code === "23505" || e?.parent?.code === "23505") throw conflict(`Case number ${input.case_number} is already used by another patient.`);
      throw e;
    }
  }
  return getProfile(ctx, patientId);
}

export async function addRelation(ctx, patientId, { related_patient_id: otherId, relation }) {
  if (otherId === patientId) throw badRequest("A patient can't be linked to themselves.");
  const other = await one(`SELECT id FROM patients WHERE id = :otherId AND practice_id = :practiceId`, { otherId, practiceId: ctx.practiceId });
  if (!other) throw notFound("That patient wasn't found.");
  const exists = await one(
    `SELECT id FROM patient_relations WHERE (patient_id = :a AND related_patient_id = :b) OR (patient_id = :b AND related_patient_id = :a)`,
    { a: patientId, b: otherId },
  );
  if (exists) throw conflict("These patients are already linked.");
  await one(
    `INSERT INTO patient_relations (practice_id, patient_id, related_patient_id, relation) VALUES (:practiceId, :a, :b, :relation) RETURNING id`,
    { practiceId: ctx.practiceId, a: patientId, b: otherId, relation },
  );
  return getProfile(ctx, patientId);
}

export async function removeRelation(ctx, patientId, relationId) {
  const row = await one(
    `DELETE FROM patient_relations WHERE id = :relationId AND practice_id = :practiceId AND (patient_id = :patientId OR related_patient_id = :patientId) RETURNING id`,
    { relationId, patientId, practiceId: ctx.practiceId },
  );
  if (!row) throw notFound("Link not found.");
  return getProfile(ctx, patientId);
}

// For the family picker: patients of the practice by name, phone or case no.
export const searchPatients = (ctx, q) =>
  select(
    `SELECT p.id, u.fullname, u.mobile_number, p.case_number FROM patients p JOIN users u ON u.id = p.user_id
      WHERE p.practice_id = :practiceId AND u.deleted_at IS NULL
        AND (u.fullname ILIKE :like OR u.mobile_number LIKE :like OR p.case_number ILIKE :like)
      ORDER BY u.fullname LIMIT 20`,
    { practiceId: ctx.practiceId, like: `%${q}%` },
  );
