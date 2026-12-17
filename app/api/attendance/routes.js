"use strict";
import { z } from "zod";
import * as service from "./service.js";

const clinic = z.object({ clinic_id: z.string().uuid() });
const time = z.string().regex(/^\d{2}:\d{2}$/, "Use HH:MM.");

// /v1/attendance
export default async function routes(fastify) {
  fastify.get("/today", async (req, reply) => reply.ok(await service.today(req.ctx, clinic.parse(req.query).clinic_id)));
  fastify.post("/check-in", async (req, reply) => reply.ok(await service.checkIn(req.ctx, clinic.parse(req.body).clinic_id, req.ip), { message: "Checked in." }));
  fastify.post("/check-out", async (req, reply) => reply.ok(await service.checkOut(req.ctx, clinic.parse(req.body).clinic_id, req.ip), { message: "Checked out." }));
  fastify.get("/month", async (req, reply) => {
    const q = clinic.extend({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), format: z.enum(["json", "xlsx"]).default("json") }).parse(req.query);
    if (q.format === "xlsx") {
      return reply
        .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .header("content-disposition", `attachment; filename="attendance-${q.month}.xlsx"`)
        .send(await service.monthWorkbook(req.ctx, q));
    }
    return reply.ok(await service.month(req.ctx, q));
  });
  fastify.put("/day", async (req, reply) => {
    const input = clinic
      .extend({
        user_id: z.string().uuid(),
        work_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        check_in: time.nullable().optional(),
        check_out: time.nullable().optional(),
        note: z.string().trim().max(200).nullable().optional(),
      })
      .parse(req.body);
    await service.setDay(req.ctx, input);
    return reply.ok(null, { message: "Attendance updated." });
  });
}
