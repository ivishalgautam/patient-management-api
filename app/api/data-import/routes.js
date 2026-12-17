"use strict";
import { z } from "zod";
import * as service from "./service.js";
import { badRequest } from "../../lib/app-error.js";

const runInput = z.object({
  kind: z.enum(["patients", "treatments", "payments"]),
  clinic_id: z.string().uuid(),
  mapping: z.record(z.string(), z.string().max(200)),
  rows: z.array(z.record(z.string(), z.any())).min(1).max(service.MAX_ROWS),
  fallback_service_id: z.string().uuid().optional().nullable(),
  dry_run: z.boolean().default(true),
});

// Authenticated: /v1/data-import
export default async function routes(fastify) {
  fastify.get("/kinds", async (req, reply) => reply.ok(service.describeKinds()));

  // multipart: file (xlsx, xls or csv). Answers headers, rows and a guess at
  // the import type and column mapping; nothing is written.
  fastify.post("/preview", async (req, reply) => {
    const file = await req.file();
    if (!file) throw badRequest("Attach a file.");
    if (!/\.(xlsx|xls|csv)$/i.test(file.filename ?? "")) throw badRequest("Use an Excel (.xlsx, .xls) or CSV file.");
    return reply.ok(service.readWorkbook(await file.toBuffer()));
  });

  fastify.post("/run", { bodyLimit: 50 * 1024 * 1024 }, async (req, reply) =>
    reply.ok(await service.runImport(req.ctx, { id: req.ctx.userId }, runInput.parse(req.body))),
  );
}
