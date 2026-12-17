"use strict";
// Matches a client IP against an allow-list of exact addresses (IPv4/IPv6)
// and IPv4 CIDR ranges such as 203.0.113.0/24.
import net from "net";

export const normalizeIp = (ip) => String(ip ?? "").trim().replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i, "$1").toLowerCase();

const v4ToInt = (ip) => ip.split(".").reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;

// Answers the entry in canonical form, or null when it isn't valid.
export function parseIpRule(entry) {
  const text = normalizeIp(entry);
  const [addr, bits, extra] = text.split("/");
  if (extra !== undefined) return null;
  if (bits === undefined) return net.isIP(addr) ? addr : null;
  if (net.isIPv4(addr) && /^\d{1,2}$/.test(bits) && Number(bits) <= 32) return `${addr}/${Number(bits)}`;
  return null;
}

export function ipAllowed(ip, rules) {
  const client = normalizeIp(ip);
  return rules.some((rule) => {
    const [addr, bits] = rule.split("/");
    if (bits === undefined) return addr === client;
    if (!net.isIPv4(client)) return false;
    const mask = Number(bits) === 0 ? 0 : (~0 << (32 - Number(bits))) >>> 0;
    return (v4ToInt(client) & mask) === (v4ToInt(addr) & mask);
  });
}
