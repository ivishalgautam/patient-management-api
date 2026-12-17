import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { buildTestApp } from "../setup/app.js";
import { resetDb, query } from "../setup/db.js";
import { setupPractice, api } from "../setup/factories.js";

let app;
let A;
let B;
let plans;
const body = (res) => {
  expect(res.statusCode, res.body).toBeLessThan(400);
  return res.json().data;
};
const pub = (method, url, payload) => app.inject({ method, url: `/v1/public/plan-approvals/${url}`, payload });

beforeAll(async () => {
  await resetDb();
  app = await buildTestApp();
  A = await setupPractice(app);
  B = await setupPractice(app);
  const doctor = api(app, A.doctor.token);
  body(await doctor.post("/v1/treatments", { patient_id: A.patient.id, clinic_id: A.clinic.id, service_id: A.service.id }));
  const [t] = await query(`SELECT id FROM treatments WHERE patient_id = :pid`, { pid: A.patient.id });
  for (const [cost, discount] of [[2500, 500], [1200, 0]]) {
    body(await doctor.post("/v1/treatment-plans", { treatment_id: t.id, patient_id: A.patient.id, total_cost: cost, discount, notes: [], affected_tooths: [{ tooth: "36", color: "#E5484D" }] }));
  }
  plans = await query(`SELECT id, total_cost, discount FROM treatment_plans WHERE patient_id = :pid ORDER BY total_cost DESC`, { pid: A.patient.id });
});
afterAll(async () => app?.close());

describe("treatment plan approval", () => {
  let link;

  it("stores per-item discounts", () => {
    expect(plans.map((p) => [p.total_cost, p.discount])).toEqual([[2500, 500], [1200, 0]]);
  });

  it("makes a link with the totals", async () => {
    const res = body(await api(app, A.doctor.token).post("/v1/plan-approvals", { patient_id: A.patient.id, clinic_id: A.clinic.id, plan_ids: plans.map((p) => p.id) }));
    expect(res).toMatchObject({ total: 3700, discount: 500 });
    expect(res.url).toMatch(/\/approve\/[\w-]{20,}$/);
    link = res.url.split("/approve/")[1];
    const list = body(await api(app, A.doctor.token).get(`/v1/plan-approvals?patient_id=${A.patient.id}&clinic_id=${A.clinic.id}`));
    expect(list.items).toHaveLength(2);
    expect(list.requests[0].status).toBe("pending");
  });

  it("keeps other practices out", async () => {
    const res = await api(app, B.doctor.token).post("/v1/plan-approvals", { patient_id: A.patient.id, clinic_id: B.clinic.id, plan_ids: [plans[0].id] });
    expect(res.statusCode).toBeGreaterThanOrEqual(403);
  });

  it("shows the plan without login and records approval", async () => {
    const view = body(await pub("GET", link));
    expect(view).toMatchObject({ status: "pending", total: 3700, discount: 500 });
    expect(view.items[0]).toMatchObject({ teeth: ["36"], total_cost: 2500, discount: 500 });
    expect(view).not.toHaveProperty("patient_id");

    expect((await pub("POST", `${link}/respond`, { decision: "approve", signed_name: "" })).statusCode).toBe(400);
    const done = body(await pub("POST", `${link}/respond`, { decision: "approve", signed_name: "Test Patient" }));
    expect(done).toMatchObject({ status: "approved", signed_name: "Test Patient" });
    expect((await pub("POST", `${link}/respond`, { decision: "decline" })).statusCode).toBe(409);
    const approved = await query(`SELECT approved_at FROM treatment_plans WHERE patient_id = :pid`, { pid: A.patient.id });
    expect(approved.every((p) => p.approved_at)).toBe(true);
  });

  it("refuses unknown and already-approved items", async () => {
    expect((await pub("GET", "x".repeat(32))).statusCode).toBe(404);
    const res = await api(app, A.doctor.token).post("/v1/plan-approvals", { patient_id: A.patient.id, clinic_id: A.clinic.id, plan_ids: [plans[0].id] });
    expect(res.statusCode).toBe(409);
  });
});
