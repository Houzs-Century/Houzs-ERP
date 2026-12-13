import { WRITE_METHODS } from "../middleware/idempotency";
import type { AuthUser } from "./auth";
import type { AuditInput } from "./audit";
import { AI_CONNECTOR_VIA } from "./audit-session";
import { hasPermission } from "./permissions";
import { hasScmUmbrella } from "./scmUmbrella";
import { meetsLevel, type AccessLevel } from "./pageAccess";
import { salesJdDenial, salesJdWriteDenial } from "./salesJdAccess";
import { moneyWriteDenial } from "./positionPolicy";
import { beforePathFor, matchRoute, WRITE_CATALOG, type CatalogRoute, type RouteGate } from "./mcp-route-catalog";
import type { ModuleSwitches, PendingAction } from "./mcp-store";
import type { DocRead } from "./mcp-get-document";
import { PENDING_TTL_MS, TOOL_FAILED } from "./mcp-actions";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/** The module switches the admin page lists, in catalog order. */
export const WRITE_MODULES: readonly string[] = [...new Set(WRITE_CATALOG.filter((r) => r.tier !== "never").map((r) => r.module))].sort();

/** The pending-action kind of a catalogued route write. */
export const ROUTE_ACTION_KIND = "route";
/** Stage of a high-tier write: the first confirm only returns a second code. */
export type RouteStage = "first" | "second";

export type RouteOut = { text: string; isError: boolean; status: number; note: string; target: string };

const fail = (text: string, status: number, note: string, target: string): RouteOut => ({ text, isError: true, status, note, target });

/** Why the switches refuse this route right now, or null. The master switch, the module switch and, for high tier, the module's high-risk switch. */
export function switchRefusal(route: CatalogRoute, master: boolean, mods: ModuleSwitches): string | null {
  if (!master) return "AI actions are switched off by your admin.";
  const sw = Object.prototype.hasOwnProperty.call(mods, route.module) ? mods[route.module] : { on: false, high: false };
  if (!sw.on) return `Changes in ${route.module} through the AI are switched off by your admin.`;
  if (route.tier === "high" && !sw.high) return `High-risk changes in ${route.module} (${route.reason || "delete, cancel, money or access"}) through the AI are switched off by your admin.`;
  return null;
}

function scmAreaWritable(user: AuthUser, g: RouteGate, method: string): boolean | null {
  const area = g.args[0] ?? "";
  if (salesJdDenial(user, area) || salesJdWriteDenial(user, area, method) || moneyWriteDenial(user, area, method)) return false;
  if (!user.scm_l2_configured) return true;
  const level = (user.page_access[area] ?? "none") as AccessLevel;
  if (meetsLevel(level, (g.writeLevel ?? "edit") as AccessLevel)) return true;
  return g.writeBypass ? null : false;
}

/**
 * The route's own permission gates, evaluated with the ERP's predicates for this person. `false` names the
 * first gate that fails; a gate the connector cannot evaluate (a bypass, a director rule) is left to the
 * route, which checks again at confirm.
 */
export function gatesPass(user: AuthUser, gates: readonly RouteGate[], method: string): { ok: true } | { ok: false; gate: string } {
  const granted = user.permissions_set;
  if (hasPermission(granted, "*")) return { ok: true };
  for (const g of gates) {
    let pass: boolean | null = null;
    if (g.kind === "requirePermission" || g.kind === "requireHouzsPerm") pass = hasPermission(granted, g.args[0] ?? "");
    else if (g.kind === "requireAnyPermission") pass = g.args.some((p) => hasPermission(granted, p));
    else if (g.kind === "requirePageAccess") pass = meetsLevel((user.page_access[g.args[0] ?? ""] ?? "none") as AccessLevel, (g.args[1] ?? "partial") as AccessLevel);
    else if (g.kind === "requireHrRead") pass = hasPermission(granted, "hr.employees.read") || hasPermission(granted, "hr.employees.manage");
    else if (g.kind === "requireScmAccess") pass = hasScmUmbrella(user);
    else if (g.kind === "scmAreaGuard") pass = scmAreaWritable(user, g, method);
    if (pass === false) return { ok: false, gate: g.args.length ? `${g.kind}(${g.args.join(", ")})` : g.kind };
  }
  return { ok: true };
}

