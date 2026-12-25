import { gateWords } from "./mcp-gate-words";
import { chatCard } from "./mcp-chat-card";
import { recordLabel } from "./mcp-headline";
import { actionTitle } from "./mcp-action-titles";
import { alsoHappens } from "./mcp-also-happens";
import { moduleText, plainText } from "../../../shared/src/lib/ai-approval-words";
import { OUTCOME_UNKNOWN, PARTLY_BUT, cutKeepingNumbers, PLEASE_CHECK, isUnknownOutcome, newNumbers, newNumbersText, noAnswerIsUnknown, savedPart, unknownStatus } from "./mcp-outcome";
import { stuckLockNote, writeHoldingTheLock } from "./mcp-so-lease";
import { currentPath, identityKeys, readRecord } from "./mcp-current-value";
import { listChanges, type ListRule } from "./mcp-list-diff";
import { WRITE_METHODS } from "../middleware/idempotency";
import type { AuthUser } from "./auth";
import type { AuditInput } from "./audit";
import { AI_CONNECTOR_VIA } from "./audit-session";
import { hasPermission } from "./permissions";
import { hasScmUmbrella } from "./scmUmbrella";
import { meetsLevel, type AccessLevel } from "./pageAccess";
import { salesJdDenial, salesJdWriteDenial } from "./salesJdAccess";
import { moneyWriteDenial } from "./positionPolicy";
import { ambiguousTier, beforePathFor, deadEnd, DELETE_REASON, fillRelay, isDeleteAction, matchRoute, openedRemoval, RELAY_STANDIN, relayToken, routeClosed, sendsFor, WRITE_CATALOG, type CatalogRoute, type RouteGate, type RouteSend } from "./mcp-route-catalog";
import { relayLine, relayParam, relayRouteRefusal } from "./mcp-relay";
import { inNames, isPersonKey, namePeople, type Names } from "./mcp-people";
import { removalCard } from "./mcp-route-removal";
import type { TwinRead, ModuleSwitches, PendingAction } from "./mcp-store";
import type { DocRead } from "./mcp-get-document";
import { recordRead, reviewRoute } from "./mcp-route-reviews";
import { spaced } from "./mcp-safe-text";
import { show, shownText } from "./mcp-shown";
import { decidesRecord, decisionCard } from "./mcp-route-decision";

export { show };
import { bankRefusal, companyAccountError, settingsRefusal } from "./mcp-write-fences";
import { PENDING_TTL_MS } from "./mcp-actions";
import { fmtDateTime } from "../scm/shared/format";
import { isBulkPayload, runBulkChange } from "./mcp-bulk";
import type { BulkRun } from "./mcp-bulk-store";
import { confirmUpload, isUploadRow } from "./mcp-uploads";
import type { UploadSpec, UploadTarget } from "./mcp-upload-targets";
import { scmAreaEnforced } from "./scmAreaEnforced";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});

/** The module switches the admin page lists, in catalog order. */
export const WRITE_MODULES: readonly string[] = [...new Set(WRITE_CATALOG.filter((r) => !routeClosed(r)).map((r) => r.module))].sort();

/** The pending-action kind of a catalogued route write. */
export const ROUTE_ACTION_KIND = "route";

export { sendsFor };

/** `created` is what the ERP answered for a write that OPENS a record: a later step of the same job needs the id it gave (owner 2026-12-24). */
export type RouteOut = { text: string; isError: boolean; status: number; note: string; target: string; more?: boolean; created?: unknown; partial?: boolean };

const fail = (text: string, status: number, note: string, target: string): RouteOut => ({ text, isError: true, status, note, target });

/** Why the switches refuse this route right now, or null. The master switch, the module switch and, for high tier, the module's high-risk switch. */
export function switchRefusal(route: CatalogRoute, master: boolean, mods: ModuleSwitches, call: CallTier = route): string | null {
  if (!master) return "AI actions are switched off by your admin.";
  const sw = Object.prototype.hasOwnProperty.call(mods, route.module) ? mods[route.module] : { on: false, high: false };
  if (!sw.on) return `Changes in ${moduleText(route.module)} through the AI are switched off by your admin.`;
  if (call.tier === "high" && !sw.high) return `High-risk changes in ${moduleText(route.module)} (cancel, money or access) through the AI are switched off by your admin.`;
  return null;
}

function scmAreaWritable(user: AuthUser, g: RouteGate, method: string): boolean | null {
  const area = g.args[0] ?? "";
  if (salesJdDenial(user, area) || salesJdWriteDenial(user, area, method) || moneyWriteDenial(user, area, method)) return false;
  if (!scmAreaEnforced(user, area)) return true;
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
    if (pass === false) return { ok: false, gate: gateWords(g) };
  }
  return { ok: true };
}

const COMPANY_KEYS = new Set(["companyId", "company_id", "companyCode", "company_code", "companies", "companyIds", "company_ids"]);
const CREDENTIAL_KEY = /(password|passcode|passwd|^pin$|_pin$|pin_?code|secret|token|api_?key|otp|totp)/i;
const ACCESS_GRANT_KEY_ANY_MODULE = /^(role|role_?id|roleId|roles|permissions?|page_?access|pageAccess|is_?admin|isAdmin|capabilities|capability|required_?perm|requiredPerm|role_?label|roleLabel)$/i;
const ADMIN_ACCESS_KEY = /^(status|email)$/i;
const DELETE_UNDER_ANOTHER_NAME_FLAG = /^(is_?)?(trash|trashed|delete|deleted|remove|removed|archive|archived|hide|hidden)$/i;
const BINARY_KEY = /base64|b64|^signature/i;
const DATA_URI = /^\s*data:|;base64,/i;
const BARE_BASE64 = /^[A-Za-z0-9+/]{200,}={0,2}$/;
const fileLike = (v: string): boolean => DATA_URI.test(v) || (BARE_BASE64.test(v) && /[A-Z]/.test(v) && /[a-z]/.test(v) && /[0-9+/]/.test(v));
const OUTSIDE_LINK_KEY = /(^|_)(url|uri|link|href)$|[a-z](Url|Uri|Link|Href)$|webhook|callback|endpoint|website/i;
const COUNTERPARTY_KEY = /^(supplier|creditor)_?id$/i;
const DECISION_PATH = /\/([a-z]+-)*(approve|reject)(-[a-z]+)*(\/|$)|\{[^}]*(approve|reject)[^}]*\}/;
const DECISION_BODY = ["reason", "note", "notes", "remark", "remarks", "comment", "comments"];
const DECISION_BODY_ALSO: Record<string, string[]> = { "/api/assr/:id/approve": ["ncr_category", "quality_review_passed"], "/api/scm/mrp/transfer-suggestions/approve": ["moves", "sofaSets", "transferDate"] };
const DEACTIVATE_KEY = /^(is_?)?(active|enabled)$/i;
const LIST_REVIEWS: ReadonlySet<string> = new Set(["role", "role-page-access", "user-brands", "user-companies", "pos-event"]);
const DELETE_STAMP = /^(trashed|deleted|removed|archived|hidden)_?at$/i;
const RECIPIENT_KEY_NEVER_THROUGH_AI = /(email_?for|for_?survey|survey_?email|customer_?email|recipient|send_?to|reply_?to|whatsapp|^from_?address$|^cc$|^bcc$)/i;
const NOTIFY_KEY = /notify/i;
const TO_OR_FROM = /^(to|from)$/i;
const CONTACT_KEY_HIGH = /(email|phone|mobile|contact|^tel$|_tel$)/i;
const MONEY_WORD_ANYWHERE = /(fee|price|amount|cost|total|discount|sst|tax|deposit|salary|bonus|commission|allowance|penalty|billed|charge|pct|percent|margin|markup|multiplier|delta|tier)/i;
const MONEY_SEGMENT = /^(rate|rates|sen|bps|gp|commission|allowance)$/;
const STATUS_WORD_ANYWHERE = /(status|stage|outcome|review_?passed|decision|verdict|approved|rejected|cancel)/i;
const STATUS_KEY_EXACT = /^action$/i;

