"use strict";
import * as service from "./service.js";
import { uuidParam } from "../../validation-schema/leads-config.schema.js";
import { chartQuery, findingInput, findingUpdate, planInput } from "../../validation-schema/dental-chart.schema.js";

const id = (req) => uuidParam.parse(req.params).id;

// Authenticated: /v1/dental-chart
export default async function routes(fastify) {
  fastify.get("/catalog", async (req, reply) => reply.ok(service.catalog()));
  fastify.get("/", async (req, reply) => reply.ok(await service.listFindings(chartQuery.parse(req.query ?? {}))));
  fastify.post("/", async (req, reply) =>
    reply.code(201).ok(await service.addFindings(req.ctx, findingInput.parse(req.body)), { message: "Finding added." }),
  );
  fastify.post("/plan", async (req, reply) =>
    reply.code(201).ok(await service.createPlanFromFindings(req.ctx, req, planInput.parse(req.body)), { message: "Added to treatment plan." }),
  );
  fastify.put("/:id", async (req, reply) => reply.ok(await service.updateFinding(req.ctx, id(req), findingUpdate.parse(req.body ?? {})), { message: "Saved." }));
  fastify.delete("/:id", async (req, reply) => reply.ok(await service.deleteFinding(req.ctx, id(req)), { message: "Finding deleted." }));
}
