import type { DocRead } from "./mcp-get-document";
import type { RouteWriteRequest } from "./mcp-route-writes";
import type { SlotDeps, SlotOut } from "./mcp-tool-slots";

type Obj = Record<string, unknown>;
type Read = (path: string, query?: Obj) => Promise<DocRead>;

const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as unknown[]).map(obj) : []);
const s = (v: unknown): string => (v === undefined || v === null ? "" : String(v).trim());
const lc = (v: unknown): string => s(v).toLowerCase();
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/** The document kinds the tool turns into drafts: a supplier invoice -> DRAFT purchase invoice, a supplier DO -> DRAFT GRN. Both always high tier. */
export const DOC_KINDS = ["supplier_invoice", "supplier_do"] as const;
export type DocKind = (typeof DOC_KINDS)[number];

/** Limits of one document. */
export const INTAKE_CONFIG = { maxLines: 50, maxQty: 100_000 };

/** A date as printed, or null when it is not a real YYYY-MM-DD. */
export function ymd(v: unknown): string | null {
  const t = s(v);
  if (!YMD.test(t)) return null;
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t ? t : null;
}

/** RM as printed (number, "1,234.50", "RM 12") in sen, or null when unreadable or negative. */
export function toSen(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) : null;
  const t = s(v).replace(/rm/i, "").replace(/,/g, "").trim();
  return /^\d+(\.\d{1,2})?$/.test(t) ? Math.round(Number(t) * 100) : null;
}

/** One line as read from the paper, and what it matched on our PO. */
export type DraftLine = { line: number; read: { code: string; description: string; qty: number | null; unitPriceSen: number | null }; matched: { materialKind: string; itemCode: string; materialName: string; poItemId: string; supplierSku: string; poUnitPriceSen: number } | null; problem?: string };

/** What the document became when read against the ERP as the person. Nothing here is written. */
export type Draft = {
  kind: DocKind;
  supplier: { read: string; matched: { id: string; code: string; name: string } | null; problem?: string };
  documentNo: string;
  date: string | null;
  po: { read: string; matched: { id: string; poNumber: string } | null; problem?: string };
  lines: DraftLine[];
  unmatched: string[];
  ready: boolean;
};

const valueOf = (r: DocRead): Obj => (r.ok ? obj(r.value) : {});

async function readPo(read: Read, poNo: string): Promise<{ po: Obj; supplier: Obj; items: Obj[]; problem?: string }> {
  const r = await read(`/api/scm/mfg-purchase-orders/${encodeURIComponent(poNo)}`);
  if (!r.ok) return { po: {}, supplier: {}, items: [], problem: r.status === 403 ? "you don't have access to purchase orders" : r.status === 404 ? `no purchase order ${poNo} you can open` : `purchase order ${poNo} could not be read (${r.status})` };
  const v = valueOf(r);
  const po = obj(v.purchaseOrder);
  return { po, supplier: obj(po.supplier), items: arr(v.items) };
}

const COMPANY_WORDS = new Set(["sdn", "bhd", "berhad", "plt", "ltd", "co", "enterprise", "trading"]);

/** A supplier name as words: lower case, punctuation dropped, company-form words (Sdn Bhd, Berhad, PLT...) left out. */
export function nameTokens(v: unknown): string[] {
  return lc(v)
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((t) => t && !COMPANY_WORDS.has(t));
}

const runIn = (needle: string[], hay: string[]): boolean => needle.length > 0 && hay.some((_, i) => needle.every((t, j) => hay[i + j] === t));

/** Is the printed supplier the PO's supplier: its code exactly, or its name as whole words (at least 4 letters), never a stray substring. */
export function supplierMatches(printed: string, sup: { code?: unknown; name?: unknown }): boolean {
  if (!s(printed)) return false;
  if (s(sup.code) && lc(printed) === lc(sup.code)) return true;
  const p = nameTokens(printed);
  const n = nameTokens(sup.name);
  if (!p.length || !n.length) return false;
  const shorter = p.length <= n.length ? p : n;
  if (shorter.join(" ").length < 4) return false;
  return runIn(p, n) || runIn(n, p);
}

