"use strict";
// Sign-in rules per practice (office IP allow-list for staff), "log out
// everywhere", and the activity log.
import { select, one, exec } from "../../db/sql.js";
import config from "../../config/index.js";
import { badRequest, notFound } from "../../lib/app-error.js";
import { ipAllowed, normalizeIp, parseIpRule } from "../../lib/ip-match.js";

// Allow-lists are read on every staff sign-in and token refresh; keep them briefly.
const cache = new Map();
const CACHE_MS = 30_000;

async function allowedIps(practiceId) {
  const hit = cache.get(practiceId);
  if (hit && hit.at > Date.now() - CACHE_MS) return hit.ips;
  const row = await one(`SELECT allowed_ips FROM practice_security WHERE practice_id = :practiceId`, { practiceId });
  const ips = row?.allowed_ips ?? [];
  cache.set(practiceId, { ips, at: Date.now() });
  return ips;
}

// Only staff are held to the office IPs: doctors (practice owners) and
// patients are not, so an owner can never lock themselves out.
export async function signInAllowed(user, ip) {
  if (user.role !== "staff" || !user.practice_id) return true;
  const ips = await allowedIps(user.practice_id);
  return ips.length === 0 || ipAllowed(ip, ips);
}

export async function getSecurity(ctx, ip) {
  const row = await one(`SELECT allowed_ips, updated_at FROM practice_security WHERE practice_id = :practiceId`, { practiceId: ctx.practiceId });
  return { allowed_ips: row?.allowed_ips ?? [], updated_at: row?.updated_at ?? null, your_ip: normalizeIp(ip) };
}

export async function saveSecurity(ctx, { allowed_ips }, ip) {
  const rules = [];
  for (const entry of allowed_ips) {
    const rule = parseIpRule(entry);
    if (!rule) throw badRequest(`"${entry}" is not an IP address or IPv4 range.`);
    if (!rules.includes(rule)) rules.push(rule);
  }
  await exec(
    `INSERT INTO practice_security (practice_id, allowed_ips, updated_by, updated_at) VALUES (:practiceId, array_remove(ARRAY[:rules]::text[], NULL), :userId, now())
     ON CONFLICT (practice_id) DO UPDATE SET allowed_ips = EXCLUDED.allowed_ips, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    { practiceId: ctx.practiceId, rules: rules.length ? rules : [null], userId: ctx.userId },
  );
  cache.delete(ctx.practiceId);
  return getSecurity(ctx, ip);
}

// Signs a user out of every device by invalidating all their tokens.
// Without a user id: the caller. "staff": every staff member of the practice.
export async function logoutEverywhere(ctx, target) {
  if (!target || target === ctx.userId) {
    await exec(`UPDATE users SET token_version = token_version + 1 WHERE id = :id`, { id: ctx.userId });
    return { count: 1 };
  }
  if (target === "staff") {
    const rows = await select(
      `UPDATE users SET token_version = token_version + 1 WHERE practice_id = :practiceId AND role = 'staff' AND deleted_at IS NULL RETURNING id`,
      { practiceId: ctx.practiceId },
    );
    return { count: rows.length };
  }
  const row = await one(
    `UPDATE users SET token_version = token_version + 1 WHERE id = :id AND practice_id = :practiceId AND role IN ('staff', 'doctor') RETURNING id`,
    { id: target, practiceId: ctx.practiceId },
  );
  if (!row) throw notFound("User not found.");
  return { count: 1 };
}

// --- activity log -------------------------------------------------------------

const ACTIONS = { POST: "create", PUT: "update", PATCH: "update", DELETE: "delete" };
const SKIP = new Set(["/v1/auth/refresh", "/v1/attendance/check-in", "/v1/attendance/check-out"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Records a change made by a signed-in user. Called after the reply is sent.
export async function recordRequest(request, reply) {
  const action = ACTIONS[request.method];
  const route = request.routeOptions?.url;
  if (!action || !request.ctx?.userId || !route?.startsWith("/v1/") || route.startsWith("/v1/public/") || SKIP.has(route)) return;
  const params = request.params ?? {};
  const recordId = Object.values(params).find((v) => UUID.test(String(v))) ?? (UUID.test(String(request.body?.id ?? "")) ? request.body.id : null);
  await logEvent({
    practiceId: request.ctx.practiceId,
    userId: request.ctx.userId,
    action,
    area: route.split("/")[2] ?? "other",
    route: `${request.method} ${route}`,
    recordId,
    status: reply.statusCode,
    ip: request.ip,
    userAgent: request.headers["user-agent"],
  });
}

export async function logEvent({ practiceId, userId, action, area, route, recordId = null, status = 200, ip, userAgent }) {
  try {
    await exec(
      `INSERT INTO activity_log (practice_id, user_id, action, area, route, record_id, status, ip, user_agent)
       VALUES (:practiceId, :userId, :action, :area, :route, :recordId, :status, :ip, :userAgent)`,
      {
        practiceId: practiceId ?? null,
        userId: userId ?? null,
        action,
        area: String(area).slice(0, 60),
        route: String(route).slice(0, 200),
        recordId: recordId ? String(recordId).slice(0, 64) : null,
        status,
        ip: ip ? normalizeIp(ip).slice(0, 64) : null,
        userAgent: userAgent ? String(userAgent).slice(0, 300) : null,
      },
    );
  } catch {
    // The log must never break the request it describes.
  }
}

export async function listActivity(ctx, { user_id, action, area, from, to, page = 1, limit = 50 }) {
  const where = ["a.practice_id = :practiceId"];
  const params = { practiceId: ctx.practiceId, limit, offset: (page - 1) * limit, tz: config.clinic_timezone };
  if (user_id) (where.push("a.user_id = :user_id"), (params.user_id = user_id));
  if (action === "sign-in") where.push("a.action IN ('login', 'login_failed', 'login_blocked')");
  else if (action) (where.push("a.action = :action"), (params.action = action));
  if (area) (where.push("a.area = :area"), (params.area = area));
  if (from) (where.push("a.created_at >= (CAST(:from AS date) AT TIME ZONE :tz)"), (params.from = from));
  if (to) (where.push("a.created_at < ((CAST(:to AS date) + 1) AT TIME ZONE :tz)"), (params.to = to));
  const rows = await select(
    `SELECT a.id, a.action, a.area, a.route, a.record_id, a.status, a.ip, a.user_agent, a.created_at, a.user_id, u.fullname AS user_name, u.role AS user_role,
            count(*) OVER () AS total
       FROM activity_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE ${where.join(" AND ")} ORDER BY a.created_at DESC, a.id DESC LIMIT :limit OFFSET :offset`,
    params,
  );
  return { rows: rows.map(({ total, ...r }) => r), total: Number(rows[0]?.total ?? 0), page, limit };
}

export const listTeam = (ctx) =>
  select(
    `SELECT id, fullname, role, is_active FROM users WHERE practice_id = :practiceId AND role IN ('doctor', 'staff') AND deleted_at IS NULL ORDER BY role, lower(fullname)`,
    { practiceId: ctx.practiceId },
  );
