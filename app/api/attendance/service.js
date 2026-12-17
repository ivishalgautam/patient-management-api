"use strict";
// Staff attendance: each person checks in and out once a day per clinic.
// Managers can correct a day and download the month.
import xlsx from "xlsx";
import { select, one } from "../../db/sql.js";
import config from "../../config/index.js";
import { badRequest, conflict, forbidden, notFound } from "../../lib/app-error.js";
import { clinicToday } from "../../lib/booking-rules.js";
import { normalizeIp } from "../../lib/ip-match.js";

const TZ = config.clinic_timezone;
const ROW = `a.id, a.user_id, a.clinic_id, to_char(a.work_date, 'YYYY-MM-DD') AS work_date, a.check_in, a.check_out, a.check_in_ip, a.check_out_ip, a.note,
  round(extract(epoch FROM (a.check_out - a.check_in)) / 3600.0, 2)::float AS hours`;

async function assertClinic(ctx, clinicId) {
  if (!["doctor", "staff"].includes(ctx.role)) throw forbidden("Attendance is for the clinic team.");
  const c = await one(`SELECT id FROM clinics WHERE id = :clinicId AND practice_id = :practiceId`, { clinicId, practiceId: ctx.practiceId });
  if (!c) throw notFound("Clinic not found.");
}

export async function today(ctx, clinicId) {
  await assertClinic(ctx, clinicId);
  const date = await clinicToday();
  const row = await one(`SELECT ${ROW} FROM staff_attendance a WHERE a.user_id = :userId AND a.clinic_id = :clinicId AND a.work_date = :date`, {
    userId: ctx.userId,
    clinicId,
    date,
  });
  return { date, record: row ?? null };
}

export async function checkIn(ctx, clinicId, ip) {
  await assertClinic(ctx, clinicId);
  const date = await clinicToday();
  const row = await one(
    `INSERT INTO staff_attendance (practice_id, clinic_id, user_id, work_date, check_in, check_in_ip)
     VALUES (:practiceId, :clinicId, :userId, :date, now(), :ip) ON CONFLICT (user_id, clinic_id, work_date) DO NOTHING RETURNING id`,
    { practiceId: ctx.practiceId, clinicId, userId: ctx.userId, date, ip: normalizeIp(ip) || null },
  );
  if (!row) throw conflict("You have already checked in today.");
  return today(ctx, clinicId);
}

export async function checkOut(ctx, clinicId, ip) {
  await assertClinic(ctx, clinicId);
  const date = await clinicToday();
  const row = await one(
    `UPDATE staff_attendance SET check_out = now(), check_out_ip = :ip
      WHERE user_id = :userId AND clinic_id = :clinicId AND work_date = :date AND check_out IS NULL RETURNING id`,
    { userId: ctx.userId, clinicId, date, ip: normalizeIp(ip) || null },
  );
  if (!row) throw conflict("Check in first, or you have already checked out today.");
  return today(ctx, clinicId);
}

// Times come as "HH:MM" on work_date, in the clinic's time zone.
export async function setDay(ctx, { clinic_id, user_id, work_date, check_in, check_out, note }) {
  await assertClinic(ctx, clinic_id);
  const user = await one(`SELECT id FROM users WHERE id = :user_id AND practice_id = :practiceId AND role IN ('doctor', 'staff')`, { user_id, practiceId: ctx.practiceId });
  if (!user) throw notFound("Team member not found.");
  if (!check_in) {
    await one(`DELETE FROM staff_attendance WHERE user_id = :user_id AND clinic_id = :clinic_id AND work_date = :work_date RETURNING id`, { user_id, clinic_id, work_date });
    return null;
  }
  if (check_out && check_out < check_in) throw badRequest("Check-out must be after check-in.");
  return one(
    `INSERT INTO staff_attendance (practice_id, clinic_id, user_id, work_date, check_in, check_out, note, edited_by)
     VALUES (:practiceId, :clinic_id, :user_id, :work_date,
             (CAST(:work_date AS date) + CAST(:check_in AS time)) AT TIME ZONE :tz,
             CASE WHEN CAST(:check_out AS text) IS NULL THEN NULL ELSE (CAST(:work_date AS date) + CAST(:check_out AS time)) AT TIME ZONE :tz END,
             :note, :userId)
     ON CONFLICT (user_id, clinic_id, work_date) DO UPDATE
       SET check_in = EXCLUDED.check_in, check_out = EXCLUDED.check_out, note = EXCLUDED.note, edited_by = EXCLUDED.edited_by
     RETURNING id`,
    { practiceId: ctx.practiceId, clinic_id, user_id, work_date, check_in, check_out: check_out || null, note: note || null, userId: ctx.userId, tz: TZ },
  );
}

const daysOf = (month) => {
  const [y, m] = month.split("-").map(Number);
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: n }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
};

// The month as a grid: one row per team member, one cell per day.
export async function month(ctx, { clinic_id, month: ym }) {
  await assertClinic(ctx, clinic_id);
  const days = daysOf(ym);
  const [team, rows] = await Promise.all([
    select(
      `SELECT id, fullname, role FROM users WHERE practice_id = :practiceId AND role IN ('doctor', 'staff') AND deleted_at IS NULL AND is_active ORDER BY role, lower(fullname)`,
      { practiceId: ctx.practiceId },
    ),
    select(
      `SELECT ${ROW}, to_char(a.check_in AT TIME ZONE :tz, 'HH24:MI') AS in_time, to_char(a.check_out AT TIME ZONE :tz, 'HH24:MI') AS out_time
         FROM staff_attendance a WHERE a.clinic_id = :clinic_id AND a.work_date BETWEEN CAST(:first AS date) AND CAST(:last AS date)`,
      { clinic_id, first: days[0], last: days.at(-1), tz: TZ },
    ),
  ]);
  const byUser = new Map();
  for (const r of rows) {
    if (!byUser.has(r.user_id)) byUser.set(r.user_id, {});
    byUser.get(r.user_id)[r.work_date] = r;
  }
  const people = team
    .map((u) => {
      const cells = byUser.get(u.id) ?? {};
      const list = Object.values(cells);
      return {
        user_id: u.id,
        name: u.fullname,
        role: u.role,
        days: cells,
        present: list.length,
        hours: Math.round(list.reduce((s, r) => s + (r.hours ?? 0), 0) * 10) / 10,
        open: list.filter((r) => !r.check_out).length,
      };
    })
    // Doctors who never check in aren't listed; staff always are.
    .filter((p) => p.role === "staff" || p.present > 0);
  return { month: ym, days, people };
}

export async function monthWorkbook(ctx, input) {
  const data = await month(ctx, input);
  const header = ["Name", "Role", ...data.days.map((d) => Number(d.slice(8))), "Days present", "Hours"];
  const rows = data.people.map((p) => [
    p.name,
    p.role,
    ...data.days.map((d) => {
      const r = p.days[d];
      return r ? `${r.in_time}-${r.out_time ?? "?"}` : "";
    }),
    p.present,
    p.hours,
  ]);
  const sheet = xlsx.utils.aoa_to_sheet([header, ...rows]);
  sheet["!cols"] = [{ wch: 22 }, { wch: 8 }, ...data.days.map(() => ({ wch: 11 })), { wch: 12 }, { wch: 8 }];
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, sheet, `Attendance ${data.month}`);
  return xlsx.write(book, { type: "buffer", bookType: "xlsx" });
}
