import { beforeAll, afterAll, describe, it, expect } from "vitest";
import xlsx from "xlsx";
import { buildTestApp } from "../setup/app.js";
import { resetDb, query } from "../setup/db.js";
import { setupPractice, api } from "../setup/factories.js";
import { clinicToday } from "../../app/lib/booking-rules.js";

let app;
let A;
let B;
let range;
const body = (res) => {
  expect(res.statusCode, res.body).toBeLessThan(400);
  return res.json().data;
};

beforeAll(async () => {
  await resetDb();
  app = await buildTestApp();
  A = await setupPractice(app);
  B = await setupPractice(app);
  const today = await clinicToday();
  range = `clinic_id=${A.clinic.id}&from=${today.slice(0, 8)}01&to=${today}`;
  const doctor = api(app, A.doctor.token);
  body(await doctor.post("/v1/treatments", { patient_id: A.patient.id, clinic_id: A.clinic.id, service_id: A.service.id }));
  const [t] = await query(`SELECT id FROM treatments WHERE patient_id = :pid`, { pid: A.patient.id });
  body(await doctor.post("/v1/treatment-plans", { treatment_id: t.id, patient_id: A.patient.id, total_cost: 5000, discount: 500, notes: [], affected_tooths: [] }));
  body(await doctor.post("/v1/treatment-payments", { treatment_id: t.id, patient_id: A.patient.id, clinic_id: A.clinic.id, payment_type: "installment", payment_method: "upi", amount_paid: 2000 }));
});
afterAll(async () => app?.close());

describe("clinic reports", () => {
  it("summarises the period", async () => {
    const o = body(await api(app, A.doctor.token).get(`/v1/clinic-reports/overview?${range}`));
    expect(o).toMatchObject({ collected: 2000, billed: 5000, discounts: 500, outstanding: 3000, outstanding_patients: 1, treatments: 1 });
    expect(o.plans).toMatchObject({ planned: 1, started: 1 });
    expect(o.monthly).toHaveLength(12);
    expect(o.monthly.at(-1)).toMatchObject({ collected: 2000, billed: 5000 });
  });

  it("lists rows with totals and exports Excel", async () => {
    const doctor = api(app, A.doctor.token);
    const collection = body(await doctor.get(`/v1/clinic-reports/collection?${range}`));
    expect(collection.rows).toHaveLength(1);
    expect(collection.rows[0]).toMatchObject({ amount: 2000, method: "upi" });
    expect(collection.totals.amount).toBe(2000);
    const dues = body(await doctor.get(`/v1/clinic-reports/outstanding?${range}`));
    expect(dues.rows[0]).toMatchObject({ billed: 5000, paid: 2000, due: 3000 });
    for (const key of ["doctors", "new-patients", "sources", "plan-conversion", "appointments"]) {
      expect((await doctor.get(`/v1/clinic-reports/${key}?${range}`)).statusCode, key).toBe(200);
    }
    const file = await doctor.get(`/v1/clinic-reports/collection?${range}&format=xlsx`);
    expect(file.headers["content-type"]).toContain("spreadsheetml");
    const sheet = xlsx.read(file.rawPayload, { type: "buffer" });
    const rows = xlsx.utils.sheet_to_json(sheet.Sheets[sheet.SheetNames[0]], { header: 1 });
    expect(rows[3]).toContain("Amount");
    expect(rows.at(-1)).toContain(2000);
  });

  it("is for doctors and keeps practices apart", async () => {
    expect((await api(app, B.doctor.token).get(`/v1/clinic-reports/overview?${range}`)).statusCode).toBeGreaterThanOrEqual(403);
    expect((await api(app, A.doctor.token).get(`/v1/clinic-reports/nope?${range}`)).statusCode).toBe(404);
  });
});
