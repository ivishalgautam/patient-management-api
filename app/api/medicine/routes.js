"use strict";
import { z } from "zod";
import * as service from "./service.js";

const FREQUENCIES = ["1-0-0", "0-0-1", "1-0-1", "1-1-1", "0-1-0", "1-1-1-1", "sos", "stat", "morning", "afternoon", "evening"];
const opt = (schema) => schema.optional().nullable();

const medicineInput = z.object({
  name: z.string().trim().min(1, "Name is required.").max(160),
  composition: opt(z.string().max(255)),
  form: opt(z.string().max(40)),
  dosage: opt(z.string().max(60)),
  frequency: opt(z.enum(FREQUENCIES)),
  tablet_amount: opt(z.number().int().min(1).max(20)),
  duration: opt(z.number().int().min(1).max(365)),
  notes: opt(z.string().max(255)),
});

// Same row shape as a prescription item.
const templateInput = z.object({
  name: z.string().trim().min(1, "Name the template.").max(120),
  items: z
    .array(
      z.object({
        medicine_name: z.string().trim().min(1).max(160),
        dosage: z.string().max(60).default(""),
        tablet_amount: z.number().int().min(1).max(20).default(1),
        frequency: z.enum(FREQUENCIES),
        duration: z.number().positive().max(365),
        notes: opt(z.string().max(255)),
      }),
    )
    .min(1, "Add at least one medicine.")
    .max(30),
});
const idParam = z.object({ id: z.string().uuid() });

// /v1/medicines and /v1/medicines/templates
export default async function routes(fastify) {
  fastify.get("/", async (req, reply) => reply.ok(await service.listMedicines(req.ctx, req.query)));
  fastify.post("/", async (req, reply) =>
    reply.ok(await service.createMedicine(req.ctx, medicineInput.parse(req.body)), { message: "Medicine added." }),
  );
  fastify.post("/common", async (req, reply) => {
    const res = await service.addCommonMedicines(req.ctx);
    return reply.ok(res, { message: res.added ? `Added ${res.added} medicines.` : "You already have all of them." });
  });

  fastify.get("/templates", async (req, reply) => reply.ok(await service.listTemplates(req.ctx)));
  fastify.post("/templates", async (req, reply) =>
    reply.ok(await service.createTemplate(req.ctx, templateInput.parse(req.body)), { message: "Template saved." }),
  );
  fastify.put("/templates/:id", async (req, reply) =>
    reply.ok(await service.updateTemplate(req.ctx, idParam.parse(req.params).id, templateInput.parse(req.body)), { message: "Template saved." }),
  );
  fastify.delete("/templates/:id", async (req, reply) => {
    await service.deleteTemplate(req.ctx, idParam.parse(req.params).id);
    return reply.ok(null, { message: "Template deleted." });
  });

  fastify.put("/:id", async (req, reply) =>
    reply.ok(await service.updateMedicine(req.ctx, idParam.parse(req.params).id, medicineInput.parse(req.body)), { message: "Medicine saved." }),
  );
  fastify.delete("/:id", async (req, reply) => {
    await service.deleteMedicine(req.ctx, idParam.parse(req.params).id);
    return reply.ok(null, { message: "Medicine deleted." });
  });
}
