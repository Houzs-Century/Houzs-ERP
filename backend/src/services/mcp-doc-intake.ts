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

/** The document kinds the tool turns into drafts: a supplier invoice -> DRAFT purchase invoice, a supplier DO -> DRAFT GRN, a customer PO -> DRAFT sales order. All always high tier. */
export const DOC_KINDS = ["supplier_invoice", "supplier_do", "customer_po"] as const;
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
  if (!(DOC_KINDS as readonly string[]).includes(kind) || kind === "customer_po") return { ok: false, error: `kind must be one of: ${DOC_KINDS.filter((k) => k !== "customer_po").join(", ")}.`, status: 400 };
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

/** One customer PO line as read, and the active product it named by its exact code. */
export type SoDraftLine = { line: number; read: { code: string; description: string; qty: number | null }; matched: { itemCode: string; name: string; itemGroup: string } | null; problem?: string };

/** What a customer PO became when read against the ERP as the person. Nothing here is written; no price is read or sent. */
export type SoDraft = {
  kind: "customer_po";
  customer: { read: string; matched: { debtorCode: string; name: string; phone: string } | null; problem?: string };
  documentNo: string;
  date: string | null;
  deliveryDate: string | null;
  lines: SoDraftLine[];
  unmatched: string[];
  ready: boolean;
};

/** The most customers GET /api/scm/mfg-sales-orders/debtors/search returns: a full page may hide another customer of the same name. */
export const DEBTOR_SEARCH_CAP = 25;

const READ_CODE = "read the customer code off the PO and send it as customer_code";

async function searchDebtors(read: Read, q: string): Promise<{ debtors: Obj[]; full: boolean } | { problem: string }> {
  const r = await read("/api/scm/mfg-sales-orders/debtors/search", { q });
  if (!r.ok) return { problem: r.status === 403 ? "you don't have access to sales orders" : `customers could not be read (${r.status})` };
  const v = valueOf(r);
  const debtors = arr(v.debtors);
  return { debtors, full: debtors.length >= DEBTOR_SEARCH_CAP || v.truncated === true };
}

function matchedCustomer(out: SoDraft["customer"], d: Obj): SoDraft["customer"] {
  const name = s(d.debtor_name) || s(d.debtor_code);
  if (!s(d.phone)) return { ...out, problem: `${name} has no phone number on its sales orders, and a sales order needs one` };
  return { ...out, matched: { debtorCode: s(d.debtor_code), name, phone: s(d.phone) } };
}

async function findCustomer(read: Read, printed: string, code: string): Promise<SoDraft["customer"]> {
  const out: SoDraft["customer"] = { read: code || printed, matched: null };
  if (!printed && !code) return { ...out, problem: "no customer name or code was read" };
  for (const c of [...new Set([code, printed].filter(Boolean))]) {
    const got = await searchDebtors(read, c);
    if ("problem" in got) return { ...out, problem: got.problem };
    const exact = new Map(got.debtors.filter((d) => s(d.debtor_code) && lc(d.debtor_code) === lc(c)).map((d) => [lc(d.debtor_code), d] as const));
    if (exact.size === 1) return matchedCustomer(out, [...exact.values()][0] as Obj);
  }
  if (code) return { ...out, problem: `customer code ${code} is not on any sales order you can see` };
  const words = nameTokens(printed).join(" ");
  if (words.length < 4) return { ...out, problem: `"${printed}" is too short to find a customer by name; ${READ_CODE}` };
  const longest = nameTokens(printed).reduce((x, y) => (y.length > x.length ? y : x), "");
  const found: Obj[] = [];
  for (const q of [...new Set([words, longest])]) {
    const got = await searchDebtors(read, q);
    if ("problem" in got) return { ...out, problem: got.problem };
    if (got.full) return { ...out, problem: `too many customers are named like "${printed}" to be sure which one; ${READ_CODE}` };
    found.push(...got.debtors);
  }
  const hits = found.filter((d) => supplierMatches(printed, { name: d.debtor_name }));
  if (hits.some((d) => !s(d.debtor_code))) return { ...out, problem: `"${printed}" matches a customer with no customer code, so it cannot be told apart from others of the same name; a draft is made only for a customer with a code` };
  const byCode = new Map(hits.map((d) => [lc(d.debtor_code), d] as const));
  if (byCode.size === 0) return { ...out, problem: `"${printed}" is not a customer on any sales order you can see` };
  if (byCode.size > 1) return { ...out, problem: `"${printed}" matches more than one customer (${[...byCode.values()].slice(0, 5).map((d) => `${s(d.debtor_name)} ${s(d.debtor_code)}`).join(", ")}); ${READ_CODE}` };
  return matchedCustomer(out, [...byCode.values()][0] as Obj);
}

