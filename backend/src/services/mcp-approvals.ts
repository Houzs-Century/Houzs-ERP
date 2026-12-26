import { sameStored } from "./mcp-list-diff";
import { isMailKind, outsideRecipients } from "./mcpOutsideMail";
import { spaced } from "./mcp-safe-text";
import { headlineOf, pageLines, staysLines } from "./mcp-chat-card";
import { inNames } from "./mcp-people";
import type { DocRead } from "./mcp-get-document";
import type { PendingAction } from "./mcp-store";
import { fmtDateTime, fmtMoneySen } from "../scm/shared/format";
import { bulkRowsOf, isJobPayload, JOB_PARTIAL_LINES, jobRelayLines, jobTwinLines, rowNoteLines, jobUndoLines, partOf } from "./mcp-bulk";
import { isUnknownOutcome, unknownStatus } from "./mcp-outcome";
import { SITTING_LINES } from "./mcp-reschedule";
import { isSittingPayload, sittingOrders, type SittingOrder } from "./mcp-sitting";
import { relayStepOf } from "./mcp-relay";
import { BULK_CONTINUE_MS, bulkProgress, bulkRowsFor, bulkRunState, rowNotKnown, type BulkRowResult } from "./mcp-bulk-store";
import { whyNoRetry } from "./mcp-retry";
import { matchRoute } from "./mcp-route-catalog";
import { hasPermission } from "./permissions";
import { creates, fieldPairs, proposeRouteChange, show, type RouteOut, type RouteWriteDeps } from "./mcp-route-writes";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const s = (v: unknown): string => (v === undefined || v === null ? "" : String(v));
const pick = (r: Obj, ...keys: string[]): string => keys.map((k) => s(r[k])).find(Boolean) ?? "";
const enc = encodeURIComponent;

/** One thing waiting for this person's decision, with the kind and id approve / reject take. */
export type PendingItem = { kind: string; id: string; number: string; what: string; status: string; requestedAt: string };

type Call = { method: string; path: string; body: Obj };

type Source = {
  kind: string;
  needs?: string;
  list: string;
  rows: string;
  pending: (r: Obj) => boolean;
  cap?: number;
  waitingInErp?: (list: Obj) => number;
  item: (r: Obj) => Omit<PendingItem, "kind">;
  approve: (r: Obj, reason: string) => Call | string;
  reject: (r: Obj, reason: string) => Call | string;
};

const needReason = (reason: string, call: Call): Call | string => (reason ? call : "Give the reason: the person who asked needs to know why.");

const CANCEL_LIST = "/api/scm/cancel-requests";
const CANCEL_DOCS = ["SO", "PO"];

const cancelSource = (kind: string, docType: string, base: string): Source => ({
  kind,
  list: CANCEL_LIST,
  rows: "requests",
  cap: 500,
  pending: (r) => s(r.doc_type) === docType,
  item: (r) => ({ id: s(r.doc_key), number: s(r.doc_key), what: `cancel ${docType} ${s(r.doc_key)}: ${s(r.reason)}`, status: s(r.status), requestedAt: s(r.requested_at) }),
  approve: (r, reason) => ({ method: "POST", path: `${base}/${enc(s(r.doc_key))}/cancel-request/approve`, body: reason ? { remark: reason } : {} }),
  reject: (r, reason) => needReason(reason, { method: "POST", path: `${base}/${enc(s(r.doc_key))}/cancel-request/reject`, body: { reason } }),
});

const voucherSource = (step: "check" | "approve"): Source => ({
  kind: `payment_voucher_${step}`,
  needs: `scm.payment_voucher.${step}`,
  list: "/api/scm/payment-vouchers?status=DRAFT&counts=1",
  rows: "paymentVouchers",
  waitingInErp: (list) => Number(obj(list.counts)[step === "check" ? "PREPARED" : "CHECKED"] ?? 0),
  pending: (r) => s(r.status) === "DRAFT" && !!r.submitted_at && (step === "check" ? !r.checked_at : !!r.checked_at),
  item: (r) => ({
    id: s(r.id),
    number: s(r.pv_number),
    what: `payment voucher ${s(r.pv_number)} to ${s(r.payee_name)}, ${fmtMoneySen(Number(r.total_sen ?? 0), s(r.currency) || "MYR")}: ${step === "check" ? "waiting to be checked" : "checked, waiting for approval (approving posts it)"}`,
    status: step === "check" ? "PREPARED" : "CHECKED",
    requestedAt: s(step === "check" ? r.submitted_at : r.checked_at),
  }),
  approve: (r) => ({ method: "POST", path: `/api/scm/payment-vouchers/${enc(s(r.id))}/${step}`, body: {} }),
  reject: (r, reason) => needReason(reason, { method: "POST", path: `/api/scm/payment-vouchers/${enc(s(r.id))}/reject`, body: { note: reason } }),
});