const segmentsOf = (key: string): string[] => key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const moneyKey = (k: string): boolean => MONEY_WORD_ANYWHERE.test(k) || segmentsOf(k).some((s) => MONEY_SEGMENT.test(s));
const statusKey = (k: string): boolean => STATUS_WORD_ANYWHERE.test(k) || STATUS_KEY_EXACT.test(k);
const wide = (v: string): string => v.normalize("NFKC");
const looksLikeAddress = (v: unknown): boolean => {
  if (Array.isArray(v)) return v.some(looksLikeAddress);
  if (typeof v !== "string") return false;
  const t = wide(v).trim();
  return t.includes("@") || (/^\+?[\d\s().-]+$/.test(t) && t.replace(/\D/g, "").length >= 9);
};
const internalUserIds = (v: unknown): boolean => v === null || (Array.isArray(v) ? v.every((x) => Number.isInteger(x) && (x as number) > 0) : Number.isInteger(v) && (v as number) > 0);
const recipientKey = (route: CatalogRoute) => (k: string, v: unknown): boolean =>
  RECIPIENT_KEY_NEVER_THROUGH_AI.test(k) || (NOTIFY_KEY.test(k) && !internalUserIds(v)) || (TO_OR_FROM.test(k) && (!route.toFrom || looksLikeAddress(v)));
const ACCESS_FIELD = /^(assigned_?user_?id|assignedUserId|user_?ids?|userIds|department_?ids?|departmentIds|departments|scope|scope_?level|scopeLevel)$/i;

export const MAX_BODY_DEPTH = 8;
const TOO_DEEP = "(nested too deep)";

function walkKeysAtAnyDepth(v: unknown, visit: (key: string, value: unknown, at: string) => void, at = "", depth = 0): void {
  if (v === null || typeof v !== "object") return;
  if (depth >= MAX_BODY_DEPTH) {
    visit(TOO_DEEP, v, at);
    return;
  }
  if (Array.isArray(v)) {
    v.forEach((x, i) => walkKeysAtAnyDepth(x, visit, `${at}[${i}]`, depth + 1));
    return;
  }
  for (const [raw, x] of Object.entries(v as Obj)) {
    const k = wide(raw);
    const here = at ? `${at}.${raw}` : raw;
    visit(k, x, here);
    walkKeysAtAnyDepth(x, visit, here, depth + 1);
  }
}

function firstKey(body: unknown, test: (key: string, value: unknown) => boolean): string | null {
  let hit: string | null = null;
  walkKeysAtAnyDepth(body, (k, v, at) => {
    if (hit === null && k !== TOO_DEEP && test(k, v)) hit = at;
  });
  return hit;
}

function firstString(v: unknown, test: (s: string) => boolean, at = ""): string | null {
  if (typeof v === "string") return test(v) ? at || "body" : null;
  if (v === null || typeof v !== "object") return null;
  const entries: Array<[string, unknown]> = Array.isArray(v) ? v.map((x, i) => [`${at}[${i}]`, x]) : Object.entries(v as Obj).map(([k, x]) => [at ? `${at}.${k}` : k, x]);
  for (const [here, x] of entries) {
    const hit = firstString(x, test, here);
    if (hit) return hit;
  }
  return null;
}

function tooDeep(body: unknown): string | null {
  let hit: string | null = null;
  walkKeysAtAnyDepth(body, (k, _v, at) => {
    if (hit === null && k === TOO_DEEP) hit = at || "body";
  });
  return hit;
}

export type CallTier = { tier: CatalogRoute["tier"]; reason: string };

/** The tier of this one call: the route's, raised to high when any key at any depth names money, a status or decision, a contact, or who sees what. */
export function tierFor(route: CatalogRoute, body: unknown): CallTier {
  if (route.tier === "never") return { tier: route.tier, reason: route.reason };
  const sends = sendsFor(route, body);
  if (sends.length) return { tier: "high", reason: `it also sends ${sends.map((x) => `${x.what} by ${x.channel}`).join(" and ")} to the party on file` };
  if (route.tier !== "normal") return { tier: route.tier, reason: route.reason || (isDeleteAction(route.method, route.path) ? "it takes something away" : "opened by your owner, always with your own Approve") };
  const off = firstKey(body, (k, v) => DEACTIVATE_KEY.test(k) && (v === false || v === null || v === 0 || (typeof v === "string" && /^\s*(false|0|no|off)\s*$/i.test(v))));
  if (off) return { tier: "high", reason: `deactivates the record (${off})` };
  const party = firstKey(body, (k) => COUNTERPARTY_KEY.test(k));
  if (party) return { tier: "high", reason: `the supplier (${party})` };
  const money = firstKey(body, moneyKey);
  if (money) return { tier: "high", reason: `money (${money})` };
  const decision = firstKey(body, statusKey);
  if (decision) return { tier: "high", reason: `a status, stage or decision (${decision})` };
  const contact = firstKey(body, (k) => CONTACT_KEY_HIGH.test(k));
  if (contact) return { tier: "high", reason: `a customer's contact (${contact})` };
  const access = firstKey(body, (k) => ACCESS_FIELD.test(k));
  if (access) return { tier: "high", reason: `who sees what (${access})` };
  return { tier: "normal", reason: route.reason };
}


export type Recipient = { channel: string; what: string; name: string; address: string };

function atPath(doc: unknown, path: string): unknown {
  let cur: unknown = doc;
  for (const part of path.split(".")) cur = obj(cur)[part];
  return cur;
}

const listed = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(listed) : typeof v === "string" && v.trim() ? [v.trim()] : []);

/** Who this call will also message, read from the record (and the record it points at) as the person. */
export async function recipientsOf(deps: Pick<RouteWriteDeps, "read">, route: CatalogRoute, body: unknown, before: unknown, company: string | null): Promise<{ ok: true; list: Recipient[] } | { ok: false; why: string }> {
  const list: Recipient[] = [];
  for (const x of sendsFor(route, body)) {
    let doc = before;
    if (x.read) {
      const fields = [...x.read.matchAll(/\{([^}]+)\}/g)].map((m) => atPath(before, m[1]));
      const path = x.read.replace(/\{([^}]+)\}/g, (_m, f: string) => encodeURIComponent(String(atPath(before, f) ?? "")));
      if (fields.some((v) => typeof v !== "string" && typeof v !== "number")) return { ok: false, why: `the record that says who gets ${x.what} could not be found` };
      const r = await deps.read(path, company);
      if (!r.ok) return { ok: false, why: `the record that says who gets ${x.what} could not be read as you (HTTP ${r.status})` };
      doc = r.value;
    }
    const name = listed(atPath(doc, x.name)).join(", ");
    const address = x.address.flatMap((a) => listed(atPath(doc, a))).join(", ");
    list.push({ channel: x.channel, what: x.what, name, address });
  }
  return { ok: true, list };
}

const recipientLine = (r: Recipient): string =>
  r.address ? `This will also ${r.channel === "email" ? "email" : "WhatsApp"} ${r.what} to ${show(r.name || "(no name on file)")} at ${show(r.address)} (on file).` : `${r.what}: no ${r.channel === "email" ? "email address" : "phone"} on file, so nothing is sent.`;

type ListCheck = string | { from: string; id?: string; match: Record<string, string>; atLeast?: boolean; every?: string[] };

const sameText = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "number" ? String(v) : String(v).trim().toUpperCase());

function entryKey(v: unknown, match: Record<string, string> | null, side: "body" | "before"): string {
  const o = obj(v);
  if (match) return Object.entries(match).map(([bodyField, beforeField]) => sameText(o[side === "body" ? bodyField : beforeField])).join("|");
  for (const k of ["id", "code", "key"]) if (typeof o[k] === "string" || typeof o[k] === "number") return `${k}:${String(o[k])}`;
  return JSON.stringify(v);
}

function listsIn(v: unknown, at: string, out: Array<{ at: string; list: unknown[] }>): void {
  if (Array.isArray(v)) {
    out.push({ at, list: v });
    v.forEach((x, i) => listsIn(x, `${at}[${i}]`, out));
    return;
  }
  for (const [k, x] of Object.entries(obj(v))) listsIn(x, at ? `${at}.${k}` : k, out);
}

function listAt(before: unknown, from: string, params: Record<string, string>): unknown {
  const m = /^([A-Za-z_]+)\[:([A-Za-z_]+)\]\.([A-Za-z_]+)$/.exec(from);
  if (!m) return fieldValue(before, from);
  const rows = fieldValue(before, m[1]);
  const row = Array.isArray(rows) ? rows.find((r) => String(obj(r).id) === params[m[2]]) : undefined;
  return row === undefined ? undefined : fieldValue(row, m[3]) ?? [];
}

