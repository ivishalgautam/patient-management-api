import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { buildTestApp } from "../setup/app.js";
import { resetDb, query } from "../setup/db.js";
import { setupPractice, api } from "../setup/factories.js";

let app;
let A;
let B;
const body = (res) => {
  expect(res.statusCode, res.body).toBeLessThan(400);
  return res.json().data;
};

beforeAll(async () => {
  await resetDb();
  app = await buildTestApp();
  A = await setupPractice(app);
  B = await setupPractice(app);
});
afterAll(async () => app?.close());

describe("print settings and patient summary", () => {
  it("starts from clinic defaults, then saves", async () => {
    const doctor = api(app, A.doctor.token);
    const first = body(await doctor.get(`/v1/print/settings?clinic_id=${A.clinic.id}`));
    expect(first).toMatchObject({ saved: false, paper: "A4", preprinted: false });
    expect(first.doctor_name).toMatch(/^Dr\. /);
    const saved = body(
      await doctor.put("/v1/print/settings", { clinic_id: A.clinic.id, doctor_name: "Dr. Dipti", registration_no: "DCI-1234", gstin: "07aabcu9603r1zx", preprinted: true, top_margin_mm: 40 }),
    );
    expect(saved).toMatchObject({ saved: true, registration_no: "DCI-1234", gstin: "07AABCU9603R1ZX", top_margin_mm: 40 });
    expect((await doctor.put("/v1/print/settings", { clinic_id: A.clinic.id, gstin: "123" })).statusCode).toBe(400);
    expect((await api(app, A.staff.token).put("/v1/print/settings", { clinic_id: A.clinic.id, doctor_name: "x" })).statusCode).toBe(403);
    expect((await api(app, B.doctor.token).get(`/v1/print/settings?clinic_id=${A.clinic.id}`)).statusCode).toBeGreaterThanOrEqual(403);
  });

  it("builds the patient summary", async () => {
    const doctor = api(app, A.doctor.token);
    body(await doctor.post("/v1/treatments", { patient_id: A.patient.id, clinic_id: A.clinic.id, service_id: A.service.id }));
    const [t] = await query(`SELECT id FROM treatments WHERE patient_id = :pid`, { pid: A.patient.id });
    body(await doctor.post("/v1/treatment-plans", { treatment_id: t.id, patient_id: A.patient.id, total_cost: 3000, notes: [], affected_tooths: [{ tooth: "36", color: "#E5484D" }] }));
    const s = body(await doctor.get(`/v1/print/patient-summary?patient_id=${A.patient.id}&clinic_id=${A.clinic.id}`));
    expect(s.treatments[0]).toMatchObject({ billed: 3000, paid: 0, teeth: "36" });
    expect(s.totals).toEqual({ billed: 3000, paid: 0, due: 3000 });
    expect((await api(app, B.doctor.token).get(`/v1/print/patient-summary?patient_id=${A.patient.id}&clinic_id=${B.clinic.id}`)).statusCode).toBeGreaterThanOrEqual(403);
  });
});