const SO_AMENDMENT_STEP: Record<string, string> = { REQUESTED: "approve-so", SO_APPROVED: "approve-po" };

/** Every kind pending_approvals reads, each from the list the ERP page shows, as the person. */
export const APPROVAL_SOURCES: readonly Source[] = [
  cancelSource("so_cancel_request", "SO", "/api/scm/mfg-sales-orders"),
  cancelSource("po_cancel_request", "PO", "/api/scm/mfg-purchase-orders"),
  {
    kind: "so_amendment",
    list: "/api/scm/so-amendments",
    rows: "amendments",
    cap: 500,
    pending: (r) => s(r.status) in SO_AMENDMENT_STEP,
    item: (r) => ({ id: s(r.id), number: pick(r, "amendment_no"), what: `SO amendment on ${s(r.so_doc_no)} (${SO_AMENDMENT_STEP[s(r.status)] === "approve-so" ? "SO revision" : "PO revision"}): ${s(r.reason)}`, status: s(r.status), requestedAt: s(r.created_at) }),
    approve: (r) => ({ method: "PATCH", path: `/api/scm/so-amendments/${enc(s(r.id))}/${SO_AMENDMENT_STEP[s(r.status)] ?? "approve-so"}`, body: {} }),
    reject: (r, reason) => needReason(reason, { method: "PATCH", path: `/api/scm/so-amendments/${enc(s(r.id))}/reject`, body: { reason } }),
  },
  {
    kind: "po_amendment",
    list: "/api/scm/po-amendments",
    rows: "amendments",
    cap: 500,
    pending: (r) => s(r.status) === "REQUESTED",
    item: (r) => ({ id: s(r.id), number: pick(r, "amendment_no"), what: `PO amendment on ${s(r.po_number)}: ${s(r.reason)}`, status: s(r.status), requestedAt: s(r.created_at) }),
    approve: (r) => ({ method: "PATCH", path: `/api/scm/po-amendments/${enc(s(r.id))}/approve`, body: {} }),
    reject: (r, reason) => needReason(reason, { method: "PATCH", path: `/api/scm/po-amendments/${enc(s(r.id))}/reject`, body: { reason } }),
  },
  {
    kind: "announcement",
    list: "/api/announcements",
    rows: "data",
    pending: (r) => pick(r, "approval_status", "approvalStatus") === "PENDING_APPROVAL",
    item: (r) => ({ id: s(r.id), number: pick(r, "ref_no", "refNo"), what: `announcement: ${s(r.title)}`, status: "PENDING_APPROVAL", requestedAt: pick(r, "created_at", "createdAt") }),
    approve: (r) => ({ method: "POST", path: `/api/announcements/${enc(s(r.id))}/approve`, body: {} }),
    reject: (r, reason) => needReason(reason, { method: "POST", path: `/api/announcements/${enc(s(r.id))}/reject`, body: { reason } }),
  },
  {
    kind: "hr_penalty",
    list: "/api/hr/penalties",
    rows: "penalties",
    pending: (r) => s(r.status) === "PENDING_APPROVAL",
    item: (r) => ({ id: s(r.id), number: s(r.penaltyNo), what: `penalty ${s(r.penaltyNo)} on ${s(r.date)}: ${s(r.reason)}`, status: s(r.status), requestedAt: s(r.date) }),
    approve: (r) => ({ method: "POST", path: `/api/hr/penalties/${enc(s(r.id))}/approve`, body: {} }),
    reject: (r, reason) => needReason(reason, { method: "POST", path: `/api/hr/penalties/${enc(s(r.id))}/reject`, body: { reason } }),
  },
  {
    kind: "sales_change_request",
    list: "/api/sales/entries/change-requests",
    rows: "requests",
    cap: 200,
    pending: (r) => s(r.status) === "pending",
    item: (r) => ({ id: s(r.id), number: s(r.doc_no), what: `change to sale ${s(r.doc_no)} (${s(r.customer_name)}): ${s(r.summary)}`, status: s(r.status), requestedAt: s(r.created_at) }),
    approve: (r, reason) => ({ method: "POST", path: `/api/sales/entries/change-requests/${enc(s(r.id))}/approve`, body: reason ? { note: reason } : {} }),
    reject: (r, reason) => ({ method: "POST", path: `/api/sales/entries/change-requests/${enc(s(r.id))}/reject`, body: reason ? { note: reason } : {} }),
  },
  {
    kind: "payment_backdate",
    list: "/api/scm/payment-backdate-requests",
    rows: "requests",
    cap: 500,
    pending: (r) => s(r.status) === "REQUESTED",
    item: (r) => ({ id: s(r.id), number: s(r.so_doc_no), what: `backdated payment on ${s(r.so_doc_no)}, paid ${s(r.paid_at)} by ${s(r.method)}: ${s(r.reason)}`, status: s(r.status), requestedAt: s(r.created_at) }),
    approve: (r, reason) => ({ method: "POST", path: `/api/scm/payment-backdate-requests/${enc(s(r.id))}/approve`, body: reason ? { note: reason } : {} }),
    reject: (r, reason) => ({ method: "POST", path: `/api/scm/payment-backdate-requests/${enc(s(r.id))}/reject`, body: reason ? { note: reason } : {} }),
  },
  voucherSource("check"),
  voucherSource("approve"),
  {
    kind: "mail_address_request",
    list: "/api/mail-center/mail-host/requests",
    rows: "requests",
    pending: () => true,
    item: (r) => ({ id: s(r.id), number: s(r.address), what: `mail address ${s(r.address)} for ${s(r.name)}`, status: "requested", requestedAt: s(r.createdAt) }),
    approve: (r) => ({ method: "POST", path: `/api/mail-center/mail-host/requests/${enc(s(r.id))}/approve`, body: {} }),
    reject: (r, reason) => ({ method: "POST", path: `/api/mail-center/mail-host/requests/${enc(s(r.id))}/reject`, body: reason ? { reason } : {} }),
  },
];

