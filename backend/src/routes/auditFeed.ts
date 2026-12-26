import { Hono } from "hono";
import type { Context } from "hono";
import type { Env } from "../types";
import type { AuthUser } from "../services/auth";
import { ENTITY_MODULES, entityModuleOf, EVENT_MODULES, eventModuleOf, HIDDEN_VALUE, mayReadAudit, NEVER_SHOWN_KEY, SALES_ORDER_MODULE, scrubShown, stripNeverShown, type AuditModule, type AuditViewer } from "../services/audit-modules";
import { moneyKeyHidden, redactMoney, redactSecrets, SECRET_KEY, type MoneySight } from "../services/mcp-access";
import { isSuperAdmin } from "../services/mcp-approval-oversight";
import { hasPermission } from "../services/permissions";
import { ownEventSql, ownTrailSql, seesAllHistory, trailOwnerOf } from "../services/own-history";
import { scmAreaReadable } from "../scm/middleware/area-guard";
import { activeCompanyId, allowedCompanyIds } from "../scm/lib/companyScope";
import { classifyAuditAuthor } from "../scm/shared/audit-author";
import { moneySightOf } from "./mcp";

type HonoEnv = { Bindings: Env };
type Obj = Record<string, unknown>;

/** One change in the whole-system feed, as this person may see it. */
export type FeedItem = {
  id: string;
  at: string;
  who: string;
  author: "person" | "machine";
  module: string;
  kind: string;
  doc: string;
  action: string;
  summary: string;
  fields: { field: string; from: string; to: string }[];
};

/** Default and longest look-back, in hours. */
export const FEED_HOURS = { default: 24, max: 24 * 30 } as const;
const PER_SOURCE = 500;
/** The most changes one answer carries (default 100). */
export const FEED_LIMIT = { default: 100, max: 300 } as const;

const s = (v: unknown): string => (v === undefined || v === null ? "" : v instanceof Date ? v.toISOString() : String(v));
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const parsed = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return null;
  }
};

/** The read checks for one person, with the ERP's own predicates. */
export function viewerOf(u: AuthUser): AuditViewer {
  const has = (p: string) => hasPermission(u.permissions_set, p);
  return { superAdmin: isSuperAdmin(u), has, hrRead: has("hr.employees.read") || has("hr.employees.manage"), pay: moneySightOf(u).pay, scmReadable: (a) => scmAreaReadable(u, a) };
}

const SENSITIVE_TEXT = /(bank|account\s*no|acc(ount)?\s*number|\bic\b|nric|mykad|passport|\bpin\b|password|secret|token|salary|wage|payslip|commission|RM\s?-?\d)/i;

function shown(v: unknown, sight: MoneySight): string {
  if (v === undefined) return "";
  if (v === null || v === "") return "(empty)";
  if (typeof v === "object") {
    const a = stripNeverShown(v).value;
    const b = redactSecrets(a).value;
    return JSON.stringify(redactMoney(b, sight).value);
  }
  return scrubShown(String(v)).slice(0, 500);
}

/** A change's fields as this person may see them: never-shown and secret fields left out, money they may not read hidden. */
export function cleanFields(raw: { field: string; from: unknown; to: unknown }[], sight: MoneySight): FeedItem["fields"] {
  const out: FeedItem["fields"] = [];
  for (const f of raw) {
    const k = f.field.replace(/\s+/g, "_");
    if (!k || NEVER_SHOWN_KEY.test(k) || SECRET_KEY.test(k)) continue;
    if (moneyKeyHidden(k, sight)) out.push({ field: f.field, from: HIDDEN_VALUE, to: HIDDEN_VALUE });
    else out.push({ field: f.field, from: shown(f.from, sight), to: shown(f.to, sight) });
  }
  return out.slice(0, 40);
}

/** A free-text summary is shown only when it names nothing sensitive; otherwise the action stands in. */
export function cleanSummary(summary: string, sight: MoneySight, superAdmin: boolean): string {
  const t = summary.slice(0, 300);
  if (!t) return "";
  if (superAdmin && sight.pay && sight.finance) return /(bank|\bic\b|nric|mykad|passport|\bpin\b|password|secret|token)/i.test(t) ? "" : t;
  return SENSITIVE_TEXT.test(t) ? "" : t;
}