function lineOnPo(items: Obj[], code: string, description: string): Obj | null {
  const c = lc(code);
  const d = lc(description);
  const hits = items.filter((x) => (c && (lc(x.item_code) === c || lc(x.supplier_sku) === c)) || (!!d && (lc(x.material_name) === d || lc(x.description) === d)));
  const codes = new Set(hits.map((x) => lc(x.item_code)));
  return codes.size === 1 ? (hits[0] ?? null) : null;
}

/**
 * Reads what the AI app read off a supplier invoice against the ERP as the person: the PO it names, the supplier
 * on that PO and every line on that PO. Everything that did not match is listed; `ready` only when all of it did.
 */
export async function draftFromDocument(read: Read, args: Obj): Promise<{ ok: true; draft: Draft } | { ok: false; error: string; status: number }> {
  const kind = s(args.kind);
  if (!(DOC_KINDS as readonly string[]).includes(kind)) return { ok: false, error: `kind must be one of: ${DOC_KINDS.join(", ")}. A customer PO cannot be drafted through the AI yet.`, status: 400 };
  const raw = arr(args.lines);
  if (!raw.length) return { ok: false, error: "Give the lines read from the document: lines [{code, description, qty, unit_price_rm}].", status: 400 };
  if (raw.length > INTAKE_CONFIG.maxLines) return { ok: false, error: `At most ${INTAKE_CONFIG.maxLines} lines; split the document.`, status: 400 };
  const date = s(args.date) ? ymd(args.date) : null;
  if (s(args.date) && !date) return { ok: false, error: "Give date as YYYY-MM-DD.", status: 400 };
  const poNo = s(args.po_number).slice(0, 60);
  const printed = s(args.party).slice(0, 120);
  const isInvoice = kind === "supplier_invoice";
  const draft: Draft = { kind: kind as DocKind, supplier: { read: printed, matched: null }, documentNo: s(args.document_no).slice(0, 60), date, po: { read: poNo, matched: null }, lines: [], unmatched: [], ready: false };
  let items: Obj[] = [];
  if (!poNo) draft.po.problem = `no PO number was read; a supplier ${isInvoice ? "invoice" : "DO"} is drafted only against our own purchase order`;
  else {
    const got = await readPo(read, poNo);
    if (got.problem) draft.po.problem = got.problem;
    else {
      draft.po.matched = { id: s(got.po.id), poNumber: s(got.po.po_number) || poNo };
      items = got.items;
      if (supplierMatches(printed, got.supplier)) draft.supplier.matched = { id: s(got.supplier.id) || s(got.po.supplier_id), code: s(got.supplier.code), name: s(got.supplier.name) };
      else draft.supplier.problem = printed ? `"${printed}" is not the supplier on ${draft.po.matched.poNumber} (${s(got.supplier.name) || "unknown"})` : "no supplier name was read";
    }
  }
  if (draft.po.problem) draft.unmatched.push(`purchase order: ${draft.po.problem}`);
  if (draft.supplier.problem) draft.unmatched.push(`supplier: ${draft.supplier.problem}`);
  if (!draft.documentNo) draft.unmatched.push(`${isInvoice ? "invoice" : "DO"} number: none was read`);
  raw.forEach((it, i) => {
    const code = s(it.code).slice(0, 60);
    const description = s(it.description).slice(0, 120);
    const q = Number(it.qty);
    const qty = Number.isFinite(q) && q > 0 && q <= INTAKE_CONFIG.maxQty ? q : null;
    const unitPriceSen = toSen(it.unit_price_rm);
    const line: DraftLine = { line: i + 1, read: { code, description, qty, unitPriceSen }, matched: null };
    if (qty === null) line.problem = "no readable quantity";
    else if (isInvoice && unitPriceSen === null) line.problem = "no readable unit price";
    else if (!code && !description) line.problem = "no code or description read";
    else if (draft.po.matched) {
      const hit = lineOnPo(items, code, description);
      const left = hit ? Number(hit.qty ?? 0) - Number(hit.received_qty ?? 0) : 0;
      if (!hit) line.problem = `${code || description} is not a line on ${draft.po.matched.poNumber}`;
      else if (!isInvoice && qty > left) line.problem = `${s(hit.item_code)}: ${qty} delivered but only ${Math.max(0, left)} still to receive on ${draft.po.matched.poNumber}`;
      else if (!isInvoice && (typeof hit.unit_price_sen !== "number" || !Number.isFinite(hit.unit_price_sen))) line.problem = `you can't see the prices on ${draft.po.matched.poNumber}, so the receipt cannot be priced: ask someone who can see purchase prices to do this one`;
      else line.matched = { materialKind: s(hit.material_kind), itemCode: s(hit.item_code), materialName: s(hit.material_name) || s(hit.description), poItemId: s(hit.id), supplierSku: s(hit.supplier_sku), poUnitPriceSen: isInvoice ? 0 : Number(hit.unit_price_sen) };
    } else line.problem = "no purchase order to match against";
    if (line.problem) draft.unmatched.push(`line ${line.line}: ${line.problem}`);
    draft.lines.push(line);
  });
  draft.ready = draft.unmatched.length === 0 && draft.lines.length > 0;
  return { ok: true, draft };
}

