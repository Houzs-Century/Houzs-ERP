#!/usr/bin/env node
// mcp-usage-coverage.mjs: what people change in the ERP vs what the AI connector may do (ported from Hookka, 2026-12-17).
//
//   node backend/scripts/mcp-usage-coverage.mjs <usage.json> [--min 5]
//
// <usage.json> is either a change-log summary ({byResourceAction: [{resource, action, n}]} or
// {byModule: [{module, actions: {create: n}}]}), or audit rows as exported from GET /api/audit
// ({data: [{action, entity_type}]}, pages concatenated) or scm.entity_audit_log ([{entity_type, action}]).
// Each module x action is matched to the AI write catalog (backend/src/services/mcp-write-catalog.json)
// and its tier, and three lists print:
//
//   1. used often, and the AI can do it (a normal / high route);
//   2. used often, but every matching route is tier never and NOT for a hard rule, told first by the route's
//      method and path (DELETE, sign-in, passwords, PINs, 2FA, tokens and public links, devices, uploads, the
//      AI's own switches, roles and users, bank and payment details, sends and mail, share links), then by
//      the catalog's reason: candidates to open up, with that reason;
//   3. used, but no catalog route matches (a write made outside an API route, or a name the catalog does not use).
//
// Counts only: the output carries module names, actions and numbers, never a document, a person or an
// amount, so it can go in an issue as it is.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const CATALOG = JSON.parse(readFileSync(new URL("../src/services/mcp-write-catalog.json", import.meta.url), "utf8"));

export const HARD_RULE =
  /(delete|hard-delete|sign-in|sign-out|session|password|\bpin\b|two-factor|token|public|portal|webhook|device|beacon|file upload|binary|ai agents|ai connector|who may do what|staff accounts|account invitation|payment details|\bbank\b|outside the company|outside guests|sends? (an )?e-?mail|by e-?mail|notif|cashiers?|replaces .*(whole|wholesale|every)|share link|machine-to-machine|mail server|as another person|another ai|do this themselves|not staff|nobody does it by hand|its own position|at that till|on the erp page|map service|email steps|test emails|the ai cannot open|it removes|opens the system)/i;

/** A hard rule read from the route itself (method and path), so a reworded catalog reason cannot turn it into a candidate. */
export const HARD_PATH =
  /\/(auth|login|logout|sign-?in|sign-?out|sessions?|password[\w-]*|pins?|2fa|totp|two-factor|tokens?|public|portal|webhooks?|devices?|pair[\w-]*|uploads?|attachments?|files?|mcp|mcp-admin|ai-connector|agents?|roles?|permissions|page-access|positions?|users|invite[\w-]*|branding|bank[\w-]*|send[\w-]*|e?mails?|share[\w-]*|links?)(\/|$)/i;

/** Whether a catalog route is closed for good: DELETE, a hard-rule path, or a hard-rule reason. */
export const hardRule = (r) => r.method === "DELETE" || HARD_PATH.test(r.path ?? "") || HARD_RULE.test(r.reason ?? "");

const VERB_ALIAS = { created: "create", add: "create", added: "create", insert: "create", updated: "update", edit: "update", edited: "update", changed: "update", deleted: "delete", removed: "delete" };

export const verbOf = (action) => {
  const last = String(action).toLowerCase().split(/[.:/]/).filter(Boolean).pop() ?? "";
  return VERB_ALIAS[last] ?? last;
};
const moduleOfAction = (action) => String(action).toLowerCase().split(/[.:/]/).filter(Boolean)[0] ?? "";

