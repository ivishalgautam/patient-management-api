import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { buildTestApp } from "../setup/app.js";
import { resetDb, query } from "../setup/db.js";
import { setupPractice, api } from "../setup/factories.js";
import { clinicToday } from "../../app/lib/booking-rules.js";

let app;
let A;
let B;
let today;
const body = (res) => {
  expect(res.statusCode, res.body).toBeLessThan(400);
  return res.json().data;
};
const shift = (iso, days) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

beforeAll(async () => {
  await resetDb();
  app = await buildTestApp();
  A = await setupPractice(app);
  B = await setupPractice(app);
  today = await clinicToday();
});
afterAll(async () => app?.close());

describe("follow-ups and today", () => {
  let overdue;

  it("adds follow-ups and filters them by due date", async () => {
    const staff = api(app, A.staff.token);
    const base = { clinic_id: A.clinic.id, patient_id: A.patient.id };
    overdue = body(await staff.post("/v1/follow-ups", { ...base, due_date: shift(today, -2), reason: "Check extraction socket" }));
    body(await staff.post("/v1/follow-ups", { ...base, due_date: today, reason: "Call about crown" }));
    body(await staff.post("/v1/follow-ups", { ...base, due_date: shift(today, 180), reason: "6-month cleaning" }));
    expect((await staff.post("/v1/follow-ups", { ...base, due_date: "31-12-2026", reason: "x" })).statusCode).toBe(400);

    const ask = async (due) => body(await staff.get(`/v1/follow-ups?clinic_id=${A.clinic.id}&due=${due}`)).map((f) => f.reason);
    expect(await ask("overdue")).toEqual(["Check extraction socket"]);
    expect(await ask("today")).toEqual(["Call about crown"]);
    expect(await ask("upcoming")).toEqual(["6-month cleaning"]);
    expect(await ask("open")).toHaveLength(3);
  });

  it("marks one done and keeps other practices out", async () => {
    const staff = api(app, A.staff.token);
    const done = body(await staff.put(`/v1/follow-ups/${overdue.id}`, { status: "done", outcome: "Healing well" }));
    expect(done).toMatchObject({ status: "done", outcome: "Healing well" });
    expect(done.done_at).toBeTruthy();
    const other = api(app, B.doctor.token);
    expect((await other.put(`/v1/follow-ups/${overdue.id}`, { status: "open" })).statusCode).toBe(404);
    expect(body(await other.get("/v1/follow-ups?due=all"))).toHaveLength(0);
    expect((await other.post("/v1/follow-ups", { clinic_id: A.clinic.id, patient_id: A.patient.id, due_date: today, reason: "x" })).statusCode).toBeGreaterThanOrEqual(403);
  });

  it("builds the today list", async () => {
    await query(`UPDATE users SET dob = :dob WHERE id = (SELECT user_id FROM patients WHERE id = :pid)`, { dob: `1990${today.slice(4)}`, pid: A.patient.id });
    await query(`INSERT INTO clinic_patient_mappings (id, clinic_id, patient_id, created_at, updated_at) SELECT gen_random_uuid(), :cid, :pid, now(), now()
                 WHERE NOT EXISTS (SELECT 1 FROM clinic_patient_mappings WHERE clinic_id = :cid AND patient_id = :pid)`, { cid: A.clinic.id, pid: A.patient.id });
    const t = body(await api(app, A.staff.token).get(`/v1/follow-ups/today?clinic_id=${A.clinic.id}`));
    expect(t.date).toBe(today);
    expect(t.follow_ups.map((f) => f.reason)).toEqual(["Call about crown"]);
    expect(t.birthdays).toHaveLength(1);
    expect(t.birthdays[0].age).toBe(Number(today.slice(0, 4)) - 1990);
    expect(Array.isArray(t.appointments)).toBe(true);
    expect((await api(app, B.doctor.token).get(`/v1/follow-ups/today?clinic_id=${A.clinic.id}`)).statusCode).toBeGreaterThanOrEqual(403);
  });
});
