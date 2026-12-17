import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { buildTestApp } from "../setup/app.js";
import { resetDb } from "../setup/db.js";
import { setupPractice, api, createPatient } from "../setup/factories.js";

let app;
let A;
let B;
let spouse;
const body = (res) => {
  expect(res.statusCode, res.body).toBeLessThan(400);
  return res.json().data;
};

beforeAll(async () => {
  await resetDb();
  app = await buildTestApp();
  A = await setupPractice(app);
  B = await setupPractice(app);
  spouse = await createPatient(app, A.doctor.token, { fullname: "Ravi Patel", mobile_number: "9811100001" });
});
afterAll(async () => app?.close());

describe("patient profile", () => {
  it("saves the extra fields and medical alerts", async () => {
    const staff = api(app, A.staff.token);
    const p = body(
      await staff.put(`/v1/patient-profile/${A.patient.id}`, {
        case_number: "CASE891",
        aadhaar: "1234 5678 9012",
        occupation: "Teacher",
        city: "Faridabad",
        pincode: "121001",
        referral_source: "Google",
        medical_alerts: ["Diabetes", "Penicillin allergy"],
      }),
    );
    expect(p).toMatchObject({ case_number: "CASE891", aadhaar: "123456789012", city: "Faridabad", referral_source: "Google" });
    expect(p.medical_alerts).toEqual(["Diabetes", "Penicillin allergy"]);
    expect((await staff.put(`/v1/patient-profile/${A.patient.id}`, { aadhaar: "123" })).statusCode).toBe(400);
    expect(body(await staff.put(`/v1/patient-profile/${A.patient.id}`, { medical_alerts: [] })).medical_alerts).toEqual([]);
    expect((await staff.put(`/v1/patient-profile/${spouse.id}`, { case_number: "case891" })).statusCode).toBe(409);
  });

  it("links family both ways", async () => {
    const staff = api(app, A.staff.token);
    const p = body(await staff.post(`/v1/patient-profile/${A.patient.id}/relations`, { related_patient_id: spouse.id, relation: "parent" }));
    expect(p.family).toMatchObject([{ patient_id: spouse.id, relation: "parent", fullname: "Ravi Patel" }]);
    const other = body(await staff.get(`/v1/patient-profile/${spouse.id}`));
    expect(other.family).toMatchObject([{ patient_id: A.patient.id, relation: "child" }]);
    expect((await staff.post(`/v1/patient-profile/${spouse.id}/relations`, { related_patient_id: A.patient.id, relation: "spouse" })).statusCode).toBe(409);
    expect(body(await staff.get("/v1/patient-profile/search?q=Ravi")).map((x) => x.id)).toContain(spouse.id);
    expect(body(await staff.delete(`/v1/patient-profile/${spouse.id}/relations/${p.family[0].id}`)).family).toEqual([]);
  });

  it("keeps other practices out", async () => {
    const other = api(app, B.doctor.token);
    expect((await other.get(`/v1/patient-profile/${A.patient.id}`)).statusCode).toBeGreaterThanOrEqual(403);
    expect((await other.post(`/v1/patient-profile/${B.patient.id}/relations`, { related_patient_id: A.patient.id, relation: "spouse" })).statusCode).toBeGreaterThanOrEqual(403);
    expect(body(await other.get("/v1/patient-profile/search?q=Ravi"))).toHaveLength(0);
  });
});