const rowsOf = (r: DocRead, key: string): Obj[] => (r.ok && Array.isArray(obj(r.value)[key]) ? (obj(r.value)[key] as unknown[]).map(obj) : []);

const kindWords = (kind: string): string => kind.replace(/_/g, " ");

/** What waits for this person's decision, read as them. `notOpen` = lists they may not open; `incomplete` = lists that failed to load or show only part, so the count is not the whole truth. */
export type PendingRead = { items: PendingItem[]; notOpen: string[]; incomplete: string[] };

export async function pendingApprovals(deps: Pick<RouteWriteDeps, "read" | "user">, company: string | null): Promise<PendingRead> {
  const lists = new Map<string, Promise<DocRead>>();
  const items: PendingItem[] = [];
  const notOpen: string[] = [];
  const incomplete: string[] = [];
  for (const src of APPROVAL_SOURCES) {
    if (src.needs && !hasPermission(deps.user.permissions_set, src.needs)) {
      notOpen.push(kindWords(src.kind));
      continue;
    }
    const asked = lists.get(src.list) ?? deps.read(src.list, company);
    lists.set(src.list, asked);
    const r = await asked;
    if (!r.ok && (r.status === 401 || r.status === 403)) {
      notOpen.push(kindWords(src.kind));
      continue;
    }
    if (!r.ok || !Array.isArray(obj(r.value)[src.rows])) {
      incomplete.push(`${kindWords(src.kind)} (the list could not be loaded)`);
      continue;
    }
    const waiting = rowsOf(r, src.rows).filter(src.pending);
    for (const row of waiting) items.push({ kind: src.kind, ...src.item(row) });
    const total = src.waitingInErp?.(obj(r.value)) ?? waiting.length;
    if (src.cap && rowsOf(r, src.rows).length >= src.cap) incomplete.push(`${kindWords(src.kind)} (only the newest ${src.cap} are read, so an older one may be waiting)`);
    if (total > waiting.length) incomplete.push(`${kindWords(src.kind)} (${total - waiting.length} more are waiting than the list shows)`);
  }
  const cancels = await (lists.get(CANCEL_LIST) ?? deps.read(CANCEL_LIST, company));
  const elsewhere = rowsOf(cancels, "requests").filter((r) => !CANCEL_DOCS.includes(s(r.doc_type))).length;
  if (elsewhere) incomplete.push(`cancel requests on delivery orders (${elsewhere} waiting; look at them in the ERP, they cannot be decided from here)`);
  return { items, notOpen, incomplete };
}

