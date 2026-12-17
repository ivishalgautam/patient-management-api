"use strict";
import { z } from "zod";
import * as service from "./service.js";

const opt = (max) => z.string().trim().max(max).optional().nullable();
const settingsInput = z.object({
  clinic_id: z.string().uuid(),
  logo_path: opt(255),
  signature_path: opt(255),
  doctor_name: opt(120),
  qualification: opt(160),
  registration_no: opt(60),
  tagline: opt(160),
  phone: opt(40),
  email: z.union([z.literal(""), z.string().email("Enter a valid email.")]).optional().nullable(),
  website: opt(120),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .refine((s) => s === "" || /^[0-9A-Z]{15}$/.test(s), "GSTIN is 15 letters and digits.")
    .optional()
    .nullable(),
  footer_text: opt(300),
  accent_color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Pick a colour.").optional(),
  paper: z.enum(["A4", "A5"]).optional(),
  preprinted: z.boolean().optional(),
  top_margin_mm: z.number().int().min(0).max(120).optional(),
  bottom_margin_mm: z.number().int().min(0).max(80).optional(),
});

// /v1/print
export default async function routes(fastify) {
  fastify.get("/settings", async (req, reply) => reply.ok(await service.getSettings(req.ctx, z.string().uuid().parse(req.query.clinic_id))));
  fastify.put("/settings", async (req, reply) => reply.ok(await service.saveSettings(req.ctx, settingsInput.parse(req.body)), { message: "Print settings saved." }));
  fastify.get("/patient-summary", async (req, reply) =>
    reply.ok(await service.patientSummary(req.ctx, z.object({ patient_id: z.string().uuid(), clinic_id: z.string().uuid() }).parse(req.query))),
  );
}