async function findProduct(read: Read, code: string): Promise<{ hit: Obj | null; problem?: string }> {
  const r = await read("/api/scm/mfg-products", { search: code });
  if (!r.ok) return { hit: null, problem: r.status === 403 ? "you don't have access to products" : `products could not be read (${r.status})` };
  const hits = arr(valueOf(r).products).filter((p) => lc(p.code) === lc(code));
  if (hits.length !== 1) return { hit: null, problem: hits.length ? `${code} names more than one product` : `${code} is not an active product code` };
  return { hit: hits[0] as Obj };
}

/**
 * Reads what the AI app read off a customer PO against the ERP as the person: the customer (code, or name as whole
 * words, exactly one) and every line's product by its exact code. Everything that did not match is listed;
 * `ready` only when all of it did. Prices are never read off the PO: the ERP prices the draft from its catalogue.
 */
export async function draftFromCustomerPo(read: Read, args: Obj): Promise<{ ok: true; draft: SoDraft } | { ok: false; error: string; status: number }> {
  const raw = arr(args.lines);
  if (!raw.length) return { ok: false, error: "Give the lines read from the PO: lines [{code, description, qty}].", status: 400 };
  if (raw.length > INTAKE_CONFIG.maxLines) return { ok: false, error: `At most ${INTAKE_CONFIG.maxLines} lines; split the document.`, status: 400 };
  const date = s(args.date) ? ymd(args.date) : null;
  if (s(args.date) && !date) return { ok: false, error: "Give date as YYYY-MM-DD.", status: 400 };
  const deliveryDate = s(args.delivery_date) ? ymd(args.delivery_date) : null;
  if (s(args.delivery_date) && !deliveryDate) return { ok: false, error: "Give delivery_date as YYYY-MM-DD.", status: 400 };
  const printed = s(args.party).slice(0, 120);
  const draft: SoDraft = { kind: "customer_po", customer: await findCustomer(read, printed, s(args.customer_code).slice(0, 60)), documentNo: s(args.document_no).slice(0, 60), date, deliveryDate, lines: [], unmatched: [], ready: false };
  if (draft.customer.problem) draft.unmatched.push(`customer: ${draft.customer.problem}`);
  if (!draft.documentNo) draft.unmatched.push("customer PO number: none was read");
  for (const [i, it] of raw.entries()) {
    const code = s(it.code).slice(0, 60);
    const description = s(it.description).slice(0, 120);
    const q = Number(it.qty);
    const qty = Number.isInteger(q) && q > 0 && q <= INTAKE_CONFIG.maxQty ? q : null;
    const line: SoDraftLine = { line: i + 1, read: { code, description, qty }, matched: null };
    if (qty === null) line.problem = "no readable whole quantity";
    else if (!code) line.problem = `no product code read${description ? ` for "${description}"` : ""}; a customer PO line is matched by our product code only`;
    else {
      const p = await findProduct(read, code);
      if (p.problem || !p.hit) line.problem = p.problem ?? `${code} is not an active product code`;
      else line.matched = { itemCode: s(p.hit.code), name: s(p.hit.name), itemGroup: lc(p.hit.category) || "others" };
    }
    if (line.problem) draft.unmatched.push(`line ${line.line}: ${line.problem}`);
    draft.lines.push(line);
  }
  draft.ready = draft.unmatched.length === 0 && draft.lines.length > 0;
  return { ok: true, draft };
}

