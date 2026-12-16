import { MAX_TEXT_CHARS, pickDocumentHit, type DocRead } from "./mcp-get-document";
import { docTitle, fetchKind, parseFetchId, typeWord } from "./mcp-quick";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (v == null ? "" : String(v).trim());
const enc = encodeURIComponent;

/** The ERP route that serves each document type's history, read as the signed-in person. */
export const HISTORY_ROUTES: Record<string, (id: string) => string> = {
  sales_order: (id) => `/api/scm/mfg-sales-orders/${enc(id)}/audit-log`,
  purchase_order: (id) => `/api/scm/entity-audit-log/PURCHASE_ORDER/${enc(id)}`,
  grn: (id) => `/api/scm/entity-audit-log/GRN/${enc(id)}`,
  delivery_order: (id) => `/api/scm/entity-audit-log/DELIVERY_ORDER/${enc(id)}`,
  sales_invoice: (id) => `/api/scm/entity-audit-log/SALES_INVOICE/${enc(id)}`,
  purchase_invoice: (id) => `/api/scm/entity-audit-log/PURCHASE_INVOICE/${enc(id)}`,
  credit_note: (id) => `/api/scm/entity-audit-log/CREDIT_NOTE/${enc(id)}`,
  payment_voucher: (id) => `/api/scm/entity-audit-log/PAYMENT_VOUCHER/${enc(id)}`,
  consignment_order: (id) => `/api/scm/entity-audit-log/CONSIGNMENT_ORDER/${enc(id)}`,
  consignment_note: (id) => `/api/scm/entity-audit-log/CONSIGNMENT_NOTE/${enc(id)}`,
  consignment_return: (id) => `/api/scm/entity-audit-log/CONSIGNMENT_RETURN/${enc(id)}`,
  pc_order: (id) => `/api/scm/entity-audit-log/PC_ORDER/${enc(id)}`,
  pc_receive: (id) => `/api/scm/entity-audit-log/PC_RECEIVE/${enc(id)}`,
  pc_return: (id) => `/api/scm/entity-audit-log/PC_RETURN/${enc(id)}`,
  receipt: (id) => `/api/scm/entity-audit-log/RECEIPT/${enc(id)}`,
  assr_case: (id) => `/api/assr/${enc(id)}`,
};

const DETAIL_ROUTES: Record<string, (id: string) => string> = {
  consignment_order: (id) => `/api/scm/consignment-orders/${enc(id)}`,
  consignment_note: (id) => `/api/scm/consignment-notes/${enc(id)}`,
  consignment_return: (id) => `/api/scm/consignment-returns/${enc(id)}`,
  pc_order: (id) => `/api/scm/purchase-consignment-orders/${enc(id)}`,
  pc_receive: (id) => `/api/scm/purchase-consignment-receives/${enc(id)}`,
  pc_return: (id) => `/api/scm/purchase-consignment-returns/${enc(id)}`,
  receipt: (id) => `/api/scm/receipts/${enc(id)}`,
};

/** An exact-number search hit among the history kinds the document tools do not open (consignment, receipts). */
export function historyHit(searchBody: unknown, number: string): { type: string; id: string } | null {
  const want = number.toLowerCase().replace(/\s+/g, "");
  const hits = arr(obj(searchBody).hits).map(obj).filter((h) => Object.prototype.hasOwnProperty.call(DETAIL_ROUTES, str(h.type)) && str(h.id));
  const exact = hits.filter((h) => [str(h.title), str(h.id), ...str(h.title).split(" · ")].some((t) => t.toLowerCase().replace(/\s+/g, "") === want));
  return exact.length === 1 ? { type: str(exact[0].type), id: str(exact[0].id) } : null;
}

/** A service case's timeline row (assr_activity) in the shared history shape. */
export function caseActivityRow(a: unknown): Obj {
  const r = obj(a);
  const from = r.from_value ?? null;
  const to = r.to_value ?? null;
  return {
    created_at: r.created_at,
    actor_name_snapshot: str(r.user_name),
    action: str(r.action),
    field_changes: from !== null || to !== null ? [{ field: str(r.action), from, to }] : [],
    source: str(r.source_channel),
    note: str(r.note),
  };
}

/** The history route for a document type, or null when none is kept. */
export function historyRoute(type: string): ((id: string) => string) | null {
  return Object.prototype.hasOwnProperty.call(HISTORY_ROUTES, type) ? HISTORY_ROUTES[type] : null;
}

/** An ISO time as Malaysia time (UTC+8, no daylight saving), "YYYY-MM-DD HH:MM MYT". Empty for an unreadable time. */
export function malaysiaTime(iso: unknown): string {
  const ms = Date.parse(str(iso));
  if (!Number.isFinite(ms)) return "";
  return `${new Date(ms + 8 * 3600_000).toISOString().slice(0, 16).replace("T", " ")} MYT`;
}