const out = (text: string, isError: boolean, status: number, target: string): RouteOut => ({ text, isError, status, note: isError ? text.slice(0, 120) : "", target });

/** approve / reject {kind, id}: find the item in its list as the person, then the one propose pipeline (high tier: the person's Approve in the ERP runs it). */
export async function proposeDecision(deps: RouteWriteDeps, decision: "approve" | "reject", args: Obj, company: string | null): Promise<RouteOut> {
  const kind = s(args.kind).trim();
  const id = s(args.id).trim();
  const reason = s(args.reason).trim().slice(0, 1000);
  const src = APPROVAL_SOURCES.find((x) => x.kind === kind);
  if (!src || !id) return out(`Give kind and id from pending_approvals. Kinds: ${APPROVAL_SOURCES.map((x) => x.kind).join(", ")}.`, true, 400, decision);
  if (src.needs && !hasPermission(deps.user.permissions_set, src.needs)) return out(`You may not ${src.kind.endsWith("check") ? "check" : "approve"} payment vouchers in the ERP.`, true, 403, decision);
  const r = await deps.read(src.list, company);
  if (!r.ok) return out(`You may not open the ${kind.replace(/_/g, " ")} list in the ERP (HTTP ${r.status}).`, true, r.status, decision);
  const row = rowsOf(r, src.rows).filter(src.pending).find((x) => src.item(x).id === id);
  if (!row) return out(`${kind.replace(/_/g, " ")} ${id} is not waiting for a decision that you can see (decided already, or not in your scope).`, true, 404, decision);
  const call = decision === "approve" ? src.approve(row, reason) : src.reject(row, reason);
  if (typeof call === "string") return out(call, true, 400, decision);
  return proposeRouteChange(deps, { ...call, company, beforePath: null, title: `${decision === "approve" ? "Approve" : "Reject"} ${src.item(row).what}` });
}

/** Where a high-risk AI change on the person's approval list stands. Done = approved and run; failed = approved but the ERP refused it; check = approved, but nobody can say whether it went through; running / stopped = an approved bulk change with rows left. */
export type ApprovalState = "waiting" | "running" | "stopped" | "done" | "failed" | "check" | "rejected" | "expired";

/** One field of a high-risk change: its value when proposed and the value the change sends. */
export type ApprovalPair = { field: string; before: string; after: string };

/** One row of the Approvals page, from mcp_pending_actions, for the person's own items only. */
export type ApprovalView = {
  id: string;
  state: ApprovalState;
  title: string;
  module: string;
  tier: "high" | "normal";
  company: string;
  pairs: ApprovalPair[];
  lines: string[];
  createdAt: string;
  expiresAt: string;
  decidedAt: string;
  result: string;
  attach?: { kind: string; id: string };
  file?: { name: string; mime: string; bytes: number; image: boolean };
  typed?: { key: string; label: string; rule: string };
  bulk?: { total: number; done: number; failed: number; uncertain: number; left: number; job: boolean; rows: { row: number; ok: boolean; text: string }[] };
  orders?: SittingOrder[];
  canContinue?: boolean;
  canRetry?: boolean;
  retriedAs?: string;
};

/** Outcomes that put a row on the approval list at some point: waiting, then the person's click and how the run ended. */
export const LISTED_OUTCOMES = ["awaiting_approval", "approved", "rejected", "cancelled", "done", "failed"] as const;

const isoOf = (v: unknown): string => (v instanceof Date ? v.toISOString() : v === null || v === undefined ? "" : String(v));

const mayHaveLanded = (payload: Obj, note: string, saved: readonly BulkRowResult[]): boolean =>
  payload.bulk === true ? saved.some(rowNotKnown) : isUnknownOutcome(note) || unknownStatus(Number(/^HTTP (\d{3})$/.exec(note)?.[1] ?? 0));

