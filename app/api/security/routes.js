"use strict";
import { z } from "zod";
import * as service from "./service.js";

// /v1/security
export default async function routes(fastify) {
  fastify.get("/", async (req, reply) => reply.ok(await service.getSecurity(req.ctx, req.ip)));
  fastify.put("/", async (req, reply) =>
    reply.ok(await service.saveSecurity(req.ctx, z.object({ allowed_ips: z.array(z.string().trim().min(1).max(60)).max(50) }).parse(req.body), req.ip), {
      message: "Sign-in rules saved.",
    }),
  );
  // Signs yourself out of every device. Answers 200; the app then signs out.
  fastify.post("/logout-everywhere", async (req, reply) => reply.ok(await service.logoutEverywhere(req.ctx, null), { message: "Signed out on every device." }));
  // A manager signs out one team member, or all staff ("staff").
  fastify.post("/logout-user", async (req, reply) =>
    reply.ok(await service.logoutEverywhere(req.ctx, z.object({ user_id: z.union([z.literal("staff"), z.string().uuid()]) }).parse(req.body).user_id), {
      message: "Signed out.",
    }),
  );
  fastify.get("/activity", async (req, reply) => {
    const q = z
      .object({
        user_id: z.string().uuid().optional(),
        action: z.enum(["create", "update", "delete", "login", "login_failed", "login_blocked", "sign-in"]).optional(),
        area: z.string().max(60).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        page: z.coerce.number().int().min(1).default(1),
        limit: z.coerce.number().int().min(1).max(200).default(50),
      })
      .parse(req.query);
    return reply.ok(await service.listActivity(req.ctx, q));
  });
  fastify.get("/team", async (req, reply) => reply.ok(await service.listTeam(req.ctx)));
}