/** The usage rows {resource, action, n} from any of the accepted shapes. */
export function usageRows(input) {
  let v = input;
  if (typeof v === "string") {
    const at = v.search(/[[{]/);
    v = JSON.parse(at >= 0 ? v.slice(at) : v);
  }
  const d = v && typeof v === "object" && !Array.isArray(v) && v.data && !Array.isArray(v.data) ? v.data : v;
  if (Array.isArray(d?.byResourceAction)) return d.byResourceAction.map((r) => ({ resource: String(r.resource), action: verbOf(r.action), n: Number(r.n) || 0 }));
  if (Array.isArray(d?.byModule)) return d.byModule.flatMap((m) => Object.entries(m.actions ?? {}).map(([action, n]) => ({ resource: String(m.module), action: verbOf(action), n: Number(n) || 0 })));
  const rows = Array.isArray(d) ? d : Array.isArray(d?.data) ? d.data : null;
  if (rows) {
    return rows
      .filter((r) => r && typeof r === "object" && r.action)
      .map((r) => ({ resource: String(r.entity_type || r.resource || r.module || moduleOfAction(r.action)), action: verbOf(r.action), n: Number(r.n) || 1 }));
  }
  throw new Error("not a usage summary: expected byResourceAction, byModule or a list of audit rows with action");
}

const kebab = (s) => String(s).replace(/[_\s]+/g, "-").toLowerCase();
const singular = (s) => s.replace(/ies$/, "y").replace(/s$/, "");

/** The catalog routes a module x action could have been made through. */
export function matchRoutes(resource, action, routes = CATALOG.routes) {
  const res = kebab(resource);
  const one = singular(res);
  const act = kebab(action);
  const inModule = routes.filter((r) => {
    if (r.module === res) return true;
    const segs = r.path.toLowerCase().split("/").filter(Boolean).slice(1).filter((s) => !s.startsWith(":"));
    return segs.slice(0, 3).some((s) => s === res || singular(s) === one);
  });
  const verb = (r) => {
    const segs = r.path.split("/").filter(Boolean);
    const last = segs[segs.length - 1] ?? "";
    const actionPath = !last.startsWith(":") && segs.length > 3;
    if (act === "create") return r.method === "POST" && !actionPath;
    if (act === "update") return r.method === "PUT" || r.method === "PATCH";
    if (act === "delete") return r.method === "DELETE";
    return r.path.toLowerCase().includes(act);
  };
  return inModule.filter(verb);
}

const RANK = { normal: 0, high: 1, never: 2 };

export function coverage(rows, { min = 5, routes = CATALOG.routes } = {}) {
  const agg = new Map();
  for (const r of rows) {
    const k = `${r.resource}\u0000${r.action}`;
    agg.set(k, (agg.get(k) ?? 0) + r.n);
  }
  const aiCan = [];
  const openUp = [];
  const noRoute = [];
  for (const [k, n] of [...agg].sort((a, b) => b[1] - a[1])) {
    const [resource, action] = k.split("\u0000");
    const found = matchRoutes(resource, action, routes);
    const entry = { module: resource, action, changes: n };
    if (!found.length) {
      noRoute.push(entry);
      continue;
    }
    if (n < min) continue;
    const best = found.reduce((a, b) => ((RANK[b.tier] ?? 2) < (RANK[a.tier] ?? 2) ? b : a));
    if (best.tier !== "never") {
      aiCan.push({ ...entry, tier: best.tier, route: `${best.method} ${best.path}` });
      continue;
    }
    const soft = found.filter((r) => !hardRule(r));
    if (soft.length) openUp.push({ ...entry, routes: soft.slice(0, 3).map((r) => `${r.method} ${r.path}: ${r.reason}`) });
  }
  return { min, aiCan, openUp, noRoute };
}

export function print({ min, aiCan, openUp, noRoute }) {
  const out = [];
  out.push(`1. Used often (${min}+ changes) and the AI can do it: ${aiCan.length}`);
  for (const e of aiCan) out.push(`   ${e.module} ${e.action}: ${e.changes}  [${e.tier}] ${e.route}`);
  out.push("", `2. Used often, but the AI may not (tier never, not a hard rule): ${openUp.length}`);
  for (const e of openUp) {
    out.push(`   ${e.module} ${e.action}: ${e.changes}`);
    for (const r of e.routes) out.push(`      ${r}`);
  }
  out.push("", `3. Used, but no catalog route matches: ${noRoute.length}`);
  for (const e of noRoute) out.push(`   ${e.module} ${e.action}: ${e.changes}`);
  return out.join("\n");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith("--") && args[args.indexOf(a) - 1] !== "--min");
  const mi = args.indexOf("--min");
  const min = mi >= 0 ? Number(args[mi + 1]) || 5 : 5;
  if (!file) {
    console.error("usage: node backend/scripts/mcp-usage-coverage.mjs <usage.json> [--min 5]");
    process.exit(2);
  }
  console.log(print(coverage(usageRows(readFileSync(file, "utf8")), { min })));
}
