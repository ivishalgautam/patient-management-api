"use strict";
// The practice's medicine list and prescription templates. Every query is
// scoped to the caller's practice.
import { select, one } from "../../db/sql.js";
import { conflict, notFound } from "../../lib/app-error.js";

const MED = `id, name, composition, form, dosage, frequency, tablet_amount, duration, notes`;

// A starter list a dental practice can add in one click.
export const COMMON_MEDICINES = [
  { name: "Amoxicillin 500", composition: "Amoxicillin 500 mg", form: "Capsule", dosage: "500mg", frequency: "1-1-1", tablet_amount: 1, duration: 5, notes: "After food" },
  { name: "Amoxicillin + Clavulanate 625", composition: "Amoxicillin 500 mg + Clavulanic acid 125 mg", form: "Tablet", dosage: "625mg", frequency: "1-0-1", tablet_amount: 1, duration: 5, notes: "After food" },
  { name: "Metronidazole 400", composition: "Metronidazole 400 mg", form: "Tablet", dosage: "400mg", frequency: "1-1-1", tablet_amount: 1, duration: 5, notes: "After food. No alcohol." },
  { name: "Azithromycin 500", composition: "Azithromycin 500 mg", form: "Tablet", dosage: "500mg", frequency: "1-0-0", tablet_amount: 1, duration: 3, notes: "1 hour before food" },
  { name: "Clindamycin 300", composition: "Clindamycin 300 mg", form: "Capsule", dosage: "300mg", frequency: "1-1-1", tablet_amount: 1, duration: 5, notes: "With a full glass of water" },
  { name: "Ibuprofen 400", composition: "Ibuprofen 400 mg", form: "Tablet", dosage: "400mg", frequency: "1-0-1", tablet_amount: 1, duration: 3, notes: "After food" },
  { name: "Ibuprofen + Paracetamol", composition: "Ibuprofen 400 mg + Paracetamol 325 mg", form: "Tablet", dosage: "1 tab", frequency: "1-0-1", tablet_amount: 1, duration: 3, notes: "After food" },
  { name: "Aceclofenac + Paracetamol", composition: "Aceclofenac 100 mg + Paracetamol 325 mg", form: "Tablet", dosage: "1 tab", frequency: "1-0-1", tablet_amount: 1, duration: 3, notes: "After food" },
  { name: "Paracetamol 650", composition: "Paracetamol 650 mg", form: "Tablet", dosage: "650mg", frequency: "sos", tablet_amount: 1, duration: 3, notes: "For pain or fever, at least 6 hours apart" },
  { name: "Ketorolac 10", composition: "Ketorolac 10 mg", form: "Tablet", dosage: "10mg", frequency: "sos", tablet_amount: 1, duration: 2, notes: "For severe pain, after food" },
  { name: "Pantoprazole 40", composition: "Pantoprazole 40 mg", form: "Tablet", dosage: "40mg", frequency: "1-0-0", tablet_amount: 1, duration: 5, notes: "Empty stomach, before breakfast" },
  { name: "Chlorhexidine mouthwash 0.2%", composition: "Chlorhexidine gluconate 0.2%", form: "Mouthwash", dosage: "10ml", frequency: "1-0-1", tablet_amount: 1, duration: 7, notes: "Rinse 30 seconds, don't swallow. Start 24 h after extraction." },
  { name: "Povidone-iodine gargle 2%", composition: "Povidone-iodine 2%", form: "Gargle", dosage: "10ml", frequency: "1-1-1", tablet_amount: 1, duration: 5, notes: "Dilute with equal water" },
  { name: "Benzocaine oral gel", composition: "Benzocaine 20%", form: "Gel", dosage: "Apply thin layer", frequency: "1-1-1", tablet_amount: 1, duration: 5, notes: "Apply on the sore area" },
  { name: "Triamcinolone oral paste", composition: "Triamcinolone acetonide 0.1%", form: "Paste", dosage: "Apply thin layer", frequency: "1-0-1", tablet_amount: 1, duration: 5, notes: "For ulcers, after meals" },
  { name: "Potassium nitrate toothpaste", composition: "Potassium nitrate 5%", form: "Toothpaste", dosage: "Pea size", frequency: "1-0-1", tablet_amount: 1, duration: 30, notes: "For sensitivity" },
  { name: "Serratiopeptidase 10", composition: "Serratiopeptidase 10 mg", form: "Tablet", dosage: "10mg", frequency: "1-0-1", tablet_amount: 1, duration: 5, notes: "After food" },
  { name: "Vitamin B complex", composition: "Vitamin B complex with C", form: "Capsule", dosage: "1 cap", frequency: "1-0-0", tablet_amount: 1, duration: 15, notes: "After food" },
];

