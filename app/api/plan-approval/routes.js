"use strict";
import { z } from "zod";
import * as service from "./service.js";

const listQuery = z.object({ patient_id: z.string().uuid(), clinic_id: z.string().uuid() });
const createInput = z.object({
  patient_id: z.string().uuid(),
  clinic_id: z.string().uuid(),
  plan_ids: z.array(z.string().uuid()).min(1, "Pick at least one plan item.").max(50),
  message: z.string().max(1000).optional().nullable(),
});
const emailInput = z.object({
  patient_id: z.string().uuid(),
  email: z.string().email("Enter a valid email."),
  url: z.string().url(),
  text: z.string().min(1).max(2000),
});
const respondInput = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("approve"), signed_name: z.string().trim().min(2, "Type your full name to approve.").max(120) }),
  z.object({ decision: z.literal("decline"), reason: z.string().trim().max(1000).optional() }),
]);
const tokenParam = z.object({ token: z.string().min(20).max(64) });

// Staff: /v1/plan-approvals
export default async function routes(fastify) {
  fastify.get("/", async (req, reply) => reply.ok(await service.listForPatient(req.ctx, listQuery.parse(req.query))));
  fastify.post("/", async (req, reply) => reply.ok(await service.createRequest(req.ctx, createInput.parse(req.body))));
  fastify.post("/email", async (req, reply) =>
    reply.ok(await service.emailRequest(req.ctx, emailInput.parse(req.body)), { message: "Email queued." }),
  );
  // Patient app: the signed-in patient's own requests.
  fastify.get("/mine", async (req, reply) => reply.ok(await service.listMine(req.ctx)));
  fastify.post("/mine/:id/respond", async (req, reply) =>
    reply.ok(await service.respondMine(req.ctx, z.string().uuid().parse(req.params.id), respondInput.parse(req.body ?? {}), { ip: req.ip })),
  );
  fastify.delete("/:id", async (req, reply) => {
    await service.cancelRequest(req.ctx, z.string().uuid().parse(req.params.id));
    return reply.ok(null, { message: "Request cancelled." });
  });
}

// Public (the patient's link): /v1/public/plan-approvals
export async function publicPlanApprovalRoutes(fastify) {
  const limit = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } };
  fastify.get("/:token", limit, async (req, reply) => reply.ok(await service.publicView(tokenParam.parse(req.params).token)));
  fastify.post("/:token/respond", limit, async (req, reply) =>
    reply.ok(await service.respond(tokenParam.parse(req.params).token, respondInput.parse(req.body ?? {}), { ip: req.ip })),
  );
}
