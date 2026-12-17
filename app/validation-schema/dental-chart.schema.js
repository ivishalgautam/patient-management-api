"use strict";
import { z } from "zod";
import { SURFACES, isTooth } from "../api/dental-chart/catalog.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-17.");
const tooth = z.coerce.number().int().refine(isTooth, "Use an FDI tooth number (11-48, or 51-85 for primary teeth).");
const surfaceList = z.array(z.enum(SURFACES)).max(5).transform((s) => [...new Set(s)]);
const note = z.string().trim().max(2000).optional().nullable();

export const chartQuery = z.object({
  patient_id: z.string().uuid(),
  include_resolved: z.enum(["true", "false"]).optional().transform((v) => v !== "false"),
});

// One finding, charted on one or more teeth at once.
export const findingInput = z.object({
  patient_id: z.string().uuid(),
  teeth: z.array(tooth).min(1).max(52),
  category: z.string().min(1).max(30),
  finding: z.string().min(1).max(40),
  surfaces: surfaceList.optional().default([]),
  note,
  recorded_on: date.optional(),
});

export const findingUpdate = z.object({
  surfaces: surfaceList.optional(),
  note,
  recorded_on: date.optional(),
  resolved_on: date.nullable().optional(),
});

export const planInput = z.object({
  finding_ids: z.array(z.string().uuid()).min(1).max(100),
  clinic_id: z.string().uuid(),
  service_id: z.string().uuid(),
  total_cost: z.coerce.number().int("Use whole rupees.").min(0).max(100_000_000).default(0),
  note: z.string().trim().max(2000).optional().nullable(),
});