export const listMedicines = (ctx, { q } = {}) =>
  select(
    `SELECT ${MED} FROM medicines WHERE practice_id = :practiceId
       AND (:q = '' OR name ILIKE '%' || :q || '%' OR composition ILIKE '%' || :q || '%')
     ORDER BY lower(name) LIMIT 500`,
    { practiceId: ctx.practiceId, q: q ?? "" },
  );

const medValues = (m) => ({
  name: m.name.trim(),
  composition: m.composition || null,
  form: m.form || null,
  dosage: m.dosage || null,
  frequency: m.frequency || null,
  tablet_amount: m.tablet_amount ?? null,
  duration: m.duration ?? null,
  notes: m.notes || null,
});

const isDuplicate = (e) => e?.original?.code === "23505" || e?.parent?.code === "23505";

export async function createMedicine(ctx, input) {
  try {
    return await one(
      `INSERT INTO medicines (practice_id, name, composition, form, dosage, frequency, tablet_amount, duration, notes)
       VALUES (:practiceId, :name, :composition, :form, :dosage, :frequency, :tablet_amount, :duration, :notes) RETURNING ${MED}`,
      { practiceId: ctx.practiceId, ...medValues(input) },
    );
  } catch (e) {
    if (isDuplicate(e)) throw conflict(`"${input.name}" is already in the list.`);
    throw e;
  }
}

export async function updateMedicine(ctx, id, input) {
  try {
    const row = await one(
      `UPDATE medicines SET name = :name, composition = :composition, form = :form, dosage = :dosage, frequency = :frequency,
              tablet_amount = :tablet_amount, duration = :duration, notes = :notes, updated_at = now()
        WHERE id = :id AND practice_id = :practiceId RETURNING ${MED}`,
      { id, practiceId: ctx.practiceId, ...medValues(input) },
    );
    if (!row) throw notFound("Medicine not found.");
    return row;
  } catch (e) {
    if (isDuplicate(e)) throw conflict(`"${input.name}" is already in the list.`);
    throw e;
  }
}

export async function deleteMedicine(ctx, id) {
  const row = await one(`DELETE FROM medicines WHERE id = :id AND practice_id = :practiceId RETURNING id`, { id, practiceId: ctx.practiceId });
  if (!row) throw notFound("Medicine not found.");
}

// Adds the starter list, skipping names the practice already has.
export async function addCommonMedicines(ctx) {
  let added = 0;
  for (const m of COMMON_MEDICINES) {
    const row = await one(
      `INSERT INTO medicines (practice_id, name, composition, form, dosage, frequency, tablet_amount, duration, notes)
       VALUES (:practiceId, :name, :composition, :form, :dosage, :frequency, :tablet_amount, :duration, :notes)
       ON CONFLICT DO NOTHING RETURNING id`,
      { practiceId: ctx.practiceId, ...medValues(m) },
    );
    if (row) added += 1;
  }
  return { added };
}

// --- templates ----------------------------------------------------------------

const TPL = `t.id, t.name, t.items, t.created_by, u.fullname AS created_by_name, t.updated_at`;

export const listTemplates = (ctx) =>
  select(`SELECT ${TPL} FROM prescription_templates t LEFT JOIN users u ON u.id = t.created_by WHERE t.practice_id = :practiceId ORDER BY lower(t.name)`, {
    practiceId: ctx.practiceId,
  });

export async function createTemplate(ctx, input) {
  try {
    const { id } = await one(
      `INSERT INTO prescription_templates (practice_id, name, items, created_by) VALUES (:practiceId, :name, CAST(:items AS jsonb), :userId) RETURNING id`,
      { practiceId: ctx.practiceId, name: input.name.trim(), items: JSON.stringify(input.items), userId: ctx.userId },
    );
    return one(`SELECT ${TPL} FROM prescription_templates t LEFT JOIN users u ON u.id = t.created_by WHERE t.id = :id`, { id });
  } catch (e) {
    if (isDuplicate(e)) throw conflict(`A template called "${input.name}" already exists.`);
    throw e;
  }
}

export async function updateTemplate(ctx, id, input) {
  try {
    const row = await one(
      `UPDATE prescription_templates SET name = :name, items = CAST(:items AS jsonb), updated_at = now()
        WHERE id = :id AND practice_id = :practiceId RETURNING id`,
      { id, practiceId: ctx.practiceId, name: input.name.trim(), items: JSON.stringify(input.items) },
    );
    if (!row) throw notFound("Template not found.");
    return one(`SELECT ${TPL} FROM prescription_templates t LEFT JOIN users u ON u.id = t.created_by WHERE t.id = :id`, { id });
  } catch (e) {
    if (isDuplicate(e)) throw conflict(`A template called "${input.name}" already exists.`);
    throw e;
  }
}

export async function deleteTemplate(ctx, id) {
  const row = await one(`DELETE FROM prescription_templates WHERE id = :id AND practice_id = :practiceId RETURNING id`, { id, practiceId: ctx.practiceId });
  if (!row) throw notFound("Template not found.");
}