const rm = (sen: number): string => (sen / 100).toFixed(2);

/** The create request for a ready draft: a DRAFT purchase invoice (asDraft), always high tier, never posted here. */
export function purchaseInvoiceRequest(d: Draft, company: string | null): RouteWriteRequest & { minTier: "high" } {
  const items = d.lines.flatMap((l) => (l.matched && l.read.qty !== null && l.read.unitPriceSen !== null ? [{ materialKind: l.matched.materialKind, itemCode: l.matched.itemCode, materialName: l.matched.materialName, qty: l.read.qty, unitPriceSen: l.read.unitPriceSen }] : []));
  const total = items.reduce((t, x) => t + Math.round(x.qty * x.unitPriceSen), 0);
  const body: Obj = { asDraft: true, supplierId: d.supplier.matched?.id ?? "", supplierInvoiceRef: d.documentNo, purchaseOrderId: d.po.matched?.id ?? "", items, notes: "Drafted from a supplier invoice by the AI Connector" };
  if (d.date) body.invoiceDate = d.date;
  const lines = items.map((x, i) => `${i + 1}. ${x.itemCode} ${x.materialName} x ${x.qty} @ RM ${rm(x.unitPriceSen)}`);
  const title = [`Create a DRAFT purchase invoice from supplier invoice ${d.documentNo} of ${d.supplier.matched?.name ?? ""} against ${d.po.matched?.poNumber ?? ""}: ${items.length} line(s), RM ${rm(total)} before tax. It stays a draft until someone posts it in the ERP.`, ...lines].join("\n");
  return { method: "POST", path: "/api/scm/purchase-invoices", body, company, beforePath: null, title, minTier: "high" };
}

