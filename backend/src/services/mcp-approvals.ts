import type { DocRead } from "./mcp-get-document";
import { proposeRouteChange, type RouteOut, type RouteWriteDeps } from "./mcp-route-writes";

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
  list: string;
  rows: string;
  pending: (r: Obj) => boolean;
  item: (r: Obj) => Omit<PendingItem, "kind">;
  approve: (r: Obj, reason: string) => Call | string;
  reject: (r: Obj, reason: string) => Call | string;
};

const needReason = (reason: string, call: Call): Call | string => (reason ? call : "Give the reason: the person who asked needs to know why.");

const cancelSource = (kind: string, docType: string, base: string): Source => ({
  kind,
  list: "/api/scm/cancel-requests",
  rows: "requests",
  pending: (r) => s(r.doc_type) === docType,
  item: (r) => ({ id: s(r.doc_key), number: s(r.doc_key), what: `cancel ${docType} ${s(r.doc_key)}: ${s(r.reason)}`, status: s(r.status), requestedAt: s(r.requested_at) }),
  approve: (r, reason) => ({ method: "POST", path: `${base}/${enc(s(r.doc_key))}/cancel-request/approve`, body: reason ? { remark: reason } : {} }),
  reject: (r, reason) => needReason(reason, { method: "POST", path: `${base}/${enc(s(r.doc_key))}/cancel-request/reject`, body: { reason } }),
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
    pending: (r) => s(r.status) in SO_AMENDMENT_STEP,
    item: (r) => ({ id: s(r.id), number: pick(r, "amendment_no"), what: `SO amendment on ${s(r.so_doc_no)} (${SO_AMENDMENT_STEP[s(r.status)] === "approve-so" ? "SO revision" : "PO revision"}): ${s(r.reason)}`, status: s(r.status), requestedAt: s(r.created_at) }),
    approve: (r) => ({ method: "PATCH", path: `/api/scm/so-amendments/${enc(s(r.id))}/${SO_AMENDMENT_STEP[s(r.status)] ?? "approve-so"}`, body: {} }),
    reject: (r, reason) => needReason(reason, { method: "PATCH", path: `/api/scm/so-amendments/${enc(s(r.id))}/reject`, body: { reason } }),
  },
  {
    kind: "po_amendment",
    list: "/api/scm/po-amendments",
    rows: "amendments",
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
    pending: (r) => s(r.status) === "pending",
    item: (r) => ({ id: s(r.id), number: s(r.doc_no), what: `change to sale ${s(r.doc_no)} (${s(r.customer_name)}): ${s(r.summary)}`, status: s(r.status), requestedAt: s(r.created_at) }),
    approve: (r, reason) => ({ method: "POST", path: `/api/sales/entries/change-requests/${enc(s(r.id))}/approve`, body: reason ? { note: reason } : {} }),
    reject: (r, reason) => ({ method: "POST", path: `/api/sales/entries/change-requests/${enc(s(r.id))}/reject`, body: reason ? { note: reason } : {} }),
  },
  {
    kind: "payment_backdate",
    list: "/api/scm/payment-backdate-requests",
    rows: "requests",
    pending: (r) => s(r.status) === "REQUESTED",
    item: (r) => ({ id: s(r.id), number: s(r.so_doc_no), what: `backdated payment on ${s(r.so_doc_no)}, paid ${s(r.paid_at)} by ${s(r.method)}: ${s(r.reason)}`, status: s(r.status), requestedAt: s(r.created_at) }),
    approve: (r, reason) => ({ method: "POST", path: `/api/scm/payment-backdate-requests/${enc(s(r.id))}/approve`, body: reason ? { note: reason } : {} }),
    reject: (r, reason) => ({ method: "POST", path: `/api/scm/payment-backdate-requests/${enc(s(r.id))}/reject`, body: reason ? { note: reason } : {} }),
  },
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

/** Everything waiting for this person's decision, read as them; a list they may not open is left out. */
export async function pendingApprovals(read: RouteWriteDeps["read"], company: string | null): Promise<PendingItem[]> {
  const lists = new Map<string, Promise<DocRead>>();
  const items: PendingItem[] = [];
  for (const src of APPROVAL_SOURCES) {
    if (!lists.has(src.list)) lists.set(src.list, read(src.list, company));
    const r = await lists.get(src.list);
    if (!r) continue;
    for (const row of rowsOf(r, src.rows).filter(src.pending)) items.push({ kind: src.kind, ...src.item(row) });
  }
  return items;
}

const out = (text: string, isError: boolean, status: number, target: string): RouteOut => ({ text, isError, status, note: isError ? text.slice(0, 120) : "", target });

/** approve / reject {kind, id}: find the item in its list as the person, then the one propose pipeline (high tier: the person's Approve in the ERP runs it). */
export async function proposeDecision(deps: RouteWriteDeps, decision: "approve" | "reject", args: Obj, company: string | null): Promise<RouteOut> {
  const kind = s(args.kind).trim();
  const id = s(args.id).trim();
  const reason = s(args.reason).trim().slice(0, 1000);
  const src = APPROVAL_SOURCES.find((x) => x.kind === kind);
  if (!src || !id) return out(`Give kind and id from pending_approvals. Kinds: ${APPROVAL_SOURCES.map((x) => x.kind).join(", ")}.`, true, 400, decision);
  const r = await deps.read(src.list, company);
  if (!r.ok) return out(`You may not open the ${kind.replace(/_/g, " ")} list in the ERP (HTTP ${r.status}).`, true, r.status, decision);
  const row = rowsOf(r, src.rows).filter(src.pending).find((x) => src.item(x).id === id);
  if (!row) return out(`${kind.replace(/_/g, " ")} ${id} is not waiting for a decision that you can see (decided already, or not in your scope).`, true, 404, decision);
  const call = decision === "approve" ? src.approve(row, reason) : src.reject(row, reason);
  if (typeof call === "string") return out(call, true, 400, decision);
  return proposeRouteChange(deps, { ...call, company, beforePath: null, title: `${decision === "approve" ? "Approve" : "Reject"} ${src.item(row).what}` });
}