/** One history row as the reader wants it: when, who (and who really, for a login-as or a shared account), what changed. */
export function historyEntry(row: unknown, fieldHidden: (field: string) => boolean): Obj {
  const r = obj(row);
  const out: Obj = {
    when: malaysiaTime(r.created_at),
    who: str(r.actor_name_snapshot) || "not recorded",
    action: str(r.action),
  };
  if (str(r.impersonator_name)) out.reallyBy = `${str(r.impersonator_name)} (logged in as this user)`;
  if (str(r.acting_staff_name)) out.actingStaff = str(r.acting_staff_name);
  const changes = arr(r.field_changes).map(obj).filter((c) => str(c.field));
  if (changes.length) out.changes = changes.map((c) => (fieldHidden(str(c.field)) ? { field: str(c.field), hidden: "not shown to your role" } : { field: str(c.field), from: c.from ?? null, to: c.to ?? null }));
  if (str(r.status_snapshot)) out.statusAfter = str(r.status_snapshot);
  if (str(r.source)) out.source = str(r.source);
  if (str(r.note)) out.note = str(r.note);
  return out;
}

export type ChangeHistoryDeps = { read(path: string, query?: Record<string, unknown>): Promise<DocRead>; fieldHidden(field: string): boolean };
export type ChangeHistoryReply = { text: string; isError: boolean; status: number; note: string; target: string };

const DEFAULT_LIMIT = 100;

/**
 * change_history: a document's history by its number. The document itself is opened first, as the signed-in person,
 * so the history answers exactly when the document does (same permission, same company); then its history route.
 */
export async function runChangeHistory(deps: ChangeHistoryDeps, numberOrId: string, limitIn: unknown): Promise<ChangeHistoryReply> {
  const target = `history:${numberOrId}`.slice(0, 200);
  const fail = (text: string, status: number, note: string): ChangeHistoryReply => ({ text, isError: true, status, note, target });
  if (!numberOrId) return fail("Give a document number, e.g. HC-SO-2611-011 or a delivery order number.", 400, "");
  const limit = Number.isInteger(Number(limitIn)) && Number(limitIn) > 0 ? Math.min(Number(limitIn), 500) : DEFAULT_LIMIT;

  let type = "";
  let id = "";
  let number = "";
  const direct = parseFetchId(numberOrId);
  if (direct && historyRoute(direct.kind)) {
    type = direct.kind;
    id = direct.rowId;
  } else {
    const found = await deps.read("/api/search", { q: numberOrId });
    if (!found.ok) return fail(found.message, found.status, found.note);
    const picked = pickDocumentHit(found.value, numberOrId);
    const candidates = picked.candidates;
    const hit = picked.hit ?? historyHit(found.value, numberOrId);
    if (!hit) {
      return fail(candidates.length ? `Nothing is numbered exactly "${numberOrId}". Close matches: ${candidates.join("; ")}.` : `Nothing numbered "${numberOrId}" that you can open.`, 404, "not found");
    }
    type = hit.type;
    id = hit.id;
    number = numberOrId.trim();
  }
  const route = historyRoute(type);
  const detail = fetchKind(type)?.api ?? (Object.prototype.hasOwnProperty.call(DETAIL_ROUTES, type) ? DETAIL_ROUTES[type] : null);
  if (!route || !detail) {
    return fail(`${typeWord(type)} has no change history here. Kept for: ${Object.keys(HISTORY_ROUTES).map(typeWord).join(", ")}.`, 400, "no history kind");
  }

  const doc = await deps.read(detail(id));
  if (!doc.ok) return fail(doc.status === 401 || doc.status === 403 ? `You do not have permission to open this ${typeWord(type).toLowerCase()}, so its history is not shown.` : doc.message, doc.status, doc.note);
  let rows: unknown[];
  if (type === "assr_case") {
    rows = arr(obj(doc.value).activity).map(caseActivityRow);
  } else {
    const hist = await deps.read(route(id), { limit });
    if (!hist.ok) return fail(hist.message, hist.status, hist.note);
    rows = arr(obj(hist.value).entries);
  }
  const entries = rows.slice(0, limit).map((r) => historyEntry(r, deps.fieldHidden));
  const out: Obj = {
    document: docTitle(type, number || id, doc.value),
    times: "Malaysia time (MYT, UTC+8), newest first",
    count: entries.length,
    entries,
  };
  if (rows.length > limit) out.more = `First ${limit} of ${rows.length}; pass a larger limit (up to 500) for more.`;
  if (!entries.length) out.empty = "No change has been recorded for this document.";
  return { text: JSON.stringify(out).slice(0, MAX_TEXT_CHARS), isError: false, status: 200, note: `entries ${entries.length}`, target: `${target} -> ${type}:${id}`.slice(0, 200) };
}
