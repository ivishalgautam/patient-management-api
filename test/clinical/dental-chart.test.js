import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { buildTestApp } from "../setup/app.js";
import { resetDb } from "../setup/db.js";
import { setupPractice, api } from "../setup/factories.js";

let app;
let A;
let B;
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
  B = await setupPractice(app);
  doctor = api(app, A.doctor.token);
  staff = api(app, A.staff.token);
  other = api(app, B.doctor.token);
});
afterAll(async () => app?.close());

describe("dental chart", () => {
  let caries;

  it("serves the findings catalog", async () => {
    const data = ok(await staff.get("/v1/dental-chart/catalog"));
    expect(data.surfaces).toEqual(["M", "D", "B", "L", "O"]);
    expect(data.categories.map((c) => c.key)).toContain("endodontic");
  });

  it("charts one finding on several teeth at once", async () => {
    const rows = ok(
      await doctor.post("/v1/dental-chart", {
        patient_id: A.patient.id,
        teeth: [36, 46, 36],
        category: "caries",
        finding: "caries",
        surfaces: ["O", "M", "O"],
        note: "Deep",
      }),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ tooth: 36, surfaces: ["O", "M"], note: "Deep", resolved_on: null });
    expect(rows[0].created_by_name).toBeTruthy();
    caries = rows[0];

    const missing = ok(await doctor.post("/v1/dental-chart", { patient_id: A.patient.id, teeth: [18], category: "condition", finding: "missing", surfaces: ["M"] }));
    expect(missing[0].surfaces).toEqual([]); // whole-tooth findings ignore surfaces
    ok(await doctor.post("/v1/dental-chart", { patient_id: A.patient.id, teeth: [55], category: "endodontic", finding: "root_canal" }));
  });

  it("rejects bad teeth, unknown findings and caries without surfaces", async () => {
    const base = { patient_id: A.patient.id, category: "caries", finding: "caries", surfaces: ["O"] };
    expect((await doctor.post("/v1/dental-chart", { ...base, teeth: [19] })).statusCode).toBe(400);
    expect((await doctor.post("/v1/dental-chart", { ...base, teeth: [56] })).statusCode).toBe(400);
    expect((await doctor.post("/v1/dental-chart", { ...base, teeth: [11], finding: "nope" })).json().code).toBe("UNKNOWN_FINDING");
    expect((await doctor.post("/v1/dental-chart", { ...base, teeth: [11], surfaces: [] })).json().code).toBe("SURFACES_REQUIRED");
  });

  it("lists the chart, resolves a finding and hides it on request", async () => {
    expect(ok(await staff.get(`/v1/dental-chart?patient_id=${A.patient.id}`))).toHaveLength(4);
    const resolved = ok(await doctor.put(`/v1/dental-chart/${caries.id}`, { resolved_on: "2026-12-17", surfaces: ["O"] }));
    expect(resolved).toMatchObject({ resolved_on: "2026-12-17", surfaces: ["O"], note: "Deep" });
    expect(ok(await staff.get(`/v1/dental-chart?patient_id=${A.patient.id}&include_resolved=false`))).toHaveLength(3);
    const reopened = ok(await doctor.put(`/v1/dental-chart/${caries.id}`, { resolved_on: null }));
    expect(reopened.resolved_on).toBeNull();
  });

  it("keeps other practices out", async () => {
    expect((await other.get(`/v1/dental-chart?patient_id=${A.patient.id}`)).statusCode).toBeGreaterThanOrEqual(403);
    expect((await other.put(`/v1/dental-chart/${caries.id}`, { note: "x" })).statusCode).toBeGreaterThanOrEqual(403);
    expect((await other.delete(`/v1/dental-chart/${caries.id}`)).statusCode).toBeGreaterThanOrEqual(403);
    expect((await other.post("/v1/dental-chart", { patient_id: A.patient.id, teeth: [11], category: "condition", finding: "missing" })).statusCode).toBeGreaterThanOrEqual(403);
  });

  it("turns findings into a treatment plan once", async () => {
    const rows = ok(await doctor.post("/v1/dental-chart", { patient_id: A.patient.id, teeth: [26, 27], category: "caries", finding: "caries", surfaces: ["O"] }));
    const ids = rows.map((r) => r.id);
    const body = { finding_ids: ids, clinic_id: A.clinic.id, service_id: A.service.id, total_cost: 3000, note: "Two fillings" };
    const plan = ok(await doctor.post("/v1/dental-chart/plan", body));
    expect(plan).toMatchObject({ findings: 2 });
    expect(plan.treatment_plan_id).toBeTruthy();

    const listed = ok(await staff.get(`/v1/dental-chart?patient_id=${A.patient.id}`)).filter((f) => ids.includes(f.id));
    expect(listed.every((f) => f.treatment_plan_id === plan.treatment_plan_id && f.treatment_id === plan.treatment_id)).toBe(true);

    const saved = ok(await doctor.get(`/v1/treatment-plans/${plan.treatment_plan_id}`));
    expect(saved.total_cost).toBe(3000);
    expect(saved.affected_tooths.map((t) => t.tooth)).toEqual(["26", "27"]);
    expect(saved.notes.map((n) => n.note)).toEqual(["26: Caries (O)", "27: Caries (O)", "Two fillings"]);

    const again = await doctor.post("/v1/dental-chart/plan", body);
    expect(again.json().code).toBe("ALREADY_PLANNED");
    // A second plan for the same service joins the same active treatment.
    const more = ok(await doctor.post("/v1/dental-chart", { patient_id: A.patient.id, teeth: [16], category: "caries", finding: "caries", surfaces: ["M"] }));
    const second = ok(await doctor.post("/v1/dental-chart/plan", { ...body, finding_ids: [more[0].id] }));
    expect(second.treatment_id).toBe(plan.treatment_id);
    expect((await other.post("/v1/dental-chart/plan", { ...body, clinic_id: B.clinic.id, finding_ids: [more[0].id] })).statusCode).toBe(404);
  });

  it("deletes a finding entered by mistake", async () => {
    ok(await doctor.delete(`/v1/dental-chart/${caries.id}`));
    expect((await doctor.delete(`/v1/dental-chart/${caries.id}`)).statusCode).toBe(404);
  });
});
