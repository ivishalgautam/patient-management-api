"use strict";
import * as service from "./service.js";
import { uuidParam } from "../../validation-schema/leads-config.schema.js";
import { perioInput, perioQuery, perioUpdate } from "../../validation-schema/perio-chart.schema.js";

const id = (req) => uuidParam.parse(req.params).id;

// Authenticated: /v1/perio-charts
export default async function routes(fastify) {
  fastify.get("/", async (req, reply) => reply.ok(await service.listCharts(perioQuery.parse(req.query ?? {}))));
  fastify.get("/:id", async (req, reply) => reply.ok(await service.getChart(id(req))));
  fastify.post("/", async (req, reply) =>
    reply.code(201).ok(await service.createChart(req.ctx, perioInput.parse(req.body)), { message: "Periodontal chart saved." }),
  );
  fastify.put("/:id", async (req, reply) => reply.ok(await service.updateChart(req.ctx, id(req), perioUpdate.parse(req.body ?? {})), { message: "Saved." }));
  fastify.delete("/:id", async (req, reply) => reply.ok(await service.deleteChart(req.ctx, id(req)), { message: "Periodontal chart deleted." }));
}