/** The state of one row at `now`: an unused waiting row past its expiry is expired, never waiting. */
export function approvalState(r: Obj, now: number): ApprovalState | null {
  const outcome = s(r.outcome);
  if (outcome === "awaiting_approval") return !r.used_at && Date.parse(isoOf(r.expires_at)) > now ? "waiting" : "expired";
  if (outcome === "rejected" || outcome === "cancelled") return "rejected";
  if (outcome === "approved" || outcome === "done") return "done";
  if (outcome === "failed") return "failed";
  return null;
}

export const parsed = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
};

const namesOf = (payload: Obj): Record<string, string> => Object.fromEntries(Object.entries(obj(payload.names)).map(([k, v]) => [k, s(v)]));

type SplitPairs = { changed: ApprovalPair[]; all: ApprovalPair[]; same: string[] };

/** Before -> after of the fields the change sends whose value moves: before from the fingerprint stored at proposal ("(new record)" when it creates one); a list or table is opened up into the rows and cells that change. */
export const approvalPairs = (payload: Obj): ApprovalPair[] => splitPairs(payload).changed;

/** The same pairs with the unchanged ones kept (`all`), and the names of the fields left as they are (`same`). A field whose value was not read is never one of them. */
export function splitPairs(payload: Obj): SplitPairs {
  const body = obj(payload.body);
  const fp = payload.fingerprint && typeof payload.fingerprint === "object" ? (payload.fingerprint as Record<string, unknown>) : null;
  const names = namesOf(payload);
  const method = s(payload.method);
  const route = matchRoute(method, s(payload.path))?.route ?? null;
  if (/\/reject$/.test(s(payload.path))) {
    const decided = Object.keys(body).map((field) => ({ field, before: "(your decision)", after: show(body[field]) }));
    return { changed: decided, all: decided, same: [] };
  }
  const named = (Array.isArray(payload.reviewPairs) ? payload.reviewPairs.map(obj) : []).map((x) => ({ field: s(x.field), before: s(x.before), after: s(x.after) }));
  const sent = Object.keys(body).filter((field) => !(named.length && route?.reviewShows?.includes(field)));
  const unread = relayBefore(payload) ?? (route && !creates(route, s(payload.beforePath) || null) ? "(not read: check it in the ERP)" : "(new record)");
  const plain = sent.map((field) => {
    if (!fp) return { field, same: false, pairs: [{ field, before: unread, after: show(inNames(names, body[field])) }] };
    const was = typeof fp[field] === "string" ? parsed(fp[field] as string) : undefined;
    const pairs = fieldPairs(route, field, was, body[field], names);
    const untouched = was !== undefined && sameStored(was, body[field]) && pairs.every((p) => p.before === p.after || p.after === "no change");
    return { field, same: untouched, pairs };
  });
  return {
    changed: [...named, ...plain.filter((x) => !x.same).flatMap((x) => x.pairs)],
    all: [...named, ...plain.flatMap((x) => x.pairs)],
    same: plain.filter((x) => x.same && x.pairs.length > 0).map((x) => spaced(x.field)),
  };
}

/**
 * What a step that hangs on a record an earlier step opens has in place of a before value. It is NOT "(new
 * record)": that record is opened by the earlier step, not by this one, and saying so put "a new record is
 * created" next to "it hangs on the record step 1 opens" on the same card (owner 2026-12-24).
 */
const relayBefore = (payload: Obj): string | null => {
  const n = relayStepOf(payload);
  return n ? `(not read yet: step ${n} opens it)` : null;
};

/** One bulk change's rows, or one job's steps, as before -> after pairs, the field named by its row and record. */
export function bulkPairs(payload: Obj): ApprovalPair[] {
  const rows = Array.isArray(payload.rows) ? payload.rows.map(obj) : [];
  const Part = partOf(payload) === "step" ? "Step" : "Row";
  return rows.flatMap((r, i) => {
    const hit = matchRoute(s(r.method), s(r.path));
    /* A step that OPENS a record has no id to show yet, and the collection's own name ("assr") is not one, so it
       shows none. Every other row keeps the name it had, the settings-style routes that match with no :param at
       all included: dropping that blanked the Record column of the Excel download (owner 2026-12-24). */
    const opensTheRecord = hit ? creates(hit.route, s(r.beforePath) || null) : false;
    const hangs = relayStepOf(r);
    /* A step that hangs on a record an earlier step opens has no id yet, and {step1} is not one, so the column
       says where it will hang instead of showing the reference raw (owner 2026-12-24). */
    const id = hangs ? `on what step ${hangs} opens` : opensTheRecord ? "" : (Object.values(hit?.params ?? {}).at(-1) ?? s(r.path).split("/").filter(Boolean).at(-1) ?? "");
    const split = splitPairs(r);
    const shown = !split.changed.length && split.same.length ? [{ field: "changes", before: "as now", after: "no change" }] : split.changed;
    return shown.map((p) => ({ ...p, field: `${Part} ${i + 1}${id ? ` ${id}` : ""}: ${p.field}` }));
  });
}

