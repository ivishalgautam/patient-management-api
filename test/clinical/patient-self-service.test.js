import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { buildTestApp } from "../setup/app.js";
import { resetDb, query } from "../setup/db.js";
import { setupPractice, api, createPatient } from "../setup/factories.js";
import authToken from "../../app/helpers/auth.js";

let app;
let A;
let patientToken;
let otherToken;
const body = (res) => {
  expect(res.statusCode, res.body).toBeLessThan(400);
  return res.json().data;
};
const tokenFor = async (userId) => {
  const [user] = await query(`SELECT id, role, token_version FROM users WHERE id = :id`, { id: userId });
  return authToken.generateAccessToken(user)[0];
};
const strokes = { width: 300, height: 120, strokes: [[[10, 60], [80, 20], [150, 90]], [[200, 50]]] };

beforeAll(async () => {
  await resetDb();
  app = await buildTestApp();
  A = await setupPractice(app);
  patientToken = await tokenFor(A.patient.user.id);
  const other = await createPatient(app, A.doctor.token, { fullname: "Other Person" });
  otherToken = await tokenFor(other.user.id);
});
afterAll(async () => app?.close());

describe("patient app: consents and plan approvals", () => {
  it("lists and signs the patient's own consents with drawn strokes", async () => {
    const doctor = api(app, A.doctor.token);
    const c = body(await doctor.post("/v1/consents", { patient_id: A.patient.id, clinic_id: A.clinic.id, title: "Scaling", body: "I agree to scaling and polishing of my teeth." }));
    const mine = body(await api(app, patientToken).get("/v1/consents/mine"));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ id: c.id, status: "pending", title: "Scaling" });
    expect(body(await api(app, otherToken).get("/v1/consents/mine"))).toHaveLength(0);
    expect((await api(app, otherToken).post(`/v1/consents/mine/${c.id}/sign`, { signed_name: "Other", strokes })).statusCode).toBe(404);
    expect((await api(app, patientToken).post(`/v1/consents/mine/${c.id}/sign`, { signed_name: "Asha Patel" })).statusCode).toBe(400);
    const signed = body(await api(app, patientToken).post(`/v1/consents/mine/${c.id}/sign`, { signed_name: "Asha Patel", strokes }));
    expect(signed.status).toBe("signed");
    expect(signed.signature).toMatch(/^data:image\/svg\+xml;base64,/);
    const svg = Buffer.from(signed.signature.split(",")[1], "base64").toString();
    expect(svg).toContain("<path d=\"M10 60 L80 20 L150 90\"");
    expect(svg).not.toContain("<script");
    // Staff can't use the patient routes, patients can't use staff ones.
    expect((await api(app, patientToken).get(`/v1/consents/${c.id}`)).statusCode).toBe(403);
  });

  it("the public link also takes strokes", async () => {
    const c = body(await api(app, A.staff.token).post("/v1/consents", { patient_id: A.patient.id, clinic_id: A.clinic.id, title: "X", body: "I agree to the procedure described to me." }));
    const token = c.url.split("/consent/")[1];
    const res = body(await app.inject({ method: "POST", url: `/v1/public/consents/${token}/sign`, payload: { signed_name: "Asha", strokes } }));
    expect(res.status).toBe("signed");
  });

  it("lists and answers the patient's own plan approvals", async () => {
    const doctor = api(app, A.doctor.token);
    body(await doctor.post("/v1/treatments", { patient_id: A.patient.id, clinic_id: A.clinic.id, service_id: A.service.id }));
    const [t] = await query(`SELECT id FROM treatments WHERE patient_id = :pid`, { pid: A.patient.id });
    body(await doctor.post("/v1/treatment-plans", { treatment_id: t.id, patient_id: A.patient.id, total_cost: 4500, notes: [], affected_tooths: [{ tooth: "16", color: "#E5484D" }] }));
    const [plan] = await query(`SELECT id FROM treatment_plans WHERE treatment_id = :id`, { id: t.id });
    body(await doctor.post("/v1/plan-approvals", { patient_id: A.patient.id, clinic_id: A.clinic.id, plan_ids: [plan.id] }));
    const [a] = body(await api(app, patientToken).get("/v1/plan-approvals/mine"));
    expect(a).toMatchObject({ status: "pending", total: 4500 });
    expect(a.items[0]).toMatchObject({ teeth: ["16"] });
    expect((await api(app, otherToken).post(`/v1/plan-approvals/mine/${a.id}/respond`, { decision: "approve", signed_name: "Other" })).statusCode).toBe(404);
    const done = body(await api(app, patientToken).post(`/v1/plan-approvals/mine/${a.id}/respond`, { decision: "approve", signed_name: "Asha Patel" }));
    expect(done.status).toBe("approved");
    const [row] = await query(`SELECT approved_at FROM treatment_plans WHERE id = :id`, { id: plan.id });
    expect(row.approved_at).toBeTruthy();
    expect((await api(app, patientToken).post(`/v1/plan-approvals/mine/${a.id}/respond`, { decision: "decline" })).statusCode).toBe(409);
  });
});