/** The create request for a ready supplier-DO draft: a DRAFT goods receipt (asDraft) against the PO lines, raised to high tier, never received here. */
export function grnRequest(d: Draft, company: string | null): RouteWriteRequest & { minTier: "high" } {
  const items = d.lines.flatMap((l) =>
    l.matched && l.read.qty !== null
      ? [{ purchaseOrderItemId: l.matched.poItemId, materialKind: l.matched.materialKind, itemCode: l.matched.itemCode, materialName: l.matched.materialName, supplierSku: l.matched.supplierSku || undefined, qtyReceived: l.read.qty, qtyAccepted: l.read.qty, unitPriceSen: l.matched.poUnitPriceSen }]
      : [],
  );
  const body: Obj = { asDraft: true, supplierId: d.supplier.matched?.id ?? "", purchaseOrderId: d.po.matched?.id ?? "", deliveryNoteRef: d.documentNo, items, notes: "Drafted from a supplier DO by the AI Connector" };
  if (d.date) body.receivedAt = d.date;
  const lines = items.map((x, i) => `${i + 1}. ${x.itemCode} ${x.materialName} x ${x.qtyReceived}`);
  const title = [`Create a DRAFT goods receipt (GRN) from supplier DO ${d.documentNo} of ${d.supplier.matched?.name ?? ""} against ${d.po.matched?.poNumber ?? ""}: ${items.length} line(s). Stock moves only when someone receives it in the ERP.`, ...lines].join("\n");
  return { method: "POST", path: "/api/scm/grns", body, company, beforePath: null, title, minTier: "high" };
}

/** propose_from_document: read the document as the person, list every mismatch, and propose the draft only when everything matched. */
export async function proposeFromDocument(deps: Pick<SlotDeps, "read" | "propose" | "company">, args: Obj): Promise<SlotOut> {
  const target = `propose_from_document ${s(args.kind)} ${s(args.document_no)}`.slice(0, 200);
  const d = await draftFromDocument(deps.read, args);
  if (!d.ok) return { text: d.error, isError: true, status: d.status, note: "bad input", target };
  const dr = d.draft;
  if (!dr.ready) return { text: JSON.stringify({ proposed: false, draft: dr, next: `Nothing was proposed. Tell the person what did not match: ${dr.unmatched.join("; ")}. Ask them to fix it (or correct what you read) and try again.` }), isError: true, status: 422, note: `unmatched ${dr.unmatched.length}`, target };
  const out = await deps.propose(dr.kind === "supplier_do" ? grnRequest(dr, deps.company) : purchaseInvoiceRequest(dr, deps.company));
  return { ...out, target: out.target || target };
}

/** The propose_from_document tool definition. */
export const PROPOSE_FROM_DOCUMENT_TOOL = {
  name: "propose_from_document",
  title: "Turn a photo or PDF of a supplier invoice or DO into a DRAFT purchase invoice or GRN (needs the person's Approve)",
  description:
    "The person gave you a photo or PDF of a supplier invoice or a supplier delivery order. Read it yourself, then send what you read: kind (supplier_invoice -> a DRAFT purchase invoice; supplier_do -> a DRAFT goods receipt), party (the supplier as printed), document_no (the supplier's invoice or DO number), date (YYYY-MM-DD), po_number (OUR purchase order number printed on it) and lines [{code, description, qty, unit_price_rm (invoice only)}]. The ERP reads the purchase order as the person, checks the supplier is the one on it and matches every line to a PO line. Everything that did not match is listed and NOTHING is proposed until all of it matches. A DO line may not exceed what is still to receive on the PO. When everything matches, the DRAFT is proposed: show the summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes. Both kinds are high risk, so it is then done only after the person presses Approve in the ERP. Never posted, received or paid here. A customer PO cannot be drafted yet.",
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: [...DOC_KINDS] },
      company: { type: "string", enum: ["HOUZS", "2990"], description: "The company the invoice is billed to (default: the person's current company)" },
      party: { type: "string", description: "The supplier name or code as printed" },
      document_no: { type: "string", description: "The supplier's own invoice or DO number" },
      date: { type: "string", description: "The invoice or delivery date, YYYY-MM-DD" },
      po_number: { type: "string", description: "Our PO number printed on the document" },
      lines: {
        type: "array",
        items: { type: "object", properties: { code: { type: "string" }, description: { type: "string" }, qty: { type: "number" }, unit_price_rm: { type: "number" } }, additionalProperties: false },
      },
    },
    required: ["kind", "party", "document_no", "po_number", "lines"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};
