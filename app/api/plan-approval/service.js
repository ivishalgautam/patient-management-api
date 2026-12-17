"use strict";
// Patient approval of treatment plan items. Staff pick open plan items and
// get a link (to send by WhatsApp or email); the patient opens it without
// logging in, sees the items and totals, and approves by typing their name
// or declines. Only a hash of the link's token is stored.
import crypto from "crypto";
import { select, one, exec, withTransaction } from "../../db/sql.js";
import config from "../../config/index.js";
import { badRequest, conflict, notFound } from "../../lib/app-error.js";
import { sendEmail } from "../email/messages.service.js";

const LINK_DAYS = 30;
const hash = (token) => crypto.createHash("sha256").update(token).digest("hex");
export const approvalUrl = (token) => `${config.app_url}/approve/${token}`;

const ITEMS_SQL = `
  SELECT tp.id, tp.treatment_id, tp.total_cost, tp.discount, tp.affected_tooths, tp.notes, tp.approved_at,
         s.name AS service_name, tp.created_at
    FROM treatment_plans tp
    JOIN treatments t ON t.id = tp.treatment_id
    JOIN services s ON s.id = t.service_id`;

// Staff: the patient's plan items at a clinic and their approval state.
export async function listForPatient(ctx, { patient_id, clinic_id }) {
  const items = await select(
    `${ITEMS_SQL} WHERE tp.patient_id = :patient_id AND t.clinic_id = :clinic_id AND t.status <> 'close'
     ORDER BY tp.created_at`,
    { patient_id, clinic_id },
  );
  const requests = await select(
    `SELECT a.id, a.plan_ids, a.total, a.discount, a.status, a.signed_name, a.decline_reason, a.responded_at, a.expires_at,
            a.created_at, u.fullname AS created_by_name
       FROM plan_approvals a LEFT JOIN users u ON u.id = a.created_by
      WHERE a.patient_id = :patient_id AND a.clinic_id = :clinic_id AND a.practice_id = :practiceId
      ORDER BY a.created_at DESC LIMIT 20`,
    { patient_id, clinic_id, practiceId: ctx.practiceId },
  );
  return { items, requests };
}

export async function createRequest(ctx, { patient_id, clinic_id, plan_ids, message }) {
  const items = await select(
    `${ITEMS_SQL} WHERE tp.id IN (:plan_ids) AND tp.patient_id = :patient_id AND t.clinic_id = :clinic_id`,
    { plan_ids, patient_id, clinic_id },
  );
  if (items.length !== new Set(plan_ids).size) throw notFound("Some plan items were not found for this patient.");
  if (items.some((i) => i.approved_at)) throw conflict("Some of these items are already approved.");

  const token = crypto.randomBytes(24).toString("base64url");
  const total = items.reduce((s, i) => s + i.total_cost, 0);
  const discount = items.reduce((s, i) => s + i.discount, 0);
  await withTransaction(async (transaction) => {
    // A newer request replaces any pending one for the same items.
    await exec(
      `UPDATE plan_approvals SET status = 'cancelled' WHERE patient_id = :patient_id AND status = 'pending' AND plan_ids && ARRAY[:plan_ids]::uuid[]`,
      { patient_id, plan_ids },
      { transaction },
    );
    await exec(
      `INSERT INTO plan_approvals (practice_id, clinic_id, patient_id, token_hash, plan_ids, total, discount, message, expires_at, created_by)
       VALUES (:practiceId, :clinic_id, :patient_id, :hash, ARRAY[:plan_ids]::uuid[], :total, :discount, :message,
               now() + interval '${LINK_DAYS} days', :userId)`,
      { practiceId: ctx.practiceId, clinic_id, patient_id, hash: hash(token), plan_ids, total, discount, message: message || null, userId: ctx.userId },
      { transaction },
    );
  });
  const patient = await one(
    `SELECT u.fullname, u.email, u.country_code, u.mobile_number, c.name AS clinic_name
       FROM patients p JOIN users u ON u.id = p.user_id, clinics c WHERE p.id = :patient_id AND c.id = :clinic_id`,
    { patient_id, clinic_id },
  );
  const url = approvalUrl(token);
  const first = (patient.fullname ?? "").split(" ")[0] || "there";
  const text = `Hello ${first}, here is your treatment plan from ${patient.clinic_name} (${rupees(total)}). Please review and approve it here: ${url}`;
  return { url, text, total, discount, patient: { email: patient.email || null, phone: `${patient.country_code ?? "91"}${patient.mobile_number ?? ""}` } };
}