function scmFields(raw: unknown): { field: string; from: unknown; to: unknown }[] {
  const a = parsed(raw);
  if (!Array.isArray(a)) return [];
  return a.map((f) => obj(f)).map((f) => ({ field: s(f.field), from: f.from ?? null, to: f.to ?? null })).filter((f) => f.field);
}

function eventFields(meta: unknown): { field: string; from: unknown; to: unknown }[] {
  const m = obj(parsed(meta));
  const ch = m.changes;
  if (ch && typeof ch === "object" && !Array.isArray(ch))
    return Object.entries(ch as Obj).map(([field, v]) => {
      const p: Obj = Array.isArray(v) ? { before: v[0], after: v[1] } : obj(v);
      return { field, from: p.before ?? p.from ?? null, to: p.after ?? p.to ?? null };
    });
  const before = obj(m.before);
  const after = obj(m.after);
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).map((field) => ({ field, from: before[field] ?? null, to: after[field] ?? null }));
}

function companyClause(c: Context<HonoEnv>): { sql: string; binds: unknown[] } | null {
  const active = activeCompanyId(c);
  if (active != null) return { sql: " AND company_id = ?", binds: [active] };
  const allowed = allowedCompanyIds(c);
  if (allowed === undefined) return { sql: "", binds: [] };
  if (allowed.length === 0) return null;
  return { sql: ` AND company_id IN (${allowed.map(() => "?").join(", ")})`, binds: allowed };
}

const inList = (n: number) => Array.from({ length: n }, () => "?").join(", ");