const rowStaysLines = (rows: unknown[], part: "Row" | "Step"): string[] => rows.flatMap((r, i) => staysLines(obj(r)).map((l) => `${part} ${i + 1}: ${l}`));

function inCardOrder(pairs: ApprovalPair[], summary: string): ApprovalPair[] {
  const at = (p: ApprovalPair): number => {
    const i = summary.indexOf(`\n- ${p.field}: `);
    return i < 0 ? Number.MAX_SAFE_INTEGER : i;
  };
  return [...pairs].sort((x, y) => at(x) - at(y));
}

/** The one line a waiting change goes by, wherever it is named. */
export function approvalTitle(payload: Obj, storedSummary: string): string {
  const summary = typeof payload.summary === "string" ? payload.summary : storedSummary;
  return payload.bulk === true || payload.upload ? summary.split("\n")[0] : headlineOf({ ...payload, summary });
}

/** An email or reply waiting to leave the company, as the page shows it: who it goes to and every word of it. Its own person only; it is never handed to a stand-in. */
function mailView(r: Obj, now: number): ApprovalView | null {
  const payload = obj(parsed(s(r.payload_json)));
  const state = approvalState(r, now);
  if (!state) return null;
  const body = obj(payload.body);
  const list = outsideRecipients(s(r.kind), body);
  const [head, ...rest] = (typeof payload.summary === "string" ? payload.summary : s(r.summary)).split("\n");
  const told = (key: string) => rest.find((l) => l.startsWith(`${key}: `))?.slice(key.length + 2) ?? "";
  const names = (v: unknown) => (Array.isArray(v) ? v.map(s).filter(Boolean).join(", ") : s(v));
  const shown: [string, string][] = [["To", names(body.to)], ["Cc", names(body.cc)], ["Subject", s(body.subject) || told("Subject")], ["Message", s(body.text)]];
  return {
    id: s(r.id),
    state,
    title: list.length ? `Send an email outside the company to ${list.join(", ")}` : head,
    module: "mail",
    tier: "high",
    company: s(payload.company),
    pairs: shown.filter(([, after]) => after).map(([field, after]) => ({ field, before: "(new record)", after })),
    lines: rest.filter((l) => /^(Thread|From|From mailbox|Replying to): /.test(l)),
    createdAt: isoOf(r.created_at),
    expiresAt: isoOf(r.expires_at),
    decidedAt: state === "waiting" || state === "expired" ? "" : isoOf(r.used_at),
    result: state === "waiting" || state === "expired" ? "" : s(r.outcome_note),
  };
}

