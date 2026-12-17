"use strict";
import { z } from "zod";
import { isTooth } from "../api/dental-chart/catalog.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-17.");
// Three sites per side, in the order distal, mid, mesial.
const three = (item) => z.array(item).length(3);
const mm = (min, max) => z.number().int().min(min).max(max).nullable();
const side = z
  .object({
    pd: three(mm(0, 15)).optional(), // probing depth
    gm: three(mm(-10, 10)).optional(), // gingival margin (negative = recession)
    bop: three(z.boolean()).optional(), // bleeding on probing
    plaque: three(z.boolean()).optional(),
  })
  .strict();
const tooth = z
  .object({
    missing: z.boolean().optional(),
    implant: z.boolean().optional(),
    mobility: mm(0, 3).optional(),
    furcation: mm(0, 3).optional(),
    buccal: side.optional(),
    lingual: side.optional(),
    note: z.string().trim().max(500).optional().nullable(),
  })
  .strict();
const teeth = z
  .record(z.string(), tooth)
  .refine((t) => Object.keys(t).every((k) => /^\d{2}$/.test(k) && isTooth(Number(k))), "Teeth must be FDI numbers.");

export const perioQuery = z.object({ patient_id: z.string().uuid() });
export const perioInput = z.object({
  patient_id: z.string().uuid(),
  exam_date: date.optional(),
  teeth: teeth.default({}),
  notes: z.string().trim().max(4000).optional().nullable(),
});
export const perioUpdate = perioInput.omit({ patient_id: true }).partial();
