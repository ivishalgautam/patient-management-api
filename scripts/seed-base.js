// Builds a complete demo practice from nothing: platform admin, procedure +
// service catalogue, one doctor (which creates the practice), three clinics
// with opening hours, front-desk staff mapped to the clinics, 60 patients,
// 90 days of appointment history with treatments, and two weeks of upcoming
// appointments. Then, unless --no-demo, it runs seed-demo.js on top so every
// module (chairs, accounts, inventory, labs, leads, WhatsApp, email, patient
// messages, clinical records) has data too.
//
// Everything that has an API is created through it (in-process, the same way
// the tests do), so validation, triggers and mappings match real usage. Past
// appointments are inserted directly because the API refuses past dates.
//
//   npm run seed:base -- --db drdipti_seed   # create + migrate that DB, seed it
//   npm run seed:base -- --db drdipti_seed --recreate   # drop it first
//   npm run seed:base -- --no-demo           # base data only
//
// Without --db it seeds PG_DATABASE from .env. It refuses to touch a database
// that already has patients, so it can't mix fake people into real records.
import "dotenv/config";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import bcrypt from "bcrypt";
import pg from "pg";

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
};
const DB = flag("db") || process.env.PG_DATABASE;
const RECREATE = argv.includes("--recreate");
const WITH_DEMO = !argv.includes("--no-demo");
process.env.PG_DATABASE = DB;

const PASSWORDS = { admin: "Admin@123", doctor: "Doctor@123", staff: "Staff@123", patient: "Patient@123" };

// --- deterministic pseudo-random so reruns produce the same practice -------
let seed = 20261208;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const pickR = (arr) => arr[Math.floor(rand() * arr.length)];
const intR = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const uuid = () => crypto.randomUUID();
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayOffset = (n, hour = 10, minute = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(hour, minute, 0, 0);
  return d;
};

const pgConfig = (database) => ({
  host: process.env.PG_HOST || "localhost",
  port: Number(process.env.PG_PORT || 5432),
  user: process.env.PG_USERNAME,
  password: process.env.PG_PASSWORD,
  database,
});

// --- reference data ---------------------------------------------------------
const CLINICS = [
  { name: "Smile Studio Andheri", address: "12 Link Road, Andheri West, Mumbai 400053", start: "10:00:00", end: "19:00:00" },
  { name: "Smile Studio Bandra", address: "4 Hill Road, Bandra West, Mumbai 400050", start: "09:00:00", end: "17:00:00" },
  { name: "Smile Studio Thane", address: "88 Ghodbunder Road, Thane West 400607", start: "11:00:00", end: "20:00:00" },
];
const STAFF = [
  { username: "frontdesk1", fullname: "Priya Nair", clinics: [0, 1] },
  { username: "frontdesk2", fullname: "Rahul Desai", clinics: [2] },
  { username: "assistant1", fullname: "Sneha Kulkarni", clinics: [0, 1, 2] },
];
const CATALOGUE = {
  "General Dentistry": [["Consultation", 500], ["Scaling & Polishing", 1500], ["Tooth-coloured Filling", 1800], ["Dental X-ray (IOPA)", 300]],
  Endodontics: [["Root Canal Treatment", 6500], ["Re-RCT", 8000], ["Pulpectomy (child)", 3500]],
  Prosthodontics: [["Zirconia Crown", 12000], ["PFM Crown", 6000], ["Complete Denture", 25000], ["Bridge (3 unit)", 18000]],
  "Oral Surgery": [["Simple Extraction", 1200], ["Wisdom Tooth Surgery", 6000], ["Dental Implant", 35000]],
  Orthodontics: [["Metal Braces", 45000], ["Clear Aligners", 150000], ["Retainer", 5000]],
  Cosmetic: [["Teeth Whitening", 9000], ["Composite Veneer", 7000]],
};
const FIRST = {
  female: ["Aarti", "Kavya", "Neha", "Pooja", "Riya", "Sanya", "Meera", "Ishita", "Ananya", "Divya", "Shruti", "Nisha", "Tanvi", "Fatima", "Simran"],
  male: ["Aarav", "Rohan", "Vikram", "Arjun", "Karan", "Siddharth", "Aditya", "Imran", "Nikhil", "Manish", "Harsh", "Yash", "Kabir", "Dev", "Omkar"],
};
const LAST = ["Sharma", "Patel", "Iyer", "Reddy", "Gupta", "Joshi", "Shah", "Mehta", "Khan", "Pillai", "Naik", "Bose", "Chopra", "Kapoor", "Menon", "Rao", "Shetty", "Pawar"];
const BLOOD = ["A+", "B+", "O+", "AB+", "A-", "O-", "B-"];
const SOURCES = ["walk-in", "google", "referral", "instagram", "website", "app"];

