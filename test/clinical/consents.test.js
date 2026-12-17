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
const SIG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

beforeAll(async () => {
  await resetDb();
  app = await buildTestApp();
  A = await setupPractice(app);
  B = await setupPractice(app);
});
afterAll(async () => app?.close());

describe("consent forms", () => {
  it("seeds default templates once and lets doctors edit them", async () => {
    const doctor = api(app, A.doctor.token);
    const list = body(await doctor.get("/v1/consents/templates"));
    expect(list.length).toBe(5);
    expect(body(await doctor.get("/v1/consents/templates")).length).toBe(5);
    const t = body(await doctor.post("/v1/consents/templates", { name: "Teeth whitening", body: "I, {{patient_name}}, agree to whitening at {{clinic_name}}." }));
    expect((await doctor.post("/v1/consents/templates", { name: "teeth whitening", body: "Duplicate name body text here." })).statusCode).toBe(409);
    expect(body(await api(app, B.doctor.token).get("/v1/consents/templates")).some((x) => x.id === t.id)).toBe(false);
  });

  it("fills the template, signs by link once, and keeps the record", async () => {
    const doctor = api(app, A.doctor.token);
    const [tpl] = body(await doctor.get("/v1/consents/templates")).filter((t) => t.name === "Teeth whitening");
    const c = body(await api(app, A.staff.token).post("/v1/consents", { patient_id: A.patient.id, clinic_id: A.clinic.id, template_id: tpl.id }));
    expect(c.status).toBe("pending");
    expect(c.body).not.toContain("{{");
    const token = c.url.split("/consent/")[1];
    const pub = body(await app.inject({ method: "GET", url: `/v1/public/consents/${token}` }));
    expect(pub).toMatchObject({ status: "pending", title: "Teeth whitening" });
    expect((await app.inject({ method: "POST", url: `/v1/public/consents/${token}/sign`, payload: { signed_name: "Asha", signature: "nope" } })).statusCode).toBe(400);
    const signed = body(await app.inject({ method: "POST", url: `/v1/public/consents/${token}/sign`, payload: { signed_name: "Asha Patel", signer_relation: "Self", signature: SIG } }));
    expect(signed).toMatchObject({ status: "signed", signed_name: "Asha Patel" });
    expect((await app.inject({ method: "POST", url: `/v1/public/consents/${token}/sign`, payload: { signed_name: "Again", signature: SIG } })).statusCode).toBe(409);
    expect((await doctor.delete(`/v1/consents/${c.id}`)).statusCode).toBe(409);
    const listed = body(await doctor.get(`/v1/consents?patient_id=${A.patient.id}`));
    expect(listed[0]).toMatchObject({ status: "signed", has_signature: true });
    expect(body(await doctor.get(`/v1/consents/${c.id}`)).signature).toBe(SIG);
    expect((await api(app, B.doctor.token).get(`/v1/consents/${c.id}`)).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/v1/public/consents/${"x".repeat(32)}` })).statusCode).toBe(404);
  });

  it("cancels a pending consent and kills its link", async () => {
    const doctor = api(app, A.doctor.token);
    const c = body(await doctor.post("/v1/consents", { patient_id: A.patient.id, clinic_id: A.clinic.id, title: "Custom", body: "I agree to the custom procedure described to me." }));
    body(await doctor.delete(`/v1/consents/${c.id}`));
    expect((await app.inject({ method: "GET", url: `/v1/public/consents/${c.url.split("/consent/")[1]}` })).statusCode).toBe(404);
    const [row] = await query(`SELECT status FROM patient_consents WHERE id = :id`, { id: c.id });
    expect(row.status).toBe("cancelled");
  });
});