/** The change feed (audit_events, scm.entity_audit_log, scm.mfg_so_audit_log) through this person's module reads; own changes only unless Super Admin. */
export async function readFeed(c: Context<HonoEnv>, opts: { hours: number; module: string; q: string; people: boolean; limit: number }): Promise<{ items: FeedItem[]; modules: string[]; since: string }> {
  const u = c.get("user") as AuthUser;
  const v = viewerOf(u);
  const sight = moneySightOf(u);
  const db = c.env.DB;
  const since = new Date(Date.now() - opts.hours * 3600_000).toISOString();
  const all = seesAllHistory(u);
  const items: FeedItem[] = [];
  const modules = new Set<string>();
  const wants = (m: AuditModule) => mayReadAudit(m, v) && (modules.add(m.module), !opts.module || opts.module === m.module);

  const eventTypes = EVENT_TYPES.filter((t) => wants(eventModuleOf(t)));
  const securityOk = v.superAdmin && (!opts.module || opts.module === "security");
  if (v.superAdmin) modules.add("security");
  if (eventTypes.length || securityOk) {
    const where = securityOk ? (opts.module === "security" ? `(a.entity_type IS NULL OR a.entity_type NOT IN (${inList(EVENT_TYPES.length)}))` : "TRUE") : `a.entity_type IN (${inList(eventTypes.length)})`;
    const binds: unknown[] = securityOk ? (opts.module === "security" ? [...EVENT_TYPES] : []) : [...eventTypes];
    const mine = all ? "" : ` AND ${ownEventSql("a.")}`;
    if (!all) binds.push(u.id);
    const r = await db
      .prepare(`SELECT a.id, a.created_at, a.actor_id, u.name AS actor_name, a.action, a.entity_type, a.entity_id, a.summary, a.meta FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id WHERE a.created_at > ? AND ${where}${mine} ORDER BY a.created_at DESC LIMIT ${PER_SOURCE}`)
      .bind(since, ...binds)
      .all<Obj>();
    for (const row of r.results) {
      const m = eventModuleOf(s(row.entity_type));
      if (!mayReadAudit(m, v)) continue;
      items.push({
        id: `ae:${s(row.id)}`,
        at: s(row.created_at),
        who: s(row.actor_name) || (row.actor_id == null ? "System" : `#${s(row.actor_id)}`),
        author: row.actor_id == null ? "machine" : "person",
        module: m.module,
        kind: s(row.entity_type),
        doc: s(row.entity_id).slice(0, 80),
        action: s(row.action),
        summary: cleanSummary(s(row.summary), sight, v.superAdmin),
        fields: cleanFields(eventFields(row.meta), sight),
      });
    }
  }

  const scope = companyClause(c);
  const entityTypes = ENTITY_TYPES_SEEN.filter((t) => wants(entityModuleOf(t)));
  const own = all || !scope || !(entityTypes.length || wants(SALES_ORDER_MODULE)) ? { sql: "", binds: [] } : ownTrailSql(await trailOwnerOf(db, u));
  if (scope && entityTypes.length) {
    // company-scope: scope.sql from companyClause (active company, else the granted list; none granted = no read)
    const r = await db
      .prepare(`SELECT id, entity_type, entity_id, entity_doc_no, action, actor_name_snapshot, field_changes, status_snapshot, created_at FROM scm.entity_audit_log WHERE created_at > ? AND entity_type IN (${inList(entityTypes.length)})${scope.sql}${own.sql} ORDER BY created_at DESC LIMIT ${PER_SOURCE}`)
      .bind(since, ...entityTypes, ...scope.binds, ...own.binds)
      .all<Obj>();
    for (const row of r.results) {
      const m = entityModuleOf(s(row.entity_type));
      if (!mayReadAudit(m, v)) continue;
      items.push({
        id: `el:${s(row.id)}`,
        at: s(row.created_at),
        who: s(row.actor_name_snapshot) || "System",
        author: classifyAuditAuthor({ actor_name_snapshot: s(row.actor_name_snapshot) }),
        module: m.module,
        kind: s(row.entity_type),
        doc: s(row.entity_doc_no) || s(row.entity_id),
        action: s(row.action),
        summary: s(row.status_snapshot) ? `Status: ${s(row.status_snapshot)}` : "",
        fields: cleanFields(scmFields(row.field_changes), sight),
      });
    }
  }
  const so = SALES_ORDER_MODULE;
  if (scope && wants(so)) {
    // company-scope: scope.sql from companyClause (active company, else the granted list; none granted = no read)
    const r = await db
      .prepare(`SELECT id, so_doc_no, action, actor_name_snapshot, field_changes, status_snapshot, created_at FROM scm.mfg_so_audit_log WHERE created_at > ?${scope.sql}${own.sql} ORDER BY created_at DESC LIMIT ${PER_SOURCE}`)
      .bind(since, ...scope.binds, ...own.binds)
      .all<Obj>();
    for (const row of r.results)
      items.push({
        id: `so:${s(row.id)}`,
        at: s(row.created_at),
        who: s(row.actor_name_snapshot) || "System",
        author: classifyAuditAuthor({ actor_name_snapshot: s(row.actor_name_snapshot) }),
        module: so.module,
        kind: "SALES_ORDER",
        doc: s(row.so_doc_no),
        action: s(row.action),
        summary: s(row.status_snapshot) ? `Status: ${s(row.status_snapshot)}` : "",
        fields: cleanFields(scmFields(row.field_changes), sight),
      });
  }

  const q = opts.q.toLowerCase();
  const kept = items
    .filter((i) => (!opts.people || i.author === "person") && (!q || `${i.doc} ${i.who} ${i.summary} ${i.action} ${i.kind}`.toLowerCase().includes(q)))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, Math.min(Math.max(1, opts.limit), FEED_LIMIT.max));
  return { items: kept, modules: [...modules].sort(), since };
}

const EVENT_TYPES = Object.keys(EVENT_MODULES);
const ENTITY_TYPES_SEEN = [...ENTITY_MODULES.keys()];

/** GET /api/audit-feed: who changed what (own changes only unless Super Admin), through the person's own module reads. Read-only. */
export const auditFeedRoutes = new Hono<HonoEnv>();

auditFeedRoutes.get("/", async (c) => {
  const h = Number(c.req.query("hours"));
  const hours = Number.isFinite(h) && h > 0 ? Math.min(Math.floor(h), FEED_HOURS.max) : FEED_HOURS.default;
  const module = (c.req.query("module") ?? "").trim().slice(0, 40);
  const q = (c.req.query("q") ?? "").trim().slice(0, 60);
  const people = c.req.query("author") !== "all";
  const l = Number(c.req.query("limit"));
  const limit = Number.isFinite(l) && l > 0 ? Math.min(Math.floor(l), FEED_LIMIT.max) : FEED_LIMIT.default;
  const r = await readFeed(c, { hours, module, q, people, limit });
  return c.json({ window: { since: r.since, hours }, modules: r.modules, items: r.items, own_only: !seesAllHistory(c.get("user") as AuthUser) });
});
