import { beforeAll, afterAll, describe, it, expect } from "vitest";
import { buildTestApp } from "../setup/app.js";
import { resetDb, query } from "../setup/db.js";
import { setupPractice, api } from "../setup/factories.js";
import { ipAllowed, parseIpRule } from "../../app/lib/ip-match.js";

let app;
let A;
let B;
const body = (res) => {
  expect(res.statusCode, res.body).toBeLessThan(400);
  return res.json().data;
};
const staffLogin = (ip) =>
  app.inject({ method: "POST", url: "/v1/auth/login", remoteAddress: ip, payload: { username: A.staff.user.username, password: "Staff@123", role: "staff" } });

beforeAll(async () => {
  await resetDb();
  app = await buildTestApp();
  A = await setupPractice(app);
  B = await setupPractice(app);
});
afterAll(async () => app?.close());

describe("ip rules", () => {
  it("parses and matches addresses and ranges", () => {
    expect(parseIpRule("203.0.113.0/24")).toBe("203.0.113.0/24");
    expect(parseIpRule("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(parseIpRule("10.0.0.300")).toBeNull();
    expect(parseIpRule("10.0.0.0/33")).toBeNull();
    expect(ipAllowed("203.0.113.77", ["203.0.113.0/24"])).toBe(true);
    expect(ipAllowed("203.0.114.1", ["203.0.113.0/24"])).toBe(false);
    expect(ipAllowed("::ffff:10.0.0.1", ["10.0.0.1"])).toBe(true);
  });
});

describe("attendance", () => {
  it("checks in and out once a day and builds the month", async () => {
    const staff = api(app, A.staff.token);
    expect(body(await staff.get(`/v1/attendance/today?clinic_id=${A.clinic.id}`)).record).toBeNull();
    expect((await staff.post("/v1/attendance/check-out", { clinic_id: A.clinic.id })).statusCode).toBe(409);
    const inn = body(await staff.post("/v1/attendance/check-in", { clinic_id: A.clinic.id }));
    expect(inn.record.check_in).toBeTruthy();
    expect((await staff.post("/v1/attendance/check-in", { clinic_id: A.clinic.id })).statusCode).toBe(409);
    const out = body(await staff.post("/v1/attendance/check-out", { clinic_id: A.clinic.id }));
    expect(out.record.check_out).toBeTruthy();
    expect((await api(app, B.staff.token).post("/v1/attendance/check-in", { clinic_id: A.clinic.id })).statusCode).toBeGreaterThanOrEqual(403);

    const doctor = api(app, A.doctor.token);
    const ym = inn.date.slice(0, 7);
    const day = `${ym}-01` === inn.date ? `${ym}-02` : `${ym}-01`;
    body(await doctor.put("/v1/attendance/day", { clinic_id: A.clinic.id, user_id: A.staff.user.id, work_date: day, check_in: "09:30", check_out: "18:00", note: "Forgot to check in" }));
    expect((await doctor.put("/v1/attendance/day", { clinic_id: A.clinic.id, user_id: A.staff.user.id, work_date: day, check_in: "18:00", check_out: "09:00" })).statusCode).toBe(400);
    expect((await staff.put("/v1/attendance/day", { clinic_id: A.clinic.id, user_id: A.staff.user.id, work_date: day, check_in: "09:00" })).statusCode).toBe(403);
    const m = body(await doctor.get(`/v1/attendance/month?clinic_id=${A.clinic.id}&month=${ym}`));
    const me = m.people.find((p) => p.user_id === A.staff.user.id);
    expect(me.present).toBe(2);
    expect(me.days[day]).toMatchObject({ in_time: "09:30", out_time: "18:00", hours: 8.5 });
    const xlsxRes = await doctor.get(`/v1/attendance/month?clinic_id=${A.clinic.id}&month=${ym}&format=xlsx`);
    expect(xlsxRes.statusCode).toBe(200);
    expect(xlsxRes.headers["content-type"]).toContain("spreadsheetml");
  });
});

describe("security", () => {
  it("logs changes and sign-ins for the practice only", async () => {
    const doctor = api(app, A.doctor.token);
    body(await doctor.post("/v1/follow-ups", { patient_id: A.patient.id, clinic_id: A.clinic.id, due_date: "2030-01-01", reason: "Recall" }));
    await app.inject({ method: "POST", url: "/v1/auth/login", payload: { username: A.staff.user.username, password: "wrong", role: "staff" } });
    const log = body(await doctor.get("/v1/security/activity?limit=200"));
    expect(log.rows.some((r) => r.route === "POST /v1/follow-ups" && r.action === "create" && r.user_id === A.doctor.user.id)).toBe(true);
    expect(log.rows.some((r) => r.action === "login_failed" && r.user_id === A.staff.user.id)).toBe(true);
    expect(body(await doctor.get("/v1/security/activity?action=sign-in")).rows.every((r) => r.action.startsWith("login"))).toBe(true);
    expect(body(await api(app, B.doctor.token).get("/v1/security/activity?limit=200")).rows.some((r) => r.user_id === A.doctor.user.id)).toBe(false);
    expect((await api(app, A.staff.token).get("/v1/security/activity")).statusCode).toBe(403);
  });

  it("holds staff to office IPs but never the doctor", async () => {
    const doctor = api(app, A.doctor.token);
    expect((await doctor.put("/v1/security", { allowed_ips: ["nope"] })).statusCode).toBe(400);
    const saved = body(await doctor.put("/v1/security", { allowed_ips: ["203.0.113.0/24", "203.0.113.5"] }));
    expect(saved.allowed_ips).toEqual(["203.0.113.0/24", "203.0.113.5"]);
    expect((await staffLogin("198.51.100.9")).statusCode).toBe(403);
    expect((await staffLogin("203.0.113.40")).statusCode).toBe(200);
    const [blocked] = await query(`SELECT count(*)::int AS n FROM activity_log WHERE user_id = :id AND action = 'login_blocked'`, { id: A.staff.user.id });
    expect(blocked.n).toBe(1);
    // The doctor signs in from anywhere.
    const docLogin = await app.inject({ method: "POST", url: "/v1/auth/login", remoteAddress: "198.51.100.9", payload: { username: A.doctor.username, password: A.doctor.password, role: "doctor" } });
    expect(docLogin.statusCode).toBe(200);
    body(await doctor.put("/v1/security", { allowed_ips: [] }));
    expect((await staffLogin("198.51.100.9")).statusCode).toBe(200);
  });

  it("signs a user out of every device", async () => {
    const res = await staffLogin("127.0.0.1");
    const token = res.json().token;
    const staff = api(app, token);
    expect((await staff.get(`/v1/attendance/today?clinic_id=${A.clinic.id}`)).statusCode).toBe(200);
    body(await api(app, A.doctor.token).post("/v1/security/logout-user", { user_id: "staff" }));
    expect((await staff.get(`/v1/attendance/today?clinic_id=${A.clinic.id}`)).statusCode).toBe(401);
    expect((await api(app, B.doctor.token).post("/v1/security/logout-user", { user_id: A.staff.user.id })).statusCode).toBe(404);
    const doctorToken = (await app.inject({ method: "POST", url: "/v1/auth/login", payload: { username: A.doctor.username, password: A.doctor.password, role: "doctor" } })).json().token;
    body(await api(app, doctorToken).post("/v1/security/logout-everywhere", {}));
    expect((await api(app, doctorToken).get("/v1/security/team")).statusCode).toBe(401);
  });
});
