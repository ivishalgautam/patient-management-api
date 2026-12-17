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

describe("medicines and prescription templates", () => {
  it("adds the common list once, and keeps practices apart", async () => {
    const doctor = api(app, A.doctor.token);
    const first = body(await doctor.post("/v1/medicines/common"));
    expect(first.added).toBeGreaterThan(10);
    expect(body(await doctor.post("/v1/medicines/common")).added).toBe(0);
    const list = body(await doctor.get("/v1/medicines?q=amox"));
    expect(list.map((m) => m.name)).toContain("Amoxicillin 500");
    expect(body(await api(app, B.doctor.token).get("/v1/medicines"))).toHaveLength(0);
  });

  it("creates, edits and deletes a medicine; names are unique", async () => {
    const doctor = api(app, A.doctor.token);
    const med = body(await doctor.post("/v1/medicines", { name: "Zerodol SP", form: "Tablet", frequency: "1-0-1", duration: 3 }));
    expect((await doctor.post("/v1/medicines", { name: "zerodol sp" })).statusCode).toBe(409);
    expect(body(await doctor.put(`/v1/medicines/${med.id}`, { name: "Zerodol SP", duration: 5 })).duration).toBe(5);
    expect((await api(app, B.doctor.token).delete(`/v1/medicines/${med.id}`)).statusCode).toBe(404);
    expect((await doctor.delete(`/v1/medicines/${med.id}`)).statusCode).toBe(200);
  });

  it("saves templates", async () => {
    const doctor = api(app, A.doctor.token);
    const items = [
      { medicine_name: "Amoxicillin 500", dosage: "500mg", tablet_amount: 1, frequency: "1-1-1", duration: 5, notes: "After food" },
      { medicine_name: "Ibuprofen 400", dosage: "400mg", tablet_amount: 1, frequency: "sos", duration: 3 },
    ];
    const tpl = body(await doctor.post("/v1/medicines/templates", { name: "After extraction", items }));
    expect(tpl.items).toHaveLength(2);
    expect((await doctor.post("/v1/medicines/templates", { name: "After extraction", items })).statusCode).toBe(409);
    expect((await doctor.post("/v1/medicines/templates", { name: "Empty", items: [] })).statusCode).toBe(400);
    expect(body(await doctor.get("/v1/medicines/templates")).map((t) => t.name)).toEqual(["After extraction"]);
    expect(body(await api(app, B.doctor.token).get("/v1/medicines/templates"))).toHaveLength(0);
    expect((await doctor.delete(`/v1/medicines/templates/${tpl.id}`)).statusCode).toBe(200);
  });

  it("accepts the new dose patterns on prescriptions", async () => {
    const doctor = api(app, A.doctor.token);
    body(await doctor.post("/v1/treatments", { patient_id: A.patient.id, clinic_id: A.clinic.id, service_id: A.service.id }));
    const [t] = await query(`SELECT id FROM treatments WHERE patient_id = :pid`, { pid: A.patient.id });
    const res = await doctor.post("/v1/treatment-prescriptions", {
      treatment_id: t.id,
      data: [{ medicine_name: "Amoxicillin 500", dosage: "500mg", tablet_amount: 1, frequency: "1-0-1", duration: 5 }],
    });
    expect(res.statusCode, res.body).toBe(200);
  });
});
