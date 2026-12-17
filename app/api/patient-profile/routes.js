"use strict";
import { z } from "zod";
import * as service from "./service.js";

const text = (max) => z.string().trim().max(max).optional().nullable();
const profileInput = z.object({
  case_number: text(40),
  aadhaar: z
    .string()
    .transform((s) => s.replace(/\s/g, ""))
    .refine((s) => s === "" || /^\d{12}$/.test(s), "Aadhaar is 12 digits.")
    .optional()
    .nullable(),
  occupation: text(120),
  address: text(500),
  city: text(120),
  state: text(120),
  pincode: z
    .string()
    .trim()
    .refine((s) => s === "" || /^\d{6}$/.test(s), "PIN code is 6 digits.")
    .optional()
    .nullable(),
  registered_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  referral_source: text(120),
  medical_alerts: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
});
const relationInput = z.object({ related_patient_id: z.string().uuid(), relation: z.enum(service.RELATIONS) });
const params = z.object({ patient_id: z.string().uuid() });

// /v1/patient-profile
export default async function routes(fastify) {
  fastify.get("/search", async (req, reply) =>
    reply.ok(await service.searchPatients(req.ctx, z.string().trim().min(2).max(60).parse(req.query.q ?? ""))),
  );
  fastify.get("/:patient_id", async (req, reply) => reply.ok(await service.getProfile(req.ctx, params.parse(req.params).patient_id)));
  fastify.put("/:patient_id", async (req, reply) =>
    reply.ok(await service.updateProfile(req.ctx, params.parse(req.params).patient_id, profileInput.parse(req.body)), { message: "Profile saved." }),
  );
  fastify.post("/:patient_id/relations", async (req, reply) =>
    reply.ok(await service.addRelation(req.ctx, params.parse(req.params).patient_id, relationInput.parse(req.body)), { message: "Family member linked." }),
  );
  fastify.delete("/:patient_id/relations/:relation_id", async (req, reply) =>
    reply.ok(await service.removeRelation(req.ctx, params.parse(req.params).patient_id, z.string().uuid().parse(req.params.relation_id)), { message: "Link removed." }),
  );
}