/** A stored row as the page shows it; null when it never reached the approval list (normal tier, or not a route write). */
export function approvalView(r: Obj, now: number, saved: readonly BulkRowResult[] = []): ApprovalView | null {
  if (isMailKind(s(r.kind))) return mailView(r, now);
  if (s(r.kind) !== "route") return null;
  const payload = obj(parsed(s(r.payload_json)));
  if (payload.tier !== "high") return null;
  const total = payload.bulk === true ? bulkRowsOf(payload).length : 0;
  const ended = approvalState(r, now);
  if (!ended) return null;
  const usedAt = isoOf(r.used_at);
  const state = total && s(r.outcome) === "approved" ? bulkRunState(usedAt, saved, now) : ended === "failed" && mayHaveLanded(payload, s(r.outcome_note), saved) ? "check" : ended;
  const p = bulkProgress(total, saved);
  const retriedAs = s(r.retried_as);
  const summary = typeof payload.summary === "string" ? payload.summary : s(r.summary);
  const rest = summary.split("\n").slice(1);
  const a = obj(payload.attach);
  const up = pendingFileOf(payload);
  return {
    id: s(r.id),
    state,
    title: approvalTitle(payload, s(r.summary)),
    module: s(payload.module),
    tier: "high",
    company: s(payload.company),
    pairs: payload.bulk === true ? bulkPairs(payload) : inCardOrder(approvalPairs(payload), summary),
    lines: isJobPayload(payload)
      ? [...rowNoteLines(bulkRowsOf(payload), "step"), ...rowStaysLines(bulkRowsOf(payload), "Step"), ...jobTwinLines(bulkRowsOf(payload)), ...JOB_PARTIAL_LINES, ...jobRelayLines(bulkRowsOf(payload)), ...jobUndoLines(bulkRowsOf(payload))]
      : isSittingPayload(payload)
        ? [...SITTING_LINES]
        : payload.bulk === true
        ? [...rowNoteLines(bulkRowsOf(payload), "row"), ...rowStaysLines(bulkRowsOf(payload), "Row")]
        : payload.upload
          ? rest
          : pageLines(payload, summary),
    createdAt: isoOf(r.created_at),
    expiresAt: isoOf(r.expires_at),
    decidedAt: state === "waiting" || state === "expired" ? "" : usedAt,
    result: state === "done" || state === "failed" || state === "check" || state === "rejected" ? s(r.outcome_note) : "",
    ...(typeof a.kind === "string" && typeof a.id === "string" ? { attach: { kind: a.kind, id: a.id } } : {}),
    ...(up ? { file: up } : {}),
    ...(typeof obj(payload.typed).key === "string" ? { typed: { key: s(obj(payload.typed).key), label: s(obj(payload.typed).label), rule: s(obj(payload.typed).rule) } } : {}),
    ...(total
      ? { bulk: { total, done: p.done.length, failed: p.failed.length, uncertain: p.uncertain.length, left: p.notRun.length, job: isJobPayload(payload), rows: saved.map((x) => ({ row: x.row, ok: x.ok, text: x.text })) } }
      : {}),
    ...(isSittingPayload(payload) ? { orders: sittingOrders(payload, saved) } : {}),
    ...(state === "stopped" && Date.parse(usedAt) > now - BULK_CONTINUE_MS ? { canContinue: true } : {}),
    ...(state !== "waiting" && !whyNoRetry({ outcome: s(r.outcome), usedAt, expiresAt: isoOf(r.expires_at), retriedAs, payload, rows: saved }, now) ? { canRetry: true } : {}),
    ...(retriedAs ? { retriedAs } : {}),
  };
}

/**
 * The file an upload card carries, so the page can SHOW it before the person approves: its name, its type, its
 * size, and whether it is an image the page can render. The bytes themselves never travel with the list (a 5 MB
 * photo on twenty rows would be a 100 MB answer): the page fetches them one at a time from the card's own file
 * endpoint (owner 2026-12-24).
 */
export function pendingFileOf(payload: Obj): { name: string; mime: string; bytes: number; image: boolean } | null {
  const u = obj(payload.upload);
  const b64 = s(u.b64);
  if (!b64) return null;
  const mime = s(u.mime).toLowerCase();
  return { name: s(u.fileName), mime, bytes: Math.floor((b64.length * 3) / 4), image: mime.startsWith("image/") };
}

/** How far back the page lists decided items. */
export const APPROVAL_HISTORY_DAYS = 30;

type Db = { prepare(sql: string): { bind(...a: unknown[]): { all<T = Record<string, unknown>>(): Promise<{ results: T[] }> } } };

/** The person's own high-risk AI changes from the last 30 days, newest first, each with its state. */
export async function approvalHistory(db: Db, userId: number, now: number): Promise<ApprovalView[]> {
  const r = await db
    .prepare(
      `SELECT id, kind, payload_json, summary, created_at, expires_at, used_at, outcome, outcome_note, retried_as FROM mcp_pending_actions
        WHERE user_id = ? AND kind IN ('route', 'email', 'mail_reply') AND created_at > ? AND outcome IN (${LISTED_OUTCOMES.map(() => "?").join(", ")})
        ORDER BY created_at DESC LIMIT 300`,
    )
    .bind(userId, new Date(now - APPROVAL_HISTORY_DAYS * 86_400_000).toISOString(), ...LISTED_OUTCOMES)
    .all<Record<string, unknown>>();
  const saved = await bulkRowsFor(db as Parameters<typeof bulkRowsFor>[0], r.results.filter((row) => row.used_at && /"bulk"\s*:\s*true/.test(s(row.payload_json))).map((row) => s(row.id)));
  return r.results.map((row) => approvalView(row, now, saved.get(s(row.id)))).filter((v): v is ApprovalView => v !== null);
}