const COMPANY_KEYS = new Set(["companyId", "company_id", "companyCode", "company_code"]);

/** Why this body cannot go to this route, or null: only the keys the route reads, never a company (it comes from the session). */
export function bodyRefusal(route: CatalogRoute, body: unknown): string | null {
  if (body !== undefined && body !== null && (typeof body !== "object" || Array.isArray(body))) return "body must be a JSON object of field: value.";
  const keys = Object.keys(obj(body));
  const company = keys.find((k) => COMPANY_KEYS.has(k));
  if (company) return `${company} cannot be set: the company comes from your session (pass company HOUZS or 2990 instead).`;
  if (route.body === null) return keys.length ? `This route's fields are not catalogued yet, so the AI cannot send them (${route.method} ${route.path}). Do it in the ERP.` : null;
  const unknown = keys.filter((k) => !route.body?.includes(k));
  if (unknown.length) return `This route does not read ${unknown.join(", ")}. Fields it takes: ${route.body.length ? route.body.join(", ") : "none"}.`;
  return null;
}

const snake = (k: string): string => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (k: string): string => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

/** A field's current value in a document read: the key, its snake_case or camelCase twin, at the top or one level down. */
export function fieldValue(doc: unknown, key: string): unknown {
  const names = [key, snake(key), camel(key)];
  const top = obj(doc);
  for (const n of names) if (Object.prototype.hasOwnProperty.call(top, n)) return top[n];
  for (const v of Object.values(top)) {
    const o = obj(v);
    for (const n of names) if (Object.prototype.hasOwnProperty.call(o, n)) return o[n];
  }
  return undefined;
}

const show = (v: unknown): string => {
  if (v === undefined) return "(not shown)";
  if (v === null || v === "") return "(empty)";
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > 200 ? `${s.slice(0, 199)}…` : s;
};

/** One line per field: `field: before -> after`. */
export function changeLines(before: unknown, body: Obj): string[] {
  return Object.keys(body).map((k) => `${k}: ${show(before === null ? undefined : fieldValue(before, k))} -> ${show(body[k])}`);
}

/** The before / after of just the fields sent, for the audit row. */
export function fieldChanges(before: unknown, after: unknown, body: Obj): { field: string; from: unknown; to: unknown }[] {
  return Object.keys(body).map((k) => ({ field: k, from: before === null ? null : fieldValue(before, k) ?? null, to: after === null ? null : fieldValue(after, k) ?? null }));
}

const cap = (v: unknown, n: number): unknown => {
  const s = JSON.stringify(v ?? null);
  return s.length <= n ? v ?? null : { truncated: true, chars: s.length, head: s.slice(0, n) };
};

export type RouteWriteRequest = {
  method: string;
  path: string;
  body: unknown;
  company: string | null;
  beforePath: string | null;
  title: string | null;
};

export type RouteWriteDeps = {
  user: AuthUser;
  read(path: string, company: string | null): Promise<DocRead>;
  switches(): Promise<{ master: boolean; modules: ModuleSwitches }>;
  createPending(payload: Obj, summary: string, ttlMs: number): Promise<string>;
  finish(id: string, outcome: "done" | "failed" | "escalated", note: string): Promise<void>;
  write(actionId: string, method: string, path: string, body: unknown, company: string | null): Promise<{ status: number; body: unknown }>;
  audit(e: AuditInput): Promise<void>;
  now(): number;
};

const NEXT = "Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes.";

/**
 * propose_change and every named wrapper: match the catalog, refuse never / unknown keys / switch off /
 * missing permission, read the document AS THE PERSON (the company-scope check for an update; a create
 * takes its company from the session), store the call and return the summary. Writes nothing.
 */
