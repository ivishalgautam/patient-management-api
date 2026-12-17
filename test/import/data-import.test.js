import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { buildTestApp } from "../setup/app.js";
import { resetDb, query } from "../setup/db.js";
import { setupPractice, api, multipart } from "../setup/factories.js";
import xlsx from "xlsx";
import { readWorkbook, parseDate, parseGender, parseMobile, parseMoney } from "../../app/api/data-import/service.js";

let app;
let A;
let B;
let doctor;

const ok = (res) => {
  expect(res.statusCode, res.body).toBeLessThan(400);
  return res.json().data;
};
const preview = (token, csv, filename = "patients.csv") => {
  const { payload, headers } = multipart({}, [{ field: "file", filename, contentType: "text/csv", content: csv }]);
  return app.inject({ method: "POST", url: "/v1/data-import/preview", payload, headers: { ...headers, authorization: `Bearer ${token}` } });
};

beforeAll(async () => {
  await resetDb();
  app = await buildTestApp();
  A = await setupPractice(app);
  B = await setupPractice(app);
  doctor = api(app, A.doctor.token);
});
afterAll(async () => app?.close());

describe("value parsing", () => {
  it("reads Indian-style dates, money, gender and mobiles", () => {
    expect(parseDate("16-Dec-2026")).toBe("2026-12-16");
    expect(parseDate("05/01/2026")).toBe("2026-01-05");
    expect(parseDate("2026-02-30")).toBeNull();
    expect(parseMoney("₹1,500.00")).toBe(1500);
    expect(parseGender("Mr.")).toBe("male");
    expect(parseGender("F")).toBe("female");
    expect(parseMobile("+91 98765 43210")).toBe("9876543210");
  });

  it("turns real Excel date cells into yyyy-mm-dd", () => {
    const sheet = xlsx.utils.aoa_to_sheet([["Case No", "Reg Date", "Mobile"], ["C1", new Date(2025, 2, 1), 9876500001]], { cellDates: true });
    const book = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(book, sheet, "Patients");
    const { rows } = readWorkbook(xlsx.write(book, { type: "buffer", bookType: "xlsx" }));
    expect(rows[0]).toEqual({ "Case No": "C1", "Reg Date": "2025-03-01", Mobile: "9876500001" });
  });
});