/** The page filter a state sits under: a bulk change with rows left still needs the person, so it stays under Waiting. */
export const filterOf = (state: ApprovalState): "waiting" | "done" | "rejected" | "expired" => (state === "failed" || state === "check" ? "done" : state === "running" || state === "stopped" ? "waiting" : state);

/** Count per page filter: Done holds done, failed and check. */
export function approvalCounts(items: readonly ApprovalView[]): Record<"waiting" | "done" | "rejected" | "expired", number> {
  const n = { waiting: 0, done: 0, rejected: 0, expired: 0 };
  for (const it of items) n[filterOf(it.state)] += 1;
  return n;
}

const myClock = (iso: string): string => fmtDateTime(iso);

/** Why a change could not be approved, in words the person can act on; row is the stored row by id, whoever owns it. */
export function whyNotWaiting(row: Obj | null, userId: number, now: number): string {
  if (!row) return "Not found: it is older than 30 days or the link is wrong. Ask the AI to prepare it again.";
  if (Number(row.user_id) !== userId) return "This change is someone else's: only the person whose AI connection asked for it can approve it.";
  const outcome = s(row.outcome);
  if (outcome === "approved" || outcome === "done" || outcome === "failed") return "Approved earlier and run.";
  if (outcome === "rejected") return "Rejected earlier: nothing was changed.";
  if (outcome === "cancelled") return "Stopped earlier: nothing was changed.";
  if (outcome !== "awaiting_approval") return "Not confirmed in the chat yet: tell the AI yes there first, then it appears here.";
  const exp = isoOf(row.expires_at);
  if (Date.parse(exp) <= now) return `Expired at ${myClock(exp)} (Malaysia time). Nothing was changed. Ask the AI to prepare it again.`;
  return "No longer waiting: it was decided just now.";
}

/** The most items one bulk Approve / Reject takes. */
export const BULK_MAX = 20;

/** How one item of a bulk decision ended. */
export type BulkResult = { id: string; ok: boolean; done: boolean; message: string; more?: boolean };

/** What bulkDecide needs: take one waiting item (single use), run an approved one as the person, and audit a rejection. */
export type BulkDeps = {
  attachOf(id: string): Promise<boolean>;
  take(id: string, outcome: "approved" | "rejected"): Promise<PendingAction | null>;
  why(id: string): Promise<string>;
  run(row: PendingAction): Promise<{ ok: boolean; status: number; text: string; more?: boolean }>;
  rejected(id: string, summary: string): Promise<void>;
};

/** The ids of a bulk request: strings, no duplicates, at most BULK_MAX; null when the request is not that. */
export function bulkIds(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > BULK_MAX) return null;
  const ids = raw.map((x) => (typeof x === "string" ? x.trim() : ""));
  if (ids.some((x) => !/^mcpx_[A-Za-z0-9_-]{1,64}$/.test(x))) return null;
  return [...new Set(ids)];
}

/**
 * Approve or Reject several of the person's waiting items, one after another, each exactly as its own click
 * would: taken once, an approved one run as the person with every check again, each audited. A change whose PDF
 * the ERP makes at Approve is left waiting: it is approved on its own.
 */
export async function bulkDecide(deps: BulkDeps, ids: readonly string[], decision: "approve" | "reject"): Promise<BulkResult[]> {
  const out: BulkResult[] = [];
  for (const id of ids) {
    if (decision === "approve" && (await deps.attachOf(id))) {
      out.push({ id, ok: false, done: false, message: "Not done: this one needs its own click: it attaches a PDF the ERP makes, or you type a password or PIN on it. Approve it on its own." });
      continue;
    }
    const row = await deps.take(id, decision === "approve" ? "approved" : "rejected");
    if (!row) {
      out.push({ id, ok: false, done: false, message: await deps.why(id) });
      continue;
    }
    if (decision === "reject") {
      await deps.rejected(row.id, row.summary);
      out.push({ id, ok: true, done: false, message: "Rejected. Nothing was changed." });
      continue;
    }
    const r = await deps.run(row);
    out.push({ id, ok: r.ok, done: r.ok && !r.more, message: r.text, ...(r.more ? { more: true } : {}) });
  }
  return out;
}
