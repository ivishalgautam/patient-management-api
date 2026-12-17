"use strict";
import { z } from "zod";
import * as service from "./service.js";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const rangeQuery = z
  .object({ clinic_id: z.string().uuid(), from: date, to: date, format: z.enum(["json", "xlsx"]).default("json") })
  .refine((q) => q.from <= q.to, "From must be before to.");

// /v1/clinic-reports
export default async function routes(fastify) {
  fastify.get("/", async (req, reply) => reply.ok(service.describeReports()));
  fastify.get("/overview", async (req, reply) => reply.ok(await service.overview(req.ctx, rangeQuery.parse(req.query))));
  fastify.get("/:key", async (req, reply) => {
    const query = rangeQuery.parse(req.query);
    const report = await service.runReport(req.ctx, req.params.key, query);
    if (query.format === "xlsx") {
      const name = `${report.key}-${report.ranged ? `${report.from}-to-${report.to}` : "current"}.xlsx`;
      return reply
        .header("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .header("Content-Disposition", `attachment; filename="${name}"`)
        .send(service.toWorkbook(report));
    }
    return reply.ok(report);
  });
}