function keptKeyChanged(route: CatalogRoute, before: unknown, body: unknown): string | null {
  const keep = route.keepAsBefore;
  if (!keep) return null;
  const was = before && typeof before === "object" && !Array.isArray(before) ? (before as Record<string, unknown>) : null;
  const sent = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  for (const [key, col] of Object.entries(keep)) {
    if (!was || !(col in was)) return `Not proposed: ${key} must stay as it is, and the record could not be read to check it. Do it in the ERP.`;
    if (String(sent[key] ?? "") !== String(was[col] ?? "")) return `Through the AI ${key} must stay as it is (${String(was[col] ?? "none")}). Change it in the ERP.`;
  }
  return null;
}

function mapPaths(v: unknown, depth: number, at: string, out: string[]): void {
  if (depth === 0 || !v || typeof v !== "object" || Array.isArray(v)) return;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (depth === 1 && (x === 0 || x === null)) continue;
    out.push(`${at}.${k}`);
    mapPaths(x, depth - 1, `${at}.${k}`, out);
  }
}

function droppedMapKey(route: CatalogRoute, before: unknown, body: unknown): string | null {
  const keep = route.keepMapKeys;
  if (!keep) return null;
  const was = before && typeof before === "object" && !Array.isArray(before) ? (before as Record<string, unknown>) : null;
  const sent = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  for (const [key, depth] of Object.entries(keep)) {
    if (sent[key] === undefined) continue;
    if (!was || !(key in was)) return `${key}: the current figures could not be read, so the AI cannot check that none is removed. Do it in the ERP.`;
    const had: string[] = [];
    const now: string[] = [];
    mapPaths(was[key], depth, key, had);
    mapPaths(sent[key], depth, key, now);
    const sentSet = new Set(now);
    const gone = had.filter((k) => !sentSet.has(k));
    if (gone.length) return `This would remove ${gone.slice(0, 6).join(", ")}${gone.length > 6 ? `, and ${gone.length - 6} more` : ""}: the AI must send every existing entry, and a 0 or empty figure removes the line. Remove entries in the ERP.`;
  }
  return null;
}

/**
 * Whole-list replacement (review 2026-12-15): a route that replaces a record's child rows may not drop existing ones
 * through the AI. Every list in the body, at any depth, must be one the route's reviewed listKeys compares against the
 * before-read and must keep every existing entry; any other list is refused.
 */
