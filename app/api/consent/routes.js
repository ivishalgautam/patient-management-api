"use strict";
import { z } from "zod";
import * as service from "./service.js";
import { strokesToDataUrl } from "../../lib/signature-svg.js";

const templateInput = z.object({ name: z.string().trim().min(1, "Name the template.").max(120), body: z.string().trim().min(20, "Write the consent text.").max(20000) });
const createInput = z.object({
  patient_id: z.string().uuid(),
  clinic_id: z.string().uuid(),
  treatment_id: z.string().uuid().optional().nullable(),
  template_id: z.string().uuid().optional().nullable(),
  title: z.string().trim().max(160).optional().nullable(),
  body: z.string().max(20000).optional().nullable(),
});
// A PNG data URL from the web signature pad, or pen strokes from the apps
// (the server draws those itself).
const point = z.tuple([z.number().min(-10).max(5000), z.number().min(-10).max(5000)]);
const signInput = z
  .object({
    signed_name: z.string().trim().min(2, "Type your full name.").max(120),
    signer_relation: z.string().trim().max(40).optional().nullable(),
    signature: z
      .string()
      .max(400_000, "Signature image is too large.")
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/, "Sign in the box first.")
      .optional(),
    strokes: z
      .object({
        width: z.number().positive().max(5000),
        height: z.number().positive().max(5000),
        strokes: z.array(z.array(point).min(1).max(3000)).min(1, "Sign in the box first.").max(200),
      })
      .optional(),
  })
  .refine((v) => v.signature || v.strokes, { message: "Sign in the box first.", path: ["signature"] })
  .transform(({ strokes, ...v }) => ({ ...v, signature: v.signature ?? strokesToDataUrl(strokes) }));
const id = (req) => z.string().uuid().parse(req.params.id);

// Staff: /v1/consents
export default async function routes(fastify) {
  fastify.get("/templates", async (req, reply) => reply.ok(await service.listTemplates(req.ctx)));
  fastify.post("/templates", async (req, reply) => reply.ok(await service.saveTemplate(req.ctx, null, templateInput.parse(req.body)), { message: "Template saved." }));
  fastify.put("/templates/:id", async (req, reply) => reply.ok(await service.saveTemplate(req.ctx, id(req), templateInput.parse(req.body)), { message: "Template saved." }));
  fastify.delete("/templates/:id", async (req, reply) => {
    await service.deleteTemplate(req.ctx, id(req));
    return reply.ok(null, { message: "Template deleted." });
  });
  fastify.get("/", async (req, reply) => reply.ok(await service.listConsents(req.ctx, z.string().uuid().parse(req.query.patient_id))));
  fastify.post("/", async (req, reply) => reply.ok(await service.createConsent(req.ctx, createInput.parse(req.body))));
  // Patient app: the signed-in patient's own consents.
  fastify.get("/mine", async (req, reply) => reply.ok(await service.listMine(req.ctx)));
  fastify.post("/mine/:id/sign", { bodyLimit: 600 * 1024 }, async (req, reply) => reply.ok(await service.signMine(req.ctx, id(req), signInput.parse(req.body ?? {}), { ip: req.ip })));
  fastify.get("/:id", async (req, reply) => reply.ok(await service.getConsent(req.ctx, id(req))));
  fastify.delete("/:id", async (req, reply) => {
    await service.cancelConsent(req.ctx, id(req));
    return reply.ok(null, { message: "Consent cancelled." });
  });
}

// Public: /v1/public/consents
export async function publicConsentRoutes(fastify) {
  const limit = { config: { rateLimit: { max: 20, timeWindow: "1 minute" } }, bodyLimit: 600 * 1024 };
  const token = (req) => z.string().min(20).max(64).parse(req.params.token);
  fastify.get("/:token", limit, async (req, reply) => reply.ok(await service.publicView(token(req))));
  fastify.post("/:token/sign", limit, async (req, reply) => reply.ok(await service.sign(token(req), signInput.parse(req.body ?? {}), { ip: req.ip })));
}