// --- database preparation ---------------------------------------------------
async function prepareDatabase() {
  const admin = new pg.Client(pgConfig("postgres"));
  await admin.connect();
  try {
    const exists = (await admin.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [DB])).rowCount > 0;
    if (exists && RECREATE) {
      if (DB === "drdipti" || !/seed|demo|test|scratch/.test(DB)) {
        throw new Error(`Refusing to drop "${DB}": --recreate only works on databases named *seed*, *demo*, *test* or *scratch*.`);
      }
      await admin.query(`DROP DATABASE "${DB}" WITH (FORCE)`);
    }
    if (!exists || RECREATE) {
      await admin.query(`CREATE DATABASE "${DB}"`);
      console.log(`Created database "${DB}"`);
    }
  } finally {
    await admin.end();
  }

  const { sequelize } = await import("../app/db/postgres.js");
  const { createMigrator } = await import("../app/db/migrator.js");
  const pending = await createMigrator(sequelize, { logger: undefined }).pending();
  if (pending.length) {
    await createMigrator(sequelize, { logger: undefined }).up();
    console.log(`Applied ${pending.length} migration(s)`);
  }
  const [[{ n }]] = await sequelize.query(`SELECT count(*)::int AS n FROM patients`);
  if (n > 0) {
    throw new Error(`"${DB}" already has ${n} patients. Seed an empty database instead, e.g. --db drdipti_seed --recreate.`);
  }
  await sequelize.query(
    `INSERT INTO patient_sequences (id, value, created_at, updated_at)
     VALUES ('patient', 0, now(), now()) ON CONFLICT (id) DO NOTHING`,
  );
  const { seedSystemRoles } = await import("../app/lib/seed-system-roles.js");
  await seedSystemRoles(sequelize);
  return sequelize;
}

// --- API helpers ------------------------------------------------------------
function client(app, token) {
  const call = (method) => async (url, payload) => {
    const res = await app.inject({ method, url, payload, headers: token ? { authorization: `Bearer ${token}` } : {} });
    if (res.statusCode >= 400) throw new Error(`${method} ${url} -> ${res.statusCode}: ${res.body}`);
    return res.json();
  };
  return { get: call("GET"), post: call("POST"), put: call("PUT") };
}

async function login(app, username, password, role) {
  const { token } = await client(app).post("/v1/auth/login", { username, password, role });
  return token;
}