export function droppedRows(route: CatalogRoute, before: unknown, body: unknown, params: Record<string, string> = {}, allowRemovals = false): string | null {
  const changed = keptKeyChanged(route, before, body);
  if (changed) return changed;
  /* Owner 2026-12-22: with removes_rows the person has said in the proposal that something comes off, the call is
     high-risk, and the card lists what goes - so the no-row-may-drop refusals below step aside. */
  if (allowRemovals) return null;
  const lostKey = droppedMapKey(route, before, body);
  if (lostKey) return lostKey;
  if (route.review && (LIST_REVIEWS.has(route.review) || route.inList?.whole)) return null;
  const lists: Array<{ at: string; list: unknown[] }> = [];
  listsIn(body, "", lists);
  for (const { at, list } of lists) {
    const check: ListCheck | undefined = route.listKeys?.[at];
    if (!check) {
      const top = at.split(/[.[]/)[0];
      if (!route.listKeys?.[top] && (route.newLists?.includes(top) || route.inputLists?.includes(top))) continue;
      return route.listKeys
        ? `${at} is a list this route replaces, and it is not one the AI can check entry by entry. Do it in the ERP.`
        : `${at}: the AI may send a list only where a reviewed check shows no existing row is dropped (or the list is new content), and this route has none. Do it in the ERP.`;
    }
    const from = typeof check === "string" ? check : check.from;
    const match = typeof check === "string" ? null : check.match;
    const idField = typeof check === "string" ? null : check.id ?? null;
    const was = listAt(before, from, params);
    if (!Array.isArray(was)) return `${at}: the current list could not be read, so the AI cannot check that no row is dropped. Do it in the ERP.`;
    const every = typeof check === "string" ? [] : check.every ?? [];
    const short = list.findIndex((x) => every.some((k) => !(k in obj(x))));
    if (short >= 0) return `${at} row ${short + 1} must carry every field, because a field left out is reset: missing ${every.filter((k) => !(k in obj(list[short]))).join(", ")}. Read the current rows first and send them all.`;
    if (typeof check !== "string" && check.atLeast) {
      if (list.length < was.length) return `${at} would drop ${was.length - list.length} of ${was.length} existing entries. Here the AI may correct or add rows, never send fewer. Do it in the ERP.`;
      continue;
    }
    const idOf = (x: unknown): string | null => {
      const v = idField ? obj(x)[idField] : undefined;
      return typeof v === "string" || typeof v === "number" ? String(v) : null;
    };
    const sentIds = new Set(list.map(idOf).filter((x): x is string => x !== null));
    const left = new Map<string, number>();
    for (const x of list) {
      if (idOf(x) !== null) continue;
      const k = entryKey(x, match, "body");
      left.set(k, (left.get(k) ?? 0) + 1);
    }
    const gone: string[] = [];
    for (const x of was) {
      const id = idOf(x);
      if (id !== null && sentIds.has(id)) continue;
      const k = entryKey(x, match, "before");
      const n = left.get(k) ?? 0;
      if (n > 0) left.set(k, n - 1);
      else gone.push(k);
    }
    if (gone.length) return `${at} would drop or change ${gone.length} existing entr${gone.length === 1 ? "y" : "ies"} (${gone.slice(0, 5).join(", ")}). Here the AI may only keep or add rows. Do it in the ERP.`;
  }
  return null;
}

/** Why this write path is refused before matching (owner review 2026-12-14): no escapes, query, fragment or dot segments; ids as search shows them. */
export function pathRefusal(raw: string): string | null {
  if (/[%#?\\]/.test(raw)) return "Give the path without %, #, ? or backslashes: ids exactly as search shows them.";
  if (/[{}]/.test(raw)) return "Give the path without { or }: a {step1} reference is only for the steps of propose_job.";
  if (raw.split("/").some((seg) => seg === "." || seg === ".." || seg.includes(".."))) return "The path cannot contain . or .. segments.";
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return "The path does not decode.";
  }
  return decoded === raw ? null : "The path must read the same decoded.";
}

/** Why a path parameter is refused: an id carries no dot, %, # or slash. */
export function paramRefusal(params: Record<string, string>): string | null {
  const bad = Object.entries(params).find(([, v]) => !v || /[.%#/\\?]/.test(v));
  return bad ? `The ${bad[0]} in the path (${bad[1]}) is not a plain id.` : null;
}

/** Why this body cannot go to this route, or null: only the keys the route reads; never a company, credential, access grant, recipient or delete flag, at any depth. */
/** Whether a proposal's removes_rows may stand down the row-drop checks: only where the route really replaces a list. */
export function waivesRowChecks(route: CatalogRoute, removesRows: boolean): boolean {
  return removesRows && (route.listKeys !== undefined || route.keepMapKeys !== undefined || route.replacesRows === true);
}

/** The ERP refuses a customer payment without its slip, so no card is made that could only fail after the person approved it. */
export const SLIP_FIRST = "Not proposed: the ERP saves a customer payment only with its payment slip, and the AI cannot attach a slip yet. Add it in the ERP: open the sales order, Payments card, and attach the slip there.";

export function bodyRefusal(route: CatalogRoute, body: unknown, allowRemovals = false): string | null {
  if (body !== undefined && body !== null && (typeof body !== "object" || Array.isArray(body))) return "body must be a JSON object of field: value.";
  const keys = Object.keys(obj(body));
  if (route.needsSlip && !(route.needsSlip === "unless-converted" && obj(body).method === "converted")) return SLIP_FIRST;
  const deep = tooDeep(body);
  if (deep) return `The body is nested more than ${MAX_BODY_DEPTH} levels deep (${deep}), so it cannot be checked. Do it in the ERP.`;
  const opened = new Set(route.opensKeys ?? []);
  const company = firstKey(body, (k) => COMPANY_KEYS.has(k) && !opened.has(k));
  if (company) return `${company} cannot be set: the company comes from your session (pass company HOUZS or 2990 instead).`;
  const secret = firstKey(body, (k) => CREDENTIAL_KEY.test(k));
  if (secret) return `${secret} cannot be set through the AI: passwords, PINs, tokens and keys are only changed by the person in the ERP.`;
  const grant = firstKey(body, (k) => !opened.has(k) && (ACCESS_GRANT_KEY_ANY_MODULE.test(k) || (route.module === "admin" && ADMIN_ACCESS_KEY.test(k))));
  if (grant) return `${grant} cannot be set through the AI: a person's access, role, capabilities, email or status is only changed in the ERP.`;
  const recipient = firstKey(body, recipientKey(route));
  if (recipient) return `${recipient} cannot be set through the AI: where a message goes is only chosen in the ERP or by the named mail tools.`;
  if (route.sends?.length || route.contactLocked) {
    const contact = firstKey(body, (k) => CONTACT_KEY_HIGH.test(k));
    if (contact) return `${contact} cannot be set through the AI on this route: it sends to the customer or supplier, and the recipient comes only from the record on file.`;
  }
  for (const [key, refused] of Object.entries(route.refuseValues ?? {})) {
    if (allowRemovals) break;
    const hit = firstKey(body, (k, v) => k === key && refused.includes(String(v ?? "").trim().toUpperCase()));
    if (hit) return `${hit} cannot be ${refused.join(" or ")} through the AI unless you ask for a removal (removes_rows), which waits for your own Approve in the ERP.`;
  }
  const refusedKeys = new Set((route.refuseKeys ?? []).map((k) => k.toLowerCase()));
  const refusedKey = refusedKeys.size ? firstKey(body, (k) => refusedKeys.has(k.toLowerCase())) : null;
  if (refusedKey) return `${refusedKey} cannot be sent through the AI on this route: ${route.refuseKeysWhy ?? "it is set only by the person in the ERP"}.`;
  if (route.refuseValues?.changeType && !allowRemovals) {
    const zero = firstKey(body, (k, v) => /^new_?qty$/i.test(k) && v !== null && v !== undefined && String(v).trim() !== "" && Number(v) <= 0);
    if (zero) return `${zero} cannot be 0 or less through the AI: a line at no quantity is a removal (re-review of #6543). Do it in the ERP.`;
  }
  for (const [k, want] of Object.entries(route.requireBody ?? {})) {
    if (obj(body)[k] !== want) return `Through the AI ${route.requireBodyWhy ?? "this action has one fixed value"}. Send ${k}: ${JSON.stringify(want)}.`;
  }
  const del = allowRemovals ? null : firstKey(body, (k, v) => (DELETE_UNDER_ANOTHER_NAME_FLAG.test(k) || DELETE_STAMP.test(k)) && v !== false && v !== null);
  if (del) return `${del} takes the record out of every list, so ask for it as a removal (removes_rows), which waits for your own Approve in the ERP.`;
  const binary = firstKey(body, (k) => BINARY_KEY.test(k)) ?? firstString(body, fileLike);
  if (binary) return `${binary} cannot be sent through the AI: files, signatures and data: URIs are only added by the person in the ERP.`;
  const link = firstKey(body, (k) => OUTSIDE_LINK_KEY.test(k));
  if (link) return `${link} cannot be set through the AI: a URL, webhook or callback points the ERP at another system.`;
  if (DECISION_PATH.test(route.path)) {
    const allowed = [...DECISION_BODY, ...(DECISION_BODY_ALSO[route.path] ?? [])];
    const extra = keys.find((k) => !allowed.includes(k));
    if (extra) return `${extra} cannot be sent with an approval or rejection through the AI: only ${allowed.join(", ")}.`;
  }
  for (const [k, need] of Object.entries(route.requireAll ?? {})) {
    const got = obj(obj(body)[k]);
    const missing = need.filter((f) => got[f] === undefined || got[f] === null || (typeof got[f] === "string" && !String(got[f]).trim()));
    if (missing.length) return `Through the AI ${k} must carry every field with a value, because a field left out or left empty is reset: missing ${missing.join(", ")}. Read the current values first and send them all.`;
  }
  if (route.body === null) return keys.length ? `This route's fields are not catalogued yet, so the AI cannot send them (${route.method} ${route.path}). Do it in the ERP.` : null;
  const unknown = keys.filter((k) => !route.body?.includes(k));
  if (unknown.length) return `This route does not read ${unknown.join(", ")}. Fields it takes: ${route.body.length ? route.body.join(", ") : "none"}.`;
  const wrong = keys.find((k) => route.types?.[k] !== undefined && !typeFits(route.types[k], obj(body)[k]));
  if (wrong) return `${wrong} must be ${route.types?.[wrong]?.split("|").join(" or ")}.`;
  for (const [list, need] of Object.entries(route.rowsNeed ?? {})) {
    const bad = rowsRefusal(list, need, obj(body)[list]);
    if (bad) return bad;
  }
  const blank = (route.mustHave ?? []).filter((k) => !String(obj(body)[k] ?? "").trim());
  if (blank.length) return `${blank.join(", ")} cannot be left empty.`;
  const left = (route.requireKeys ?? []).filter((k) => !(k in obj(body)));
  if (left.length) return `Through the AI this route needs every field, because a field left out is reset: missing ${left.join(", ")}. Read the current values first and send them all.`;
  return bankRefusal(route, body);
}

const rowsRefusal = (list: string, need: Record<string, "id" | "quantity">, rows: unknown): string | null => {
  const says = `each row of ${list} needs ${Object.entries(need).map(([k, kind]) => `${k} (${kind === "id" ? "the line's id" : "a number above 0"})`).join(" and ")}`;
  if (!Array.isArray(rows) || rows.length === 0) return `${list} is missing: ${says}.`;
  const at = rows.findIndex((r) => {
    const row = obj(r);
    return Object.keys(row).some((k) => !(k in need)) || Object.entries(need).some(([k, kind]) => (kind === "id" ? typeof row[k] !== "string" || !row[k].trim() : typeof row[k] !== "number" || !(row[k] > 0)));
  });
  return at < 0 ? null : `Row ${at + 1} of ${list} cannot be used: ${says}, and nothing else.`;
};

/** Does a body value fit a catalogued type such as "string|null", "integer", "array"? */
export function typeFits(type: string, v: unknown): boolean {
  return type.split("|").some((t) => {
    const want = t.trim();
    if (want === "null") return v === null;
    if (want === "array") return Array.isArray(v);
    if (want === "object") return v !== null && typeof v === "object" && !Array.isArray(v);
    if (want === "integer") return Number.isInteger(v);
    if (want === "number") return typeof v === "number" && Number.isFinite(v);
    return typeof v === want;
  });
}

const snake = (k: string): string => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (k: string): string => k.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());

const spellings = (key: string): string[] => [key, snake(key), snake(key).replace(/([a-z])(\d)/g, "$1_$2"), camel(key)];

const twinLine = (t: TwinRead): string | null =>
  t.state === "none" ? null
  : t.state === "unread" ? "It could not be checked whether you already sent exactly this through the AI in the last hour. Check the ERP first."
  : `Warning: you already sent exactly this through the AI at ${fmtDateTime(t.at)} (Malaysia time). Check the ERP first; approve this only if you want a second one.`;

/** A field's current value in a document read: the key, its snake_case or camelCase twin, at the top or one level down. */
export function fieldValue(doc: unknown, key: string): unknown {
  const names = spellings(key);
  const top = obj(doc);
  for (const n of names) if (Object.prototype.hasOwnProperty.call(top, n)) return top[n];
  for (const v of Object.values(top)) {
    const o = obj(v);
    for (const n of names) if (Object.prototype.hasOwnProperty.call(o, n)) return o[n];
  }
  return undefined;
}

/** The longest value a proposal shows; a longer one is refused, so the person always sees in full what they confirm. */
export const MAX_SHOWN_CHARS = 2000;

/** The first field whose new or current value is too long to show in full, or null. */
export function tooLargeToShow(before: unknown, body: Obj, route: CatalogRoute | null = null): string | null {
  for (const k of Object.keys(body)) {
    if (shownText(body[k]).length > MAX_SHOWN_CHARS) return k;
    const cur = before === null ? undefined : recordValue(route, before, k);
    if (cur !== undefined && shownText(cur).length > MAX_SHOWN_CHARS) return k;
  }
  return null;
}

/** Does this call make a new record, rather than edit one whose value now is not shown? */
export const creates = (route: CatalogRoute, beforePath: string | null): boolean => (route.current ? !beforePath : route.method === "POST");

/** These two put people on the delivery run. The job read before it has no crew, and its own lorry_id is the lorry a service job is about, not the one doing the run (dp-orders.ts setTripCrew). */
export const CREW_ON_TRIP = /^\/api\/scm\/dp-orders\/:id\/(crew|schedule)$/;

const recordValue = (route: CatalogRoute | null, before: unknown, key: string, read: (doc: unknown, key: string) => unknown = fieldValue): unknown => {
  const check = route?.listKeys?.[key];
  if (isPersonKey(key)) return route && CREW_ON_TRIP.test(route.path) ? undefined : deepFieldValue(before, key);
  const from = route?.readKeys?.[key] ?? (typeof check === "string" ? check : check?.from);
  return read(before, from && /^[A-Za-z_]+$/.test(from) ? from : key);
};

/** How the ERP treats a list this route takes, for showing what changes inside it. */
export function listRule(route: CatalogRoute | null, key: string): ListRule {
  const check = route?.listKeys?.[key];
  return { ...(check && typeof check !== "string" && !check.atLeast ? { match: check.match } : {}), addOnly: !!route?.newLists?.includes(key) || !!route?.inputLists?.includes(key) };
}

const named = (names: Names, v: unknown): string => show(inNames(names, v));

/** Before and after of one field, opened up into its rows and cells when both sides are lists or tables. */
export function fieldPairs(route: CatalogRoute | null, key: string, before: unknown, after: unknown, names: Names): { field: string; before: string; after: string }[] {
  if (route?.reviewShows?.includes(key)) return [];
  const inside = before === undefined || isPersonKey(key) ? null : listChanges(key, before, after, listRule(route, key));
  return (inside ?? [{ field: key, before, after }]).map((c) => ({ field: spaced(c.field).slice(0, 240), before: named(names, c.before), after: named(names, c.after) }));
}

export const arrowSafe = (t: string): string => (t.includes("->") ? JSON.stringify(t) : t);

/** One line per change: `field: before -> after`, a list opened up row by row. */
export function changeLines(before: unknown, body: Obj, route: CatalogRoute | null = null, names: Names = {}): string[] {
  return Object.keys(body).flatMap((k) => fieldPairs(route, k, before === null ? undefined : recordValue(route, before, k), body[k], names).map((c) => `${c.field}: ${arrowSafe(c.before)} -> ${arrowSafe(c.after)}`));
}

/** The before / after of just the fields sent, for the audit row. */
export function fieldChanges(before: unknown, after: unknown, body: Obj, route: CatalogRoute | null = null): { field: string; from: unknown; to: unknown }[] {
  return Object.keys(body).map((k) => ({ field: k, from: before === null ? null : recordValue(route, before, k) ?? null, to: after === null ? null : recordValue(route, after, k) ?? null }));
}

const STAMP_KEYS = ["updated_at", "version", "row_version"];

/** A field's value anywhere in a document read (breadth first through objects, the shallowest match wins). */
export function deepFieldValue(doc: unknown, key: string): unknown {
  const names = spellings(key);
  let level: Obj[] = [obj(doc)];
  for (let depth = 0; depth < MAX_BODY_DEPTH && level.length; depth++) {
    for (const o of level) for (const n of names) if (Object.prototype.hasOwnProperty.call(o, n)) return o[n];
    level = level.flatMap((o) => Object.values(o).filter((v) => v && typeof v === "object" && !Array.isArray(v)).map(obj));
  }
  return undefined;
}

/** What a confirm compares to be sure the record did not change since the proposal: the fields sent plus the record's own change stamp. */
export function staleFingerprint(doc: unknown, body: Obj, route: CatalogRoute | null = null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of [...Object.keys(body), ...STAMP_KEYS]) {
    const v = recordValue(route, doc, k, deepFieldValue);
    if (v !== undefined) out[k] = JSON.stringify(v);
  }
  return out;
}

/** The fields whose value moved between two fingerprints (a field present in only one of them counts). */
export function staleFields(was: Record<string, string>, now: Record<string, string>): string[] {
  return [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((k) => was[k] !== now[k]);
}

/** One proposed route write. minTier "high" lets a tool raise the call to high (in-app Approve and the module's high-risk switch); it never lowers one, and any other value is ignored. */
export type RouteWriteRequest = {
  method: string;
  path: string;
  body: unknown;
  company: string | null;
  beforePath: string | null;
  routeWords?: boolean;
  title: string | null;
  minTier?: "high";
  removesRows?: boolean;
  find?: string;
  parent?: string;
  relay?: { step: number } | null;
};

export type RouteWriteDeps = {
  user: AuthUser;
  read(path: string, company: string | null): Promise<DocRead>;
  switches(): Promise<{ master: boolean; modules: ModuleSwitches }>;
  createPending(payload: Obj, summary: string, ttlMs: number): Promise<string>;
  finish(id: string, outcome: "done" | "failed" | "escalated", note: string): Promise<void>;
  write(actionId: string, method: string, path: string, body: unknown, company: string | null, upload?: { target: UploadTarget; file: UploadSpec }, lease?: string | null): Promise<{ status: number; body: unknown }>;
  audit(e: AuditInput): Promise<void>;
  now(): number;
  approvalsUrl(): string;
  bulk?: BulkRun;
  twin(payload: Record<string, unknown>): Promise<TwinRead>;
  recorded?(row: PendingAction, done: { route: CatalogRoute; tier: string; company: string | null; before: unknown; after: unknown; body: Obj }): Promise<void>;
};

const NEXT = "Show this summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes.";

/**
 * propose_change and every named wrapper: match the catalog, refuse never / unknown keys / switch off /
 * missing permission, read the document AS THE PERSON (the company-scope check for an update; a create
 * takes its company from the session), store the call and return the summary. Writes nothing.
 */
export async function proposeRouteChange(deps: RouteWriteDeps, req: RouteWriteRequest): Promise<RouteOut> {
  const out = await proposeChecked(deps, req);
  if (out.isError) {
    const method = String(req.method).toUpperCase();
    const path = String(req.path).trim().slice(0, 200);
    await deps.audit({
      action: "ai_connector.propose_refused",
      entityType: matchRoute(method, path)?.route.module ?? "ai_connector",
      entityId: path,
      summary: `Through the AI Connector, refused at propose (${out.note}): ${method} ${path}`.slice(0, 500),
      meta: { via: AI_CONNECTOR_VIA, method, path, company: req.company, reason: out.note, status: out.status },
      actorId: deps.user.id,
      actorEmail: deps.user.email,
    });
  }
  return out;
}

async function proposeChecked(deps: RouteWriteDeps, req: RouteWriteRequest): Promise<RouteOut> {
  const method = req.method.toUpperCase();
  const asked = req.path.trim().replace(/\/+$/, "");
  /* A step that hangs on a record an earlier step opens keeps its {stepN} in everything that is STORED and shown,
     and is checked against the catalogue with a stand-in: the route, its risk, the switches and the person's
     permission are all settled now; only the id itself waits for Approve (owner 2026-12-24). */
  const relay = req.relay && req.relay.step > 0 ? req.relay.step : 0;
  const path = relay ? fillRelay(asked, relay, RELAY_STANDIN) : asked;
  const target = `propose ${method} ${asked}`.slice(0, 200);
  const badPath = pathRefusal(path);
  if (badPath) return fail(badPath, 400, "bad path", target);
  if (!WRITE_METHODS.includes(method)) return fail("method is POST, PUT, PATCH or DELETE. Reads go through erp_get.", 400, "bad method", target);
  if (!path.startsWith("/api/")) return fail("path is the ERP API path, e.g. /api/scm/mfg-sales-orders/HC-SO-2612-001.", 400, "bad path", target);
  const hit = matchRoute(method, path);
  if (!hit) return fail(`${method} ${path} is not an ERP write route. Find the route with list_write_actions or a named propose_* tool.`, 404, "unknown route", target);
  const { route, params } = hit;
  if (ambiguousTier(method, path)) return fail(`${method} ${path} matches routes of different risk, so the AI cannot tell which one runs. Do it in the ERP.`, 409, "ambiguous route", target);
  const badParam = paramRefusal(params);
  if (badParam) return fail(badParam, 400, "bad path param", target);
  const setting = settingsRefusal(route, params);
  if (setting) return fail(`The AI may never do this: ${setting}`, 403, "setting not allowlisted", target);
  if (routeClosed(route) && route.tier !== "never") return fail(`The AI may never do this: ${DELETE_REASON}. Do it in the ERP yourself.`, 403, "delete", target);
  if (route.tier === "never") return fail(`The AI may never do this: ${route.reason}. Do it in the ERP yourself.`, 403, "never tier", target);
  const stuck = deadEnd(route);
  if (stuck) return fail(`The AI cannot do this yet: ${stuck}. Do it in the ERP yourself.`, 409, "dead end", target);
  const removing = isDeleteAction(method, path);
  const takesRows = removing || waivesRowChecks(route, req.removesRows === true);
  const bad = bodyRefusal(route, req.body, takesRows);
  if (bad) return fail(bad, 400, "body refused", target);
  const raised = (req.minTier as unknown) === "high" || takesRows;
  const own = tierFor(route, req.body);
  const call: CallTier = raised && own.tier === "normal" ? { tier: "high", reason: "high-risk by the tool that proposed it" } : own;
  const sw = await deps.switches();
  const off = switchRefusal(route, sw.master, sw.modules, call);
  if (off) return fail(off, 403, "switched off", target);
  const gate = gatesPass(deps.user, route.gates, method);
  if (!gate.ok) return fail(`Not available to your role: this change needs ${gate.gate} in the ERP.`, 403, "no permission", target);
  const acct = await companyAccountError(deps.read, route, req.body, req.company);
  if (acct) return fail(`Not proposed: ${acct}`, 400, "company account refused", target);

  const body = obj(req.body);
  /* The read path for a relay step carries the step reference where the id will go, and the catalogue's one
     path-builder still makes it: a second copy of that rule is what left 40 routes wrongly marked (owner 2026-12-24). */
  const readParams = relay ? Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v === RELAY_STANDIN ? relayToken(relay) : v])) : params;
  const beforePath = route.current ? currentPath(route, body) : req.beforePath ?? beforePathFor(route, readParams);
  const hasParams = Object.keys(params).length > 0;
  const single = !!route.current && beforePath !== null;
  let before: unknown = null;
  const removalReads = removing && route.removes !== undefined && !beforePath;
  const badRelay = relay ? (relayRouteRefusal(route, beforePath, relay) ?? (relayParam(method, asked, relay) ? null : "the AI cannot tell which of this path's ids the step reference stands for, so it could not read the number out of the ERP's answer. Do this step as its own card once the first one has run.")) : null;
  if (badRelay) return fail(`Not proposed: ${badRelay}`, 400, "relay refused", target);
  if (!relay && !removalReads && (hasParams || single || ((route.keepMapKeys || route.replacesRows) && beforePath))) {
    if (!beforePath) return fail(`The AI cannot read this record first, so it cannot show you what would change (${route.method} ${route.path}). Do it in the ERP.`, 409, "no before-reader", target);
    const r = await readRecord(deps.read, route, beforePath, body, req.company);
    if (!r.ok) {
      const why = r.status === 404 ? "it does not exist in this company, or it is not in your scope" : r.status === 401 || r.status === 403 ? "you may not open it" : r.message;
      return fail(`Not proposed: the record could not be read as you (${why}). Pass company HOUZS or 2990 if it belongs to the other company.`, r.status, `before-read ${r.status}`, target);
    }
    before = r.value;
  }
  const dropped = droppedRows(route, before, body, params, takesRows);
  if (dropped) return fail(dropped, 403, "would drop rows", target);
  let removal: { lines: string[]; pin: string } | null = null;
  if (removing) {
    const card = await removalCard(deps.read, route, params, req.company, String(req.find ?? "").trim(), String(req.parent ?? "").trim());
    if (!card.ok) return fail(`Not proposed: ${card.why}. Do it in the ERP.`, 409, "removal unread", target);
    removal = { lines: card.lines, pin: card.pin };
  }
  const who = await recipientsOf(deps, route, body, before, req.company);
  if (!who.ok) return fail(`Not proposed: ${who.why}. Do it in the ERP.`, 409, "recipient unread", target);
  const reviewed = await reviewRoute(deps, route, params, body, before, req.company);
  if (!reviewed.ok) return fail(`Not proposed: ${reviewed.why}. Do it in the ERP.`, 403, "review refused", target);
  const people = path.startsWith("/api/scm/") ? await namePeople(deps.read, body, (k) => (before === null ? undefined : recordValue(route, before, k)), req.company) : { ok: true as const, names: {}, notes: [] };
  if (people.ok && CREW_ON_TRIP.test(route.path) && Object.keys(body).some(isPersonKey)) people.notes.push("Who is on this run now is kept on the trip and is not shown here. Check the Delivery Planning board before you approve.");
  if (!people.ok) return fail(`Not proposed: ${people.why}.`, 404, "unknown person", target);
  const decision = !relay && before !== null && decidesRecord(route) ? await decisionCard(before, String(Object.values(params).at(-1))) : null;
  const big = route.review ? null : tooLargeToShow(hasParams || single ? before : null, body, route);
  if (big) return fail(`Not proposed: ${big} is longer than ${MAX_SHOWN_CHARS} characters, too long to show you in full before you confirm. Do it in the ERP.`, 413, "value too large to show", target);
  const known = before !== null;
  const now = deps.now();
  const expiresAt = now + PENDING_TTL_MS;
  const twin = creates(route, beforePath) ? twinLine(await deps.twin({ method, path: asked, company: req.company, body })) : null;
  const lines = [
    req.title ? show(req.title) : relay ? `${method} ${asked.replace(relayToken(relay), `<the record step ${relay} opens>`)}` : `${method} ${asked}`,
    `Company: ${req.company ?? "your current company"}${known || relay || removal ? "" : creates(route, beforePath) ? " (a new record is created in this company)" : route.review ? "" : " (what it holds now could not be read: check it in the ERP before you approve)"}`,
    ...(twin ? [twin] : []),
    ...(relay ? [relayLine(relay), "The ERP checks that record is yours to change when you click Approve, as you, exactly as it would have before this card was made. If it is not, this step does not go through and the job stops there."] : []),
    `Module: ${route.module}; risk: ${call.tier}${call.tier === "high" ? `${call.reason ? ` (${call.reason})` : ""}: it is finished only by your own Approve click on the approval list in the ERP` : ""}`,
    ...who.list.map(recipientLine),
    ...(route.namedBy && known ? [`Record: ${route.namedBy.map((k) => show(recordValue(route, before, k))).join(" ")}`] : []),
    ...(route.cardNotes ?? []),
    ...Object.entries(route.plainKeys ?? {}).map(([k, label]) => `${label}: ${body[k] === undefined || body[k] === null || body[k] === "" ? "not sent (the ERP decides)" : named(people.names, String(body[k]))}`),
    ...people.notes,
    ...(route.attachPdf ? ["The document's PDF is made by the ERP when you click Approve, from the document as it is then, and attached. The AI supplies no file."] : []),
    ...(route.typed ? [`${route.typed.label}: you type it yourself on the approval card in the ERP. The AI never sees it and cannot send one.`] : []),
    ...(route.headline ? [`${route.headline.label}: ${show(obj(before)[route.headline.key])}`] : []),
    ...(route.warn ? [route.warn] : []),
    ...(removal ? removal.lines : []),
    ...(decision ? decision.lines : []),
    ...(route.review ? [...reviewed.lines, ...[...(reviewed.pairs ?? []).map((x) => `${x.field}: ${arrowSafe(x.before)} -> ${arrowSafe(x.after)}`), ...(route.reviewShows ? changeLines(known ? before : null, body, route, people.names) : [])].map((l) => `- ${l}`)] : Object.keys(body).length ? ["Changes:", ...changeLines(known ? before : null, body, route, people.names).map((l) => `- ${l}`)] : removal ? [] : ["No fields: the action itself."]),
  ];
  const summary = lines.join("\n");
  const record = recordLabel(before, body, params, route.namedBy);
  const headline = req.title && !req.routeWords ? plainText(req.title) : actionTitle(method, route.path, record, body, before, params);
  const effects = alsoHappens(`${route.method} ${route.path}`, body, before === null ? "" : fieldValue(before, "status"));
  const logLine = `${method} ${asked}`.slice(0, 200);
  const payload: Obj = { company: req.company, method, path: asked, body, beforePath: beforePath ?? null, ...(relay ? { relay: { step: relay } } : {}), ...(twin ? { twin } : {}), ...(reviewed.alsoHolds ? { alsoHolds: reviewed.alsoHolds } : {}), ...(Object.keys(people.names).length ? { names: people.names } : {}), fingerprint: known ? staleFingerprint(recordRead(route, params, before), body, route) : null, ...(route.current ? { recordKey: identityKeys(route.current).map((k) => String(body[k] ?? "")).join("|") } : {}), tier: call.tier, ...(raised ? { gateTier: "high" } : {}), module: route.module, routeKey: `${route.method} ${route.path}`, expiresAt, summary, recipients: who.list, headline, ...(effects.length ? { effects } : {}), reviewPin: reviewed.pin, ...(reviewed.pairs?.length ? { reviewPairs: reviewed.pairs } : {}), ...(decision ? { decisionPin: decision.pin } : {}), ...(removal ? { removalPin: removal.pin } : {}), ...(req.removesRows === true ? { removesRows: true } : {}), ...(req.find ? { find: String(req.find).trim() } : {}), ...(req.parent ? { parent: String(req.parent).trim() } : {}), ...(route.typed ? { typed: route.typed } : {}), ...(route.attachPdf ? { attach: { kind: route.attachPdf, id: params.id } } : {}) };
  const confirmationId = await deps.createPending(payload, logLine, PENDING_TTL_MS);
  return { text: JSON.stringify({ confirmationId, expiresInMinutes: PENDING_TTL_MS / 60_000, tier: call.tier, summary: chatCard(payload), next: NEXT, forTheAssistantOnly: { fieldKeys: Object.keys(body) } }), isError: false, status: 200, note: "", target: `propose ${logLine}`.slice(0, 200) };
}