export async function proposeRouteChange(deps: RouteWriteDeps, req: RouteWriteRequest): Promise<RouteOut> {
  const method = req.method.toUpperCase();
  const path = req.path.split("?")[0].replace(/\/+$/, "");
  const target = `propose ${method} ${path}`.slice(0, 200);
  if (!WRITE_METHODS.includes(method)) return fail("method is POST, PUT, PATCH or DELETE. Reads go through erp_get.", 400, "bad method", target);
  if (!path.startsWith("/api/")) return fail("path is the ERP API path, e.g. /api/scm/mfg-sales-orders/HC-SO-2612-001.", 400, "bad path", target);
  const hit = matchRoute(method, path);
  if (!hit) return fail(`${method} ${path} is not an ERP write route. Find the route with list_endpoints or a named propose_* tool.`, 404, "unknown route", target);
  const { route, params } = hit;
  if (route.tier === "never") return fail(`The AI may never do this: ${route.reason}. Do it in the ERP yourself.`, 403, "never tier", target);
  const sw = await deps.switches();
  const off = switchRefusal(route, sw.master, sw.modules);
  if (off) return fail(off, 403, "switched off", target);
  const bad = bodyRefusal(route, req.body);
  if (bad) return fail(bad, 400, "body refused", target);
  const gate = gatesPass(deps.user, route.gates, method);
  if (!gate.ok) return fail(`Not available to your role: this change needs ${gate.gate} in the ERP.`, 403, "no permission", target);

  const body = obj(req.body);
  const beforePath = req.beforePath ?? beforePathFor(route, params);
  const hasParams = Object.keys(params).length > 0;
  let before: unknown = null;
  if (hasParams) {
    if (!beforePath) return fail(`This route has no page the AI can read first, so it cannot check the record is yours to change (${route.method} ${route.path}). Do it in the ERP.`, 409, "no before-reader", target);
    const r = await deps.read(beforePath, req.company);
    if (!r.ok) {
      const why = r.status === 404 ? "it does not exist in this company, or it is not in your scope" : r.status === 401 || r.status === 403 ? "you may not open it" : r.message;
      return fail(`Not proposed: the record could not be read as you (${why}). Pass company HOUZS or 2990 if it belongs to the other company.`, r.status, `before-read ${r.status}`, target);
    }
    before = r.value;
  }
  const now = deps.now();
  const expiresAt = now + PENDING_TTL_MS;
  const lines = [
    req.title ?? `${method} ${path}`,
    `Company: ${req.company ?? "your current company"}${hasParams ? "" : " (a new record is created in this company)"}`,
    `Module: ${route.module}; risk: ${route.tier}${route.tier === "high" ? ` (${route.reason}): it needs a SECOND confirm` : ""}`,
    ...(Object.keys(body).length ? ["Changes:", ...changeLines(hasParams ? before : null, body).map((l) => `- ${l}`)] : [method === "DELETE" ? "Deletes this record." : "No fields: the action itself."]),
  ];
  const summary = lines.join("\n");
  const logLine = `${method} ${path}`.slice(0, 200);
  const payload: Obj = { company: req.company, method, path, body, beforePath: beforePath ?? null, before: cap(before, 20_000), tier: route.tier, module: route.module, routeKey: `${route.method} ${route.path}`, stage: "first", expiresAt, summary };
  const confirmationId = await deps.createPending(payload, logLine, PENDING_TTL_MS);
  return { text: JSON.stringify({ confirmationId, expiresInMinutes: PENDING_TTL_MS / 60_000, tier: route.tier, summary, next: NEXT }), isError: false, status: 200, note: "", target: `propose ${logLine}`.slice(0, 200) };
}

/** The ERP's answer to a confirmed route write, in one sentence. */
export function routeOutcomeText(status: number, body: unknown): { ok: boolean; text: string } {
  const b = obj(body);
  const err = typeof b.error === "string" ? b.error : "";
  const msg = typeof b.message === "string" ? b.message : typeof b.reason === "string" ? b.reason : "";
  const detail = [err, msg].filter(Boolean).join(": ");
  if (status >= 500) return { ok: false, text: `Not done. ${TOOL_FAILED}` };
  if (status >= 200 && status < 300 && b.ok !== false) return { ok: true, text: "Done: the ERP saved the change under your name. It shows in the record's history." };
  if (status >= 200 && status < 300) return { ok: false, text: `Not done: the ERP refused (${detail || "no reason given"}).` };
  if (status === 404) return { ok: false, text: `Not done: the ERP could not find it, or it is not in your scope${detail ? ` (${detail})` : ""}.` };
  if (status === 401 || status === 403) return { ok: false, text: `Not done: the ERP says you may not do this${detail ? ` (${detail})` : ""}.` };
  if (status === 409 || status === 428) return { ok: false, text: `Not done: the record changed or is locked (${detail || `HTTP ${status}`}). Read it again and propose again.` };
  return { ok: false, text: `Not done: the ERP answered ${status}${detail ? ` (${detail})` : ""}.` };
}

