import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { buildTestApp } from "../setup/app.js";
import { resetDb } from "../setup/db.js";
import { setupPractice, api } from "../setup/factories.js";

let app;
let A;
let doctor;
let staff;
let other;

const ok = (res) => {
  expect(res.statusCode, res.body).toBeLessThan(400);
  return res.json().data;
};

beforeAll(async () => {
  await resetDb();
  app = await buildTestApp();
  A = await setupPractice(app);
  const B = await setupPractice(app);
  doctor = api(app, A.doctor.token);
  staff = api(app, A.staff.token);
  other = api(app, B.doctor.token);
});
afterAll(async () => app?.close());

describe("periodontal chart", () => {
  let chart;
  const teeth = {
    16: { mobility: 1, furcation: 2, buccal: { pd: [5, 3, 4], gm: [-1, 0, 0], bop: [true, false, true], plaque: [true, true, false] } },
    18: { missing: true },
  };

  it("saves an exam", async () => {
    chart = ok(await doctor.post("/v1/perio-charts", { patient_id: A.patient.id, exam_date: "2026-12-10", teeth, notes: "Generalised gingivitis" }));
    expect(chart).toMatchObject({ exam_date: "2026-12-10", notes: "Generalised gingivitis" });
    expect(chart.teeth["16"].buccal.pd).toEqual([5, 3, 4]);
    expect(chart.created_by_name).toBeTruthy();
  });

  it("rejects bad readings and tooth numbers", async () => {
    const bad = (t) => doctor.post("/v1/perio-charts", { patient_id: A.patient.id, teeth: t });
    expect((await bad({ 19: { mobility: 1 } })).statusCode).toBe(400);
    expect((await bad({ 16: { mobility: 4 } })).statusCode).toBe(400);
    expect((await bad({ 16: { buccal: { pd: [3, 3] } } })).statusCode).toBe(400);
    expect((await bad({ 16: { colour: "red" } })).statusCode).toBe(400);
  });

  it("lists, updates and deletes", async () => {
    ok(await doctor.post("/v1/perio-charts", { patient_id: A.patient.id, exam_date: "2026-12-15", teeth: {} }));
    const list = ok(await staff.get(`/v1/perio-charts?patient_id=${A.patient.id}`));
    expect(list.map((c) => c.exam_date)).toEqual(["2026-12-15", "2026-12-10"]);
    const updated = ok(await doctor.put(`/v1/perio-charts/${chart.id}`, { teeth: { 16: { mobility: 2 } } }));
    expect(updated.teeth).toEqual({ 16: { mobility: 2 } });
    expect(updated.notes).toBe("Generalised gingivitis");
    ok(await doctor.delete(`/v1/perio-charts/${chart.id}`));
    expect((await doctor.get(`/v1/perio-charts/${chart.id}`)).statusCode).toBe(404);
  });

  it("keeps other practices out", async () => {
    const [latest] = ok(await doctor.get(`/v1/perio-charts?patient_id=${A.patient.id}`));
    expect((await other.get(`/v1/perio-charts?patient_id=${A.patient.id}`)).statusCode).toBeGreaterThanOrEqual(403);
    expect((await other.get(`/v1/perio-charts/${latest.id}`)).statusCode).toBeGreaterThanOrEqual(403);
    expect((await other.put(`/v1/perio-charts/${latest.id}`, { notes: "x" })).statusCode).toBeGreaterThanOrEqual(403);
  });
});