/** The schedule route saves the date before it moves the lorry run, so an error there does not mean nothing changed (review of #6827). */
export const SCHEDULE_CUT = "Not known: the ERP stopped with an error or did not answer, so the date may already be saved and the lorry run may not have moved. Check it on the Delivery Planning board.";

/** The ERP's answer to a confirmed route write, in one sentence. */
export function routeOutcomeText(status: number, body: unknown): { ok: boolean; text: string; partial?: boolean } {
  const b = obj(body);
  const err = typeof b.error === "string" ? b.error : "";
  const msg = typeof b.message === "string" ? b.message : typeof b.reason === "string" ? b.reason : "";
  const detail = msg ? msg.replace(/\.$/, "") : err.replace(/_/g, " ");
  const savedAnyway = b.error === "so_edit_lease_release_failed";
  if (unknownStatus(status) && !savedAnyway) return { ok: false, text: OUTCOME_UNKNOWN };
  if (savedAnyway || (status >= 200 && status < 300)) {
    const part = savedPart(body);
    if (part.savedNothing) return { ok: false, text: `Not done: ${part.missed.join("; ")}.` };
    if (part.missed.length) return { ok: true, partial: true, text: `${PARTLY_BUT}${part.missed.join("; ")}. Finish that part in the ERP; do not send the whole change again.` };
    if (b.ok !== false) return { ok: true, text: `Done: the ERP saved the change under your name. It shows in the record's history.${part.check.length ? ` ${PLEASE_CHECK}${part.check.join("; ")}` : ""}` };
  }
  if (status >= 200 && status < 300) return { ok: false, text: `Not done: the ERP refused (${detail || "no reason given"}).` };
  if (status === 404) return { ok: false, text: `Not done: the ERP could not find it, or it is not in your scope${detail ? ` (${detail})` : ""}.` };
  if (status === 401 || status === 403) return { ok: false, text: `Not done: the ERP says you may not do this${detail ? ` (${detail})` : ""}.` };
  if (status === 409 || status === 428) return { ok: false, text: msg ? `Not done: ${detail}. Ask the AI to read it again, then propose it again.` : `Not done: the record changed or is locked${detail ? ` (${detail})` : ""}. Ask the AI to read it again, then propose it again.` };
  return { ok: false, text: detail ? `Not done: ${detail}.` : "Not done: the ERP did not accept it." };
}