async function main() {
  console.log(`Seeding "${DB}"`);
  const sequelize = await prepareDatabase();
  const q = (sql, replacements = {}) => sequelize.query(sql, { replacements, type: sequelize.QueryTypes.SELECT });
  const table = (await import("../app/db/models.js")).default;
  const { buildApp } = await import("../app.js");
  const app = await buildApp({ enableCron: false, enableWorkers: false, logger: false });
  await app.ready();

  try {
    // Admin and doctor are bootstrapped in the DB, as in production.
    const userBody = (role, username, fullname, mobile, extra = {}) => ({
      body: { username, password: PASSWORDS[role], fullname, country_code: "91", mobile_number: mobile, role, ...extra },
    });
    await table.UserModel.create(userBody("admin", "admin", "Platform Admin", "9800000001"), { transaction: null });
    const doctorUser = await table.UserModel.create(
      userBody("doctor", "drananya", "Dr. Ananya Rao", "9800000002", { email: "ananya.rao@example.com", gender: "female" }),
      { transaction: null },
    );
    await table.DoctorModel.create(
      { body: { specialization: "Prosthodontist & Implantologist", experience_years: 12, about: "BDS, MDS. Implants, smile design and full-mouth rehabilitation." } },
      doctorUser.id,
      { transaction: null },
    );
    const [{ id: doctorId, practice_id: practiceId }] = await q(`SELECT id, practice_id FROM doctors WHERE user_id = :id`, { id: doctorUser.id });
    await q(`UPDATE practices SET name = 'Smile Studio Dental Care' WHERE id = :practiceId`, { practiceId });
    console.log("  admin, doctor and practice");

    const asAdmin = client(app, await login(app, "admin", PASSWORDS.admin, "admin"));
    const asDoctor = client(app, await login(app, "drananya", PASSWORDS.doctor, "doctor"));

    // Catalogue
    const services = [];
    for (const [procName, items] of Object.entries(CATALOGUE)) {
      const { data: proc } = await asAdmin.post("/v1/procedures", { name: procName, image: "public/images/procedure.png", is_featured: true });
      for (const [name, price] of items) {
        const { data } = await asAdmin.post("/v1/services", { procedure_id: proc.id, name, image: "public/images/service.png", discounted_price: price });
        services.push({ id: data.id, name, price });
      }
    }
    console.log(`  ${services.length} services in ${Object.keys(CATALOGUE).length} procedures`);

    // Clinics + opening hours (Sundays off)
    const clinics = [];
    for (const c of CLINICS) {
      const { data } = await asDoctor.post("/v1/clinics", { name: c.name, address: c.address, max_patients_per_slot: 2 });
      await asDoctor.post("/v1/slots", { clinic_id: data.id, start_time: c.start, end_time: c.end, interval_in_minute: 30, days_off: [0] });
      clinics.push({ ...c, id: data.id });
    }
    console.log(`  ${clinics.length} clinics with opening hours`);

    // Staff mapped to clinics
    for (const [i, s] of STAFF.entries()) {
      const { user } = await asDoctor.post("/v1/users", {
        role: "staff", username: s.username, password: PASSWORDS.staff, fullname: s.fullname,
        country_code: "91", mobile_number: `98000001${pad(i)}`, email: `${s.username}@example.com`, gender: i === 1 ? "male" : "female",
      });
      const [{ id: staffId }] = await q(`SELECT id FROM staffs WHERE user_id = :id`, { id: user.id });
      for (const ci of s.clinics) await asDoctor.post("/v1/clinic-staff", { clinic_id: clinics[ci].id, staff_id: staffId });
    }
    console.log(`  ${STAFF.length} staff`);

    // Patients
    const patients = [];
    const credentials = [];
    for (let i = 0; i < 60; i++) {
      const gender = i % 2 ? "male" : "female";
      const first = FIRST[gender][i % FIRST[gender].length];
      const last = LAST[(i * 7) % LAST.length];
      const dob = ymd(new Date(intR(1950, 2018), intR(0, 11), intR(1, 28)));
      const res = await asDoctor.post("/v1/users", {
        role: "patient", fullname: `${first} ${last}`, country_code: "91", mobile_number: `9${String(810000000 + i * 1337).padStart(9, "0")}`,
        email: i % 3 ? `${first}.${last}${i}`.toLowerCase() + "@example.com" : undefined, gender, dob,
        blood_group: pickR(BLOOD), marital_status: Number(dob.slice(0, 4)) < 1995 ? "married" : "single",
        height_in_cm: intR(140, 185), emergency_contact: `9${intR(100000000, 999999999)}`, source: pickR(SOURCES),
      });
      const [{ id }] = await q(`SELECT id FROM patients WHERE user_id = :id`, { id: res.user.id });
      const clinic = clinics[i % clinics.length];
      await q(
        `INSERT INTO clinic_patient_mappings (id, clinic_id, patient_id, created_at, updated_at) VALUES (:id, :clinic, :patient, now(), now())`,
        { id: uuid(), clinic: clinic.id, patient: id },
      );
      patients.push({ id, userId: res.user.id, name: `${first} ${last}`, clinic });
      if (i < 3) credentials.push([res.user.username, res.temporary_password, `${first} ${last}`]);
    }
    // One patient with a memorable password for the patient app.
    await q(`UPDATE users SET password = :hash, username = 'demopatient' WHERE id = :id`, {
      hash: bcrypt.hashSync(PASSWORDS.patient, 10),
      id: patients[0].userId,
    });
    // Spread registration dates over the last year so reports have a curve.
    for (const [i, p] of patients.entries()) {
      // The last ten are new this month; the rest joined over the past year.
      const at = dayOffset(i >= 50 ? -intR(0, 30) : -intR(31, 365));
      await q(`UPDATE patients SET created_at = :at WHERE id = :id`, { at, id: p.id });
      await q(`UPDATE users SET created_at = :at WHERE id = :id`, { at, id: p.userId });
      // "New patients today" counts clinic mappings, so date them too.
      await q(`UPDATE clinic_patient_mappings SET created_at = :at, updated_at = :at WHERE patient_id = :id`, { at, id: p.id });
    }
    console.log(`  ${patients.length} patients`);

    // Past 90 days: completed/canceled appointments, with treatments.
    const slotsFor = (c) => {
      const out = [];
      const [sh] = c.start.split(":").map(Number);
      const [eh] = c.end.split(":").map(Number);
      for (let h = sh; h < eh; h++) out.push(`${pad(h)}:00:00`, `${pad(h)}:30:00`);
      return out;
    };
    let past = 0;
    let treatmentCount = 0;
    for (let d = -90; d <= -1; d++) {
      const date = dayOffset(d);
      if (date.getDay() === 0) continue;
      for (const clinic of clinics) {
        const taken = new Set();
        for (let n = intR(1, 4); n > 0; n--) {
          const patient = pickR(patients.filter((p) => p.clinic.id === clinic.id));
          const slot = pickR(slotsFor(clinic));
          if (taken.has(slot)) continue;
          taken.add(slot);
          const [h, m] = slot.split(":").map(Number);
          const start = dayOffset(d, h, m);
          const canceled = rand() < 0.12;
          const id = uuid();
          await q(
            `INSERT INTO bookings (id, doctor_id, patient_id, clinic_id, practice_id, date, slot, status,
                                   checked_in_at, seated_at, finished_at, created_at, updated_at)
             VALUES (:id, :doctorId, :patient, :clinic, :practiceId, :date, :slot, :status,
                     :checkedIn, :seated, :finished, :created, :updated)`,
            {
              id, doctorId, patient: patient.id, clinic: clinic.id, practiceId, date: ymd(date), slot,
              status: canceled ? "canceled" : "completed",
              checkedIn: canceled ? null : new Date(start.getTime() - intR(0, 20) * 60000),
              seated: canceled ? null : new Date(start.getTime() + intR(0, 25) * 60000),
              finished: canceled ? null : new Date(start.getTime() + intR(30, 70) * 60000),
              created: dayOffset(d - intR(1, 10)), updated: start,
            },
          );
          past++;
          if (!canceled && rand() < 0.7) {
            const service = pickR(services);
            await q(
              `INSERT INTO treatments (id, clinic_id, patient_id, service_id, appointment_id, added_by, status, practice_id, created_at, updated_at)
               VALUES (:tid, :clinic, :patient, :service, :id, :doctorUser, :status, :practiceId, :at, :at)`,
              { tid: uuid(), clinic: clinic.id, patient: patient.id, service: service.id, id, doctorUser: doctorUser.id,
                status: d < -45 && rand() < 0.6 ? "close" : "active", practiceId, at: start },
            );
            treatmentCount++;
          }
        }
      }
    }
    console.log(`  ${past} past appointments, ${treatmentCount} treatments`);

    // Next 14 working days, booked through the API.
    let upcoming = 0;
    for (let d = 1; d <= 16; d++) {
      const date = dayOffset(d);
      if (date.getDay() === 0) continue;
      for (const clinic of clinics) {
        const taken = new Set();
        for (let n = intR(2, 5); n > 0; n--) {
          const slot = pickR(slotsFor(clinic));
          if (taken.has(slot)) continue;
          taken.add(slot);
          const patient = pickR(patients.filter((p) => p.clinic.id === clinic.id));
          await asDoctor.post("/v1/bookings", { clinic_id: clinic.id, patient_id: patient.id, date: ymd(date), slot });
          upcoming++;
        }
      }
    }
    console.log(`  ${upcoming} upcoming appointments`);

    // Defaults the app creates on first visit (lead pipeline + custom
    // fields, expense categories); seed-demo builds on them.
    await asDoctor.get("/v1/pipelines");
    await asDoctor.get("/v1/custom-fields");
    await asDoctor.get("/v1/accounts/expense-categories");

    console.log("\nSign-in details (role -> username / password):");
    console.log(`  admin   -> admin / ${PASSWORDS.admin}`);
    console.log(`  doctor  -> drananya / ${PASSWORDS.doctor}`);
    for (const s of STAFF) console.log(`  staff   -> ${s.username} / ${PASSWORDS.staff}   (${s.fullname})`);
    console.log(`  patient -> demopatient / ${PASSWORDS.patient}   (${patients[0].name})`);
    for (const [u, p, name] of credentials.slice(1)) console.log(`  patient -> ${u} / ${p}   (${name}, generated)`);
  } finally {
    await app.close();
    await sequelize.close().catch(() => {});
  }

  if (WITH_DEMO) {
    console.log("\nRunning seed-demo.js for the module data…");
    const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "seed-demo.js");
    const run = spawnSync(process.execPath, [script], { stdio: "inherit", env: { ...process.env, PG_DATABASE: DB } });
    if (run.status !== 0) throw new Error("seed-demo.js failed (base data is in place; fix and run `npm run seed:demo`).");
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