/** The create request for a ready customer-PO draft: a DRAFT sales order (asDraft), always high tier, no price, discount or salesperson sent. */
export function salesOrderRequest(d: SoDraft, company: string | null): RouteWriteRequest & { minTier: "high" } {
  const items = d.lines.flatMap((l) => (l.matched && l.read.qty !== null ? [{ itemCode: l.matched.itemCode, itemGroup: l.matched.itemGroup, qty: l.read.qty }] : []));
  const c = d.customer.matched;
  const body: Obj = { asDraft: true, customerName: c?.name ?? "", phone: c?.phone ?? "", customerSoNo: d.documentNo, items, note: `Drafted from customer PO ${d.documentNo} by the AI Connector` };
  if (c?.debtorCode) body.debtorCode = c.debtorCode;
  if (d.date) body.soDate = d.date;
  if (d.deliveryDate) body.customerDeliveryDate = d.deliveryDate;
  const names = new Map(d.lines.flatMap((l) => (l.matched ? [[l.matched.itemCode, l.matched.name] as const] : [])));
  const lines = items.map((x, i) => `${i + 1}. ${x.itemCode} ${names.get(x.itemCode) ?? ""} x ${x.qty}`);
  const title = [`Create a DRAFT sales order from customer PO ${d.documentNo} of ${c?.name ?? ""}: ${items.length} line(s), priced by the ERP from its catalogue (no price was read off the PO). It stays a draft until someone confirms it in the ERP.`, ...lines].join("\n");
  return { method: "POST", path: "/api/scm/mfg-sales-orders", body, company, beforePath: null, title, minTier: "high" };
}

/** propose_from_document: read the document as the person, list every mismatch, and propose the draft only when everything matched. */
export async function proposeFromDocument(deps: Pick<SlotDeps, "read" | "propose" | "company">, args: Obj): Promise<SlotOut> {
  const target = `propose_from_document ${s(args.kind)} ${s(args.document_no)}`.slice(0, 200);
  if (s(args.kind) === "customer_po") {
    const so = await draftFromCustomerPo(deps.read, args);
    if (!so.ok) return { text: so.error, isError: true, status: so.status, note: "bad input", target };
    if (!so.draft.ready) return { text: JSON.stringify({ proposed: false, draft: so.draft, next: `Nothing was proposed. Tell the person what did not match: ${so.draft.unmatched.join("; ")}. Ask them to fix it (or correct what you read) and try again.` }), isError: true, status: 422, note: `unmatched ${so.draft.unmatched.length}`, target };
    const out = await deps.propose(salesOrderRequest(so.draft, deps.company));
    return { ...out, target: out.target || target };
  }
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
  title: "Turn a photo or PDF of a supplier invoice, supplier DO or customer PO into a DRAFT purchase invoice, GRN or sales order (needs the person's Approve)",
  description:
    "The person gave you a photo or PDF of a supplier invoice, a supplier delivery order or a customer's purchase order. Read it yourself, then send what you read: kind (supplier_invoice -> a DRAFT purchase invoice; supplier_do -> a DRAFT goods receipt; customer_po -> a DRAFT sales order), party (the supplier or customer as printed), document_no (the supplier's invoice or DO number, or the customer's PO number), date (YYYY-MM-DD), po_number (supplier documents only: OUR purchase order number printed on it), delivery_date (customer PO only, YYYY-MM-DD) and lines [{code, description, qty, unit_price_rm (supplier invoice only)}]. For a supplier document the ERP reads our purchase order as the person, checks the supplier is the one on it and matches every line to a PO line; a DO line may not exceed what is still to receive. For a customer PO it finds exactly one customer by customer_code (send it whenever it is printed) or by name (refused when the name fits more than one customer or a customer with no code), and every line's product by its exact code; prices are never taken from the PO, the ERP prices the draft from its catalogue. Everything that did not match is listed and NOTHING is proposed until all of it matches. When everything matches, the DRAFT is proposed: show the summary to the person and ask them to confirm. Only call confirm_action after they explicitly say yes. Every kind is high risk, so it is then done only after the person presses Approve in the ERP. Never posted, received, confirmed or paid here.",
  inputSchema: {
    type: "object",
    properties: {
      kind: { type: "string", enum: [...DOC_KINDS] },
      company: { type: "string", enum: ["HOUZS", "2990"], description: "The company the document is for (default: the person's current company)" },
      party: { type: "string", description: "The supplier or customer name or code as printed" },
      document_no: { type: "string", description: "The supplier's own invoice or DO number, or the customer's PO number" },
      date: { type: "string", description: "The invoice or delivery date, YYYY-MM-DD" },
      po_number: { type: "string", description: "Supplier documents: our PO number printed on the document" },
      delivery_date: { type: "string", description: "Customer PO: the delivery date asked for, YYYY-MM-DD" },
      customer_code: { type: "string", description: "Customer PO: our customer code for the customer, when printed or given by the person" },
      lines: {
        type: "array",
        items: { type: "object", properties: { code: { type: "string" }, description: { type: "string" }, qty: { type: "number" }, unit_price_rm: { type: "number" } }, additionalProperties: false },
      },
    },
    required: ["kind", "party", "document_no", "lines"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
};