/**
 * Which tier a stored route write needs NOW (Hookka #1778, defence in depth): the higher of the tier stored at
 * propose (`tier`, or `gateTier` for a change that reverses an earlier one) and the tier of the call worked out
 * again from the catalog and the body that will be sent. A stored row can raise the tier, never lower it.
 */
export function switchTierOf(route: CatalogRoute, payload: Record<string, unknown>): CallTier {
  const now = tierFor(route, payload.body);
  if (now.tier === "high" || now.tier === "never") return now;
  const stored = payload.gateTier ?? payload.tier;
  return stored === "high" ? { tier: "high", reason: "high-risk when it was proposed" } : now;
}

/** Is this pending route write high tier (the catalog and the body today, or the tier it was proposed at if higher)? A bulk change and a job card always are. */
export function needsErpApproval(row: PendingAction): boolean {
  if (isUploadRow(row) || isBulkPayload(row.payload)) return true;
  const hit = matchRoute(String(row.payload.method ?? ""), String(row.payload.path ?? ""));
  return !!hit && switchTierOf(hit.route, row.payload).tier === "high";
}

/**
 * What confirm_action says for a high-tier write (owner decision 2026-12-14): it is only put on the person's
 * approval list in the ERP. Nothing runs and no code goes to the model; the person's own Approve click in the
 * ERP runs it, once.
 */