/**
 * confirm_action for a route write. High tier: the first confirm stores a second code and runs nothing.
 * Otherwise: switches again, the ONE armed call as the person, the re-read, and one audit row (actor = the
 * person, via ai-connector, confirmationId, before and after).
 */
export async function confirmRouteAction(deps: RouteWriteDeps, row: PendingAction, clientId: string): Promise<RouteOut> {
  const p = row.payload;
  const method = String(p.method ?? "");
  const path = String(p.path ?? "");
  const company = typeof p.company === "string" ? p.company : null;
  const target = `confirm ${row.summary}`.slice(0, 200);
  const hit = matchRoute(method, path);
  if (!hit || hit.route.tier === "never") {
    await deps.finish(row.id, "failed", "route not writable");
    return fail("That change cannot be done through the AI.", 400, "route not writable", target);
  }
  const route = hit.route;
  const sw = await deps.switches();
  const off = switchRefusal(route, sw.master, sw.modules);
  if (off) {
    await deps.finish(row.id, "failed", "switched off");
    return fail(off, 403, "switched off", target);
  }
  const now = deps.now();
  const expiresAt = Number(p.expiresAt) || now;
  if (route.tier === "high" && p.stage !== "second") {
    const left = expiresAt - now;
    if (left <= 0) {
      await deps.finish(row.id, "failed", "expired");
      return fail("That confirmation has expired (10 minutes). Propose it again.", 410, "expired", target);
    }
    const second = await deps.createPending({ ...p, stage: "second", firstId: row.id }, row.summary, left);
    await deps.finish(row.id, "escalated", `second code ${second}`);
    return {
      text: JSON.stringify({
        highRisk: true,
        confirmationId: second,
        summary: `This is high-risk (${route.reason || "high tier"}):\n${String(p.summary ?? row.summary)}`,
        next: "Tell the person this is high-risk and show the summary again. Only if they confirm AGAIN, call confirm_action with this new confirmationId (same 10 minutes).",
      }),
      isError: false,
      status: 200,
      note: "second confirm needed",
      target,
    };
  }
  const gate = gatesPass(deps.user, route.gates, method);
  if (!gate.ok) {
    await deps.finish(row.id, "failed", "no permission");
    return fail(`Not done: this change needs ${gate.gate} in the ERP.`, 403, "no permission", target);
  }
  const body = obj(p.body);
  const res = await deps.write(row.id, method, path, body, company);
  const out = routeOutcomeText(res.status, res.body);
  await deps.finish(row.id, out.ok ? "done" : "failed", out.ok ? `HTTP ${res.status}` : out.text);
  if (!out.ok) return { text: out.text, isError: true, status: res.status, note: out.text.slice(0, 120), target };

  const beforePath = typeof p.beforePath === "string" ? p.beforePath : null;
  let after: unknown = res.body;
  if (beforePath && method !== "DELETE") {
    const r = await deps.read(beforePath, company);
    after = r.ok ? r.value : { unreadable: r.status };
  } else if (method === "DELETE") after = null;
  const before = p.before ?? null;
  await deps.audit({
    action: "ai_connector.write",
    entityType: route.module,
    entityId: path.slice(0, 200),
    summary: `Through the AI Connector (confirmed by the person): ${row.summary}`.slice(0, 500),
    meta: {
      via: AI_CONNECTOR_VIA,
      confirmationId: row.id,
      firstConfirmationId: typeof p.firstId === "string" ? p.firstId : null,
      clientId,
      method,
      path,
      route: `${route.method} ${route.path}`,
      tier: route.tier,
      company,
      status: res.status,
      changes: fieldChanges(before, after, body),
      before: cap(before, 20_000),
      after: cap(after, 20_000),
    },
    actorId: deps.user.id,
    actorEmail: deps.user.email,
  });
  return { text: out.text, isError: false, status: res.status, note: "", target };
}

/** Is this pending row a route write? */
export const isRouteRow = (row: PendingAction): boolean => row.kind === ROUTE_ACTION_KIND;
