"use strict";
import { z } from "zod";
import * as service from "./service.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-31.");
const listQuery = z.object({
  clinic_id: z.string().uuid().optional(),
  patient_id: z.string().uuid().optional(),
  assigned_to: z.string().uuid().optional(),
  due: z.enum(["overdue", "today", "upcoming", "open", "done", "all"]).default("open"),
});
const createInput = z.object({
  clinic_id: z.string().uuid(),
  patient_id: z.string().uuid(),
  treatment_id: z.string().uuid().optional().nullable(),
  due_date: date,
  reason: z.string().trim().min(1, "Say what the follow-up is for.").max(200),
  notes: z.string().max(2000).optional().nullable(),
  assigned_to: z.string().uuid().optional().nullable(),
});
const updateInput = z.object({
  due_date: date.optional(),
  reason: z.string().trim().min(1).max(200).optional(),
  notes: z.string().max(2000).optional().nullable(),
  assigned_to: z.string().uuid().optional().nullable(),
  status: z.enum(["open", "done", "cancelled"]).optional(),
  outcome: z.string().max(2000).optional().nullable(),
});
const idParam = z.object({ id: z.string().uuid() });

// /v1/follow-ups
export default async function routes(fastify) {
  fastify.get("/today", async (req, reply) =>
    reply.ok(await service.today(req.ctx, z.object({ clinic_id: z.string().uuid() }).parse(req.query))),
  );
  fastify.get("/", async (req, reply) => reply.ok(await service.listFollowUps(req.ctx, listQuery.parse(req.query))));
  fastify.post("/", async (req, reply) =>
    reply.ok(await service.createFollowUp(req.ctx, createInput.parse(req.body)), { message: "Follow-up added." }),
  );
  fastify.put("/:id", async (req, reply) =>
    reply.ok(await service.updateFollowUp(req.ctx, idParam.parse(req.params).id, updateInput.parse(req.body)), { message: "Follow-up saved." }),
  );
  fastify.delete("/:id", async (req, reply) => {
    await service.deleteFollowUp(req.ctx, idParam.parse(req.params).id);
    return reply.ok(null, { message: "Follow-up deleted." });
  });
}