export function filedForApproval(deps: Pick<RouteWriteDeps, "approvalsUrl">, row: PendingAction): RouteOut {
  return {
    text: JSON.stringify({
      highRisk: true,
      done: false,
      approvalList: deps.approvalsUrl(),
      summary: typeof row.payload.summary === "string" ? chatCard(row.payload, true) : row.summary,
      next: "This is high-risk, so it is NOT done and cannot be finished from this chat. It is on the person's approval list in the ERP: tell them to open approvalList, check the before -> after and press Approve there (or Reject). It stays on that list for 24 hours. Do not call confirm_action for it again.",
    }),
    isError: false,
    status: 202,
    note: "on the ERP approval list",
    target: `confirm ${row.summary}`.slice(0, 200),
  };
}

/**
 * confirm_action for a route write: switches again, the person's gates, the high-tier ERP approval, the
 * stale-record check, then the ONE armed call as the person and one audit row (actor = the person, via
 * ai-connector, only the before / after of the fields sent). Every refusal is audited too.
 */
export async function confirmRouteAction(deps: RouteWriteDeps, row: PendingAction, clientId: string, approvedInErp: boolean, attachment?: string, approvedFor?: number, typed?: string): Promise<RouteOut> {
  const forWhom = approvedFor !== undefined && approvedFor !== deps.user.id ? { approvedFor, approvedBy: deps.user.id } : {};
  if (isUploadRow(row)) return confirmUpload(deps, row, clientId, approvedInErp);
  if (isBulkPayload(row.payload)) return runBulkChange(deps, row, clientId, approvedInErp, confirmRouteAction, approvedFor);
  const p = row.payload;
  const method = String(p.method ?? "");
  const path = String(p.path ?? "");
  const company = typeof p.company === "string" ? p.company : null;
  const target = `confirm ${row.summary}`.slice(0, 200);
  const hit = matchRoute(method, path);
  const refuse = async (text: string, status: number, note: string): Promise<RouteOut> => {
    await deps.finish(row.id, "failed", note);
    await deps.audit({
      action: isUnknownOutcome(text) ? "ai_connector.write_unknown" : "ai_connector.write_refused",
      entityType: hit?.route.module ?? "ai_connector",
      entityId: path.slice(0, 200),
      summary: `Through the AI Connector, ${isUnknownOutcome(text) ? "sent, but the result is not known" : "refused at confirm"} (${note}): ${row.summary}`.slice(0, 500),
      meta: { via: AI_CONNECTOR_VIA, confirmationId: row.id, clientId, method, path, company, reason: note, status, ...forWhom },
      actorId: deps.user.id,
      actorEmail: deps.user.email,
    });
    return fail(text, status, note, target);
  };
  if (!hit || routeClosed(hit.route)) return refuse("That change cannot be done through the AI.", 400, "route not writable");
  const route = hit.route;
  const setting = settingsRefusal(route, hit.params);
  if (setting) return refuse(`Not done: ${setting}`, 403, "setting not allowlisted");
  if (typeof p.undoOf === "string" && p.undoOf && !approvedInErp) return refuse("Not done: an undo runs only from your Approve click on the approval list in the ERP.", 403, "undo outside the ERP approval");
  const removing = isDeleteAction(method, path);
  const takesRows = removing || waivesRowChecks(route, p.removesRows === true);
  const badBody = bodyRefusal(route, p.body, takesRows);
  if (badBody) return refuse(badBody, 400, "body refused");
  const call = switchTierOf(route, p);
  const sw = await deps.switches();
  const off = switchRefusal(route, sw.master, sw.modules, call);
  if (off) return refuse(off, 403, "switched off");
  if (call.tier === "high" && !approvedInErp) return refuse("Not done: a high-risk change runs only from your Approve click on the approval list in the ERP.", 403, "high risk outside the ERP approval");
  const gate = gatesPass(deps.user, route.gates, method);
  if (!gate.ok) return refuse(`Not done: this change needs ${gate.gate} in the ERP.`, 403, "no permission");
  const acct = await companyAccountError(deps.read, route, p.body, company);
  if (acct) return refuse(`Not done: ${acct}`, 400, "company account refused");
  if (route.attachPdf && (!approvedInErp || typeof attachment !== "string" || !attachment)) return refuse("Not done: the document's PDF is attached only by your Approve click in the ERP. Approve it from the approval list.", 403, "no ERP-made attachment");
  /* The person types the password or PIN on the approval card; it is merged here only, never stored, logged or
     shown back (owner 2026-12-22). */
  if (route.typed && (!approvedInErp || typeof typed !== "string" || !typed)) return refuse(`Not done: type the ${route.typed.label.toLowerCase()} yourself on the approval card in the ERP.`, 403, "no typed secret");
  if (route.typed && !new RegExp(route.typed.rule).test(typed ?? "")) return refuse(`Not done: that ${route.typed.label.toLowerCase()} does not fit what the ERP accepts.`, 400, "typed secret refused");
  const stored = obj(p.body);
  const body = { ...stored, ...(route.attachPdf ? { pdfBase64: attachment } : {}), ...(route.typed && typed ? { [route.typed.key]: typed } : {}) };
  const beforePath = typeof p.beforePath === "string" ? p.beforePath : null;
  const was = p.fingerprint && typeof p.fingerprint === "object" ? (p.fingerprint as Record<string, string>) : null;
  let before: unknown = null;
  if (was && beforePath) {
    const r = await readRecord(deps.read, route, beforePath, body, company);
    if (!r.ok) return refuse(`Not done: the record could not be read again as you. Propose it again.`, r.status === 404 ? 404 : 409, `re-read ${r.status}`);
    before = r.value;
    const moved = staleFields(was, staleFingerprint(recordRead(route, hit.params, before), body, route)).filter((k) => !(p.ownStamp === true && STAMP_KEYS.includes(k)));
    if (typeof p.ownDate === "string") {
      const now = obj(before);
      if (String(now.status ?? "").toUpperCase() === "CANCELLED" || String(now.amended_delivery_date ?? "").slice(0, 10) !== p.ownDate) moved.push("the order");
    }
    if (moved.length) return refuse(`Not done: the record changed since this was proposed (${moved.join(", ")}). Read it again and propose again.`, 409, "stale record");
  } else if ((p.relayRead === true || route.replacesRows || route.review || route.keepAsBefore || route.keepMapKeys || sendsFor(route, body).length) && beforePath) {
    const r = await readRecord(deps.read, route, beforePath, body, company);
    if (!r.ok) return refuse(`Not done: the record could not be read again as you. Propose it again.`, r.status === 404 ? 404 : 409, `re-read ${r.status}`);
    before = r.value;
  }
  const dropped = droppedRows(route, before, body, hit.params, takesRows);
  if (dropped) return refuse(dropped, 403, "would drop rows");
  if (removing) {
    const card = await removalCard(deps.read, route, hit.params, company, String(p.find ?? ""), String(p.parent ?? ""));
    if (!card.ok) return refuse(`Not done: ${card.why}. Propose it again.`, 409, "removal unread");
    if (card.pin !== String(p.removalPin ?? "")) return refuse("Not done: what would be taken away is no longer what you were shown. Read it again and propose again.", 409, "removal changed");
  }
  const reviewed = await reviewRoute(deps, route, hit.params, body, before, company);
  if (!reviewed.ok) return refuse(`Not done: ${reviewed.why}. Do it in the ERP.`, 403, "review refused");
  if (reviewed.pin !== String(p.reviewPin ?? "")) return refuse("Not done: what this would change moved since it was proposed (the record, its lines, or the role behind it). Read it again and propose again.", 409, "reviewed record changed");
  if (typeof p.decisionPin === "string" && (await decisionCard(before, String(Object.values(hit.params).at(-1))))?.pin !== p.decisionPin) return refuse("Not done: the record you decide on changed since it was proposed. Read it again and propose again.", 409, "decided record changed");
  const who = await recipientsOf(deps, route, body, before, company);
  if (!who.ok) return refuse(`Not done: ${who.why}. Propose it again.`, 409, "recipient unread");
  if (JSON.stringify(who.list) !== JSON.stringify(Array.isArray(p.recipients) ? p.recipients : [])) return refuse("Not done: who this would be sent to changed since it was proposed. Read it again and propose again.", 409, "recipient changed");
  const res = route.soLease
    ? await writeHoldingTheLock(deps, { rowId: row.id, path, company, order: before }, (lease) => noAnswerIsUnknown(deps.write(row.id, method, path, body, company, undefined, lease)))
    : await noAnswerIsUnknown(deps.write(row.id, method, path, body, company));
  if ("problem" in res) return refuse(res.problem, res.status, "order lock");
  const out = routeOutcomeText(res.status, res.body);
  if (unknownStatus(res.status) && route.path.endsWith("/schedule")) return refuse(SCHEDULE_CUT, res.status, `HTTP ${res.status}`);
  if (!out.ok) return refuse(`${out.text}${stuckLockNote(res.body)}`, res.status, res.status >= 400 && res.status < 500 ? `${out.text}${stuckLockNote(res.body)}`.slice(0, 300) : `HTTP ${res.status}`);
  const opened = creates(route, beforePath) && !route.path.includes(":") ? newNumbersText(newNumbers(res.body, body)) : "";
  const said = `${out.text}${opened}`;
  await deps.finish(row.id, "done", out.partial || opened || out.text.includes(PLEASE_CHECK) ? cutKeepingNumbers(said, 300) : `HTTP ${res.status}`);

  let after: unknown = res.body;
  if (beforePath && method !== "DELETE") {
    const r = await readRecord(deps.read, route, beforePath, body, company);
    after = r.ok ? r.value : null;
  } else if (method === "DELETE") after = null;
  await deps.audit({
    action: "ai_connector.write",
    entityType: route.module,
    entityId: path.slice(0, 200),
    summary: `Through the AI Connector (${call.tier === "high" ? "approved by the person in the ERP" : "confirmed by the person"}): ${row.summary}`.slice(0, 500),
    meta: {
      via: AI_CONNECTOR_VIA,
      confirmationId: row.id,
      clientId,
      method,
      path,
      route: `${route.method} ${route.path}`,
      tier: call.tier,
      company,
      status: res.status,
      ...(out.partial ? { partial: out.text.slice(0, 300) } : {}),
      changes: fieldChanges(before, after, stored, route),
      ...forWhom,
    },
    actorId: deps.user.id,
    actorEmail: deps.user.email,
  });
  await deps.recorded?.(row, { route, tier: call.tier, company, before, after, body: stored });
  return { text: `${said}${stuckLockNote(res.body)}`, isError: false, status: res.status, note: "", target, ...(out.partial ? { partial: true } : {}), ...(creates(route, beforePath) ? { created: res.body } : {}) };
}

/** Is this pending row a route write? */
export const isRouteRow = (row: PendingAction): boolean => row.kind === ROUTE_ACTION_KIND;