export async function emailRequest(ctx, { patient_id, email, url, text }) {
  if (!url.startsWith(`${config.app_url}/approve/`)) throw badRequest("Not an approval link.");
  return sendEmail(ctx, { to: [email], subject: "Your treatment plan", body_text: text, patient_id });
}

export async function cancelRequest(ctx, id) {
  const row = await one(
    `UPDATE plan_approvals SET status = 'cancelled' WHERE id = :id AND practice_id = :practiceId AND status = 'pending' RETURNING id`,
    { id, practiceId: ctx.practiceId },
  );
  if (!row) throw notFound("No pending request to cancel.");
}

const rupees = (n) => `₹${Number(n).toLocaleString("en-IN")}`;

// --- public (the patient's link) ------------------------------------------------

async function loadApproval(where, params) {
  const row = await one(
    `SELECT a.*, c.name AS clinic_name, c.contact_phone, u.fullname AS patient_name
       FROM plan_approvals a JOIN clinics c ON c.id = a.clinic_id
       JOIN patients p ON p.id = a.patient_id JOIN users u ON u.id = p.user_id
      WHERE ${where}`,
    params,
  );
  if (!row || row.status === "cancelled") throw notFound("This link is no longer valid. Ask the clinic for a new one.");
  return row;
}

const byToken = (token) => loadApproval("a.token_hash = :hash", { hash: hash(String(token)) });
// The signed-in patient's own request (patient app).
const mine = (ctx, id) => loadApproval("a.id = :id AND p.user_id = :userId", { id, userId: ctx.userId });

async function view(a) {
  const items = await select(`${ITEMS_SQL} WHERE tp.id IN (:ids) ORDER BY tp.created_at`, { ids: a.plan_ids });
  return {
    clinic_name: a.clinic_name,
    clinic_phone: a.contact_phone,
    patient_first_name: (a.patient_name ?? "").split(" ")[0],
    message: a.message,
    status: new Date(a.expires_at) < new Date() && a.status === "pending" ? "expired" : a.status,
    signed_name: a.signed_name,
    responded_at: a.responded_at,
    total: a.total,
    discount: a.discount,
    items: items.map((i) => ({
      service_name: i.service_name,
      teeth: (i.affected_tooths ?? []).map((t) => t.tooth),
      notes: (i.notes ?? []).map((n) => n.note).filter(Boolean),
      total_cost: i.total_cost,
      discount: i.discount,
    })),
  };
}

export const publicView = async (token) => view(await byToken(token));

async function answer(a, { decision, signed_name, reason }, { ip }) {
  if (a.status !== "pending") throw conflict(`You already ${a.status} this plan.`);
  if (new Date(a.expires_at) < new Date()) throw badRequest("This link has expired. Ask the clinic for a new one.");
  await withTransaction(async (transaction) => {
    const updated = await one(
      `UPDATE plan_approvals SET status = :status, signed_name = :signed_name, decline_reason = :reason, responded_at = now(), response_ip = :ip
        WHERE id = :id AND status = 'pending' RETURNING id`,
      { id: a.id, status: decision === "approve" ? "approved" : "declined", signed_name: signed_name ?? null, reason: reason ?? null, ip: ip ?? null },
      { transaction },
    );
    if (!updated) throw conflict("This plan was just answered.");
    if (decision === "approve") {
      await exec(`UPDATE treatment_plans SET approved_at = now(), approval_id = :id WHERE id IN (:ids) AND approved_at IS NULL`, { id: a.id, ids: a.plan_ids }, { transaction });
    }
  });
}

export async function respond(token, input, meta) {
  await answer(await byToken(token), input, meta);
  return publicView(token);
}

// --- patient app ---------------------------------------------------------------

export async function listMine(ctx) {
  const rows = await select(
    `SELECT a.*, c.name AS clinic_name, c.contact_phone, u.fullname AS patient_name
       FROM plan_approvals a JOIN clinics c ON c.id = a.clinic_id
       JOIN patients p ON p.id = a.patient_id JOIN users u ON u.id = p.user_id
      WHERE p.user_id = :userId AND a.status <> 'cancelled' ORDER BY a.created_at DESC LIMIT 30`,
    { userId: ctx.userId },
  );
  return Promise.all(rows.map(async (a) => ({ id: a.id, created_at: a.created_at, ...(await view(a)) })));
}

export async function respondMine(ctx, id, input, meta) {
  await answer(await mine(ctx, id), input, meta);
  const a = await mine(ctx, id);
  return { id: a.id, created_at: a.created_at, ...(await view(a)) };
}