describe("data import", () => {
  const patientsCsv = [
    "Case No,Patient Name,Mobile No,Gender,Age,Email,Reg Date,Medical Alert,City",
    "CASE1,Ravi Kumar,9876500001,M,40,ravi@example.com,01-Mar-2025,Diabetes; Hypertension,Faridabad",
    "CASE2,Sita Devi,9876500002,F,,,02/03/2025,,",
    ",No Case,9876500003,F,,,,,",
    "CASE3,No Phone,,M,,,,,",
  ].join("\n");
  let parsed;

  it("previews a file and guesses the columns", async () => {
    parsed = ok(await preview(A.doctor.token, patientsCsv));
    expect(parsed.kind).toBe("patients");
    expect(parsed.rows).toHaveLength(4);
    expect(parsed.suggestions.patients).toMatchObject({ case_number: "Case No", fullname: "Patient Name", mobile: "Mobile No", medical_alerts: "Medical Alert" });
    expect((await preview(A.doctor.token, "x", "notes.txt")).statusCode).toBe(400);
  });

  it("dry-runs without writing, then imports patients", async () => {
    const body = { kind: "patients", clinic_id: A.clinic.id, mapping: parsed.suggestions.patients, rows: parsed.rows };
    const dry = ok(await doctor.post("/v1/data-import/run", body));
    expect(dry).toMatchObject({ dry_run: true, created: 2, skipped: 2 });
    expect(dry.errors.map((e) => e.row)).toEqual([4, 5]);
    expect(await query(`SELECT 1 FROM patients WHERE case_number = 'CASE1'`)).toHaveLength(0);

    const real = ok(await doctor.post("/v1/data-import/run", { ...body, dry_run: false }));
    expect(real).toMatchObject({ created: 2, skipped: 2 });
    const [ravi] = await query(
      `SELECT p.case_number, p.city, p.medical_alerts, to_char(p.registered_on, 'YYYY-MM-DD') AS reg, u.fullname, u.email, u.gender
         FROM patients p JOIN users u ON u.id = p.user_id WHERE p.case_number = 'CASE1'`,
    );
    expect(ravi).toMatchObject({ fullname: "Ravi Kumar", email: "ravi@example.com", gender: "male", city: "Faridabad", reg: "2025-03-01" });
    expect(ravi.medical_alerts).toEqual(["Diabetes", "Hypertension"]);

    // Importing again updates instead of duplicating.
    const again = ok(await doctor.post("/v1/data-import/run", { ...body, dry_run: false }));
    expect(again).toMatchObject({ created: 0, updated: 2 });
  });

  it("imports treatments, using the fallback for unknown names", async () => {
    const csv = ["Case No,Treatment,Date,Amount,Status,Tooth", `CASE1,${A.service.name},16-Dec-2026,"1,500",Completed,36`, "CASE1,Mystery Work,17-Dec-2026,800,Planned,", "CASE9,Scaling,,500,,"].join("\n");
    const p = ok(await preview(A.doctor.token, csv, "treatments.csv"));
    expect(p.kind).toBe("treatments");
    const body = { kind: "treatments", clinic_id: A.clinic.id, mapping: p.suggestions.treatments, rows: p.rows, dry_run: false };
    const without = ok(await doctor.post("/v1/data-import/run", { ...body, dry_run: true }));
    expect(without.errors.map((e) => e.row)).toEqual([3, 4]);
    const res = ok(await doctor.post("/v1/data-import/run", { ...body, fallback_service_id: A.service.id }));
    expect(res).toMatchObject({ created: 2, skipped: 1 });
    const plans = await query(
      `SELECT tp.total_cost, tp.affected_tooths, tp.notes, t.status FROM treatment_plans tp JOIN treatments t ON t.id = tp.treatment_id
         JOIN patients p ON p.id = t.patient_id WHERE p.case_number = 'CASE1' ORDER BY tp.total_cost DESC`,
    );
    expect(plans.map((x) => [x.total_cost, x.status])).toEqual([[1500, "close"], [800, "active"]]);
    expect(plans[0].affected_tooths).toEqual([{ tooth: "36", color: "#E5484D" }]);
    expect(plans[1].notes).toEqual([{ note: 'Imported as "Mystery Work"' }]);
  });

  it("allocates payments to unpaid treatments and keeps the rest as credit", async () => {
    const csv = ["Case No,Date,Amount,Payment Mode,Receipt No", "CASE1,18-Dec-2026,2500,Google Pay,R-1"].join("\n");
    const p = ok(await preview(A.doctor.token, csv, "payments.csv"));
    expect(p.kind).toBe("payments");
    ok(await doctor.post("/v1/data-import/run", { kind: "payments", clinic_id: A.clinic.id, mapping: p.suggestions.payments, rows: p.rows, dry_run: false }));
    const paid = await query(
      `SELECT tp.amount_paid, tp.payment_method, tp.remarks FROM treatment_payments tp JOIN treatments t ON t.id = tp.treatment_id
         JOIN patients p ON p.id = t.patient_id WHERE p.case_number = 'CASE1' ORDER BY tp.amount_paid DESC`,
    );
    expect(paid.map((x) => x.amount_paid)).toEqual([1500, 800]);
    expect(paid[0]).toMatchObject({ payment_method: "upi", remarks: "R-1" });
    const [credit] = await query(
      `SELECT l.amount FROM ledgers l JOIN patients p ON p.id = l.patient_id WHERE p.case_number = 'CASE1' AND l.entry_type = 'credit'`,
    );
    expect(credit.amount).toBe(200);
  });

  it("keeps other practices out", async () => {
    const other = api(app, B.doctor.token);
    const res = await other.post("/v1/data-import/run", { kind: "patients", clinic_id: A.clinic.id, mapping: { case_number: "Case No" }, rows: [{ "Case No": "X" }] });
    expect(res.statusCode).toBeGreaterThanOrEqual(403);
    expect((await api(app, A.staff.token).get("/v1/data-import/kinds")).statusCode).toBe(403);
  });
});
