import { myToday, rm } from "./mcp-quick";
import { pagedRows, SO_OPEN_TABS } from "./mcp-faq";
import type { R3Ctx, R3Outcome, R3Read } from "./mcp-round3";
import { booksCheckMonth, gapOwner, staleChecks } from "./mcp-metrics";

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? (v as unknown[]).map(obj) : []);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : v === null || v === undefined ? "" : String(v));
const num = (v: unknown): number => (Number.isFinite(Number(v)) ? Number(v) : 0);
const enc = encodeURIComponent;

/** The day process-gap lists start from unless the person says otherwise: older rows are leftovers of the data migration (owner 2026-12-14). */
export const GAPS_SINCE_DEFAULT = "2026-12-01";

/** The `since` argument (YYYY-MM-DD) of data_gaps / delivery_summary; anything else is the default. */
export function gapsSinceArg(args: Record<string, unknown>): string {
  const v = typeof args.since === "string" ? args.since.trim() : "";
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : GAPS_SINCE_DEFAULT;
}

/** The `since` input every gap tool takes. */
export const SINCE_PROP = { type: "string", description: `YYYY-MM-DD: count only records from this day on. Default ${GAPS_SINCE_DEFAULT} (older rows are data-migration leftovers).` };

/** How many example rows each data-gap section lists. */
export const GAP_TOP = 5;
/** Pages of 100 read per open sales-order tab (5 tabs). */
export const GAP_SO_PAGES = 5;

export type GapSection = { title: string; count: number; valueRm?: number; top: Obj[]; url: string; note?: string; cut?: string };
export type GapRead = { ok: true; value: unknown } | { ok: false; status: number; message: string };

const denied = (r: GapRead): boolean => !r.ok && (r.status === 401 || r.status === 403);
const missing = (r: GapRead, what: string): string => (denied(r) ? `You don't have access to ${what}.` : `${what[0].toUpperCase()}${what.slice(1)} could not be read just now.`);

/** Supplier payments, advances and credit notes not yet knocked off a bill (the AP aging's unapplied column). */
export function gapUnappliedPayments(apAging: unknown, origin: string): GapSection {
  const b = obj(apAging);
  const rows = arr(b.rows).filter((r) => num(r.unappliedSen) !== 0);
  const items = rows.reduce((n, r) => n + arr(r.unapplied).length, 0);
  rows.sort((x, y) => num(x.unappliedSen) - num(y.unappliedSen));
  return {
    title: "Supplier payments not matched to a bill",
    count: items,
    valueRm: Math.abs(rm(obj(b.totals).unappliedSen)),
    note: "Payments, advances and credit notes on the creditor aging that are not knocked off any supplier bill yet. Match them to the bill in Accounting.",
    top: rows.slice(0, GAP_TOP).map((r) => ({ supplier: str(r.name), unappliedRm: Math.abs(rm(r.unappliedSen)), documents: arr(r.unapplied).length })),
    url: `${origin}/scm/accounting?tab=ap`,
  };
}

/** Open sales orders (confirmed / in production / ready to ship, not held) with no customer delivery date. */
export function gapSoNoDeliveryDate(rows: readonly Obj[], origin: string, truncated: boolean, since: string): GapSection {
  const gaps = rows.filter((o) => !o.on_hold && !str(o.customer_delivery_date) && str(o.so_date).slice(0, 10) >= since).sort((a, b) => str(a.so_date).localeCompare(str(b.so_date)));
  return {
    title: "Open sales orders with no delivery date",
    count: gaps.length,
    top: gaps.slice(0, GAP_TOP).map((o) => ({ so: str(o.doc_no), customer: str(o.debtor_name), soDate: str(o.so_date).slice(0, 10) || null, status: str(o.status), url: `${origin}/scm/sales-orders/${enc(str(o.doc_no))}` })),
    url: `${origin}/scm/sales-orders`,
    ...(truncated ? { cut: `LIST CUT: some status tabs have more than ${GAP_SO_PAGES * 100} open orders from ${since}; only the first ${GAP_SO_PAGES * 100} of each were checked, so the real count is at least ${gaps.length}.` } : {}),
  };
}

const priced = (p: Obj): boolean => num(p.sell_price_sen) > 0 || num(p.price1_sen) > 0 || num(p.base_price_sen) > 0;

/** Active products (SKU Master) with no supplier cost, no selling price on any tier, or no category. */
export function gapProducts(products: unknown, origin: string): { noCost: GapSection; noPrice: GapSection; noCategory: GapSection } {
  const rows = arr(obj(products).products).filter((p) => str(p.category).toUpperCase() !== "SERVICE");
  const line = (p: Obj) => ({ item: str(p.code), name: str(p.name), category: str(p.category) || null, url: `${origin}/scm/products` });
  const anchored = rows.some((p) => "costAnchorState" in p);
  const noCost = anchored ? rows.filter((p) => str(p.costAnchorState) === "empty") : [];
  const noPrice = rows.filter((p) => !priced(p));
  const noCategory = rows.filter((p) => !str(p.category));
  const url = `${origin}/scm/products`;
  return {
    noCost: {
      title: "Products with no supplier cost",
      count: noCost.length,
      top: noCost.slice(0, GAP_TOP).map(line),
      url,
      note: anchored ? "No supplier binding carries a cost for the item (the SKU Master's cost marker)." : "The SKU Master did not return cost markers for this login.",
    },
    noPrice: { title: "Products with no selling price", count: noPrice.length, top: noPrice.slice(0, GAP_TOP).map(line), url, note: "Selling price, Price 1 and Price 2 all empty." },
    noCategory: { title: "Products with no category", count: noCategory.length, top: noCategory.slice(0, GAP_TOP).map(line), url },
  };
}

/** Customers (from their sales orders, as on the Customers screen) with no phone number. */
export function gapCustomersNoPhone(body: unknown, origin: string, since: string): GapSection {
  const rows = arr(obj(body).customers).filter((c) => !str(c.last_order_at) || str(c.last_order_at).slice(0, 10) >= since);
  const gaps = rows.filter((c) => !str(c.phone));
  return {
    title: "Customers with no phone number",
    count: gaps.length,
    note: `${gaps.length} of ${rows.length} customers with an order since ${since} that you can see.`,
    top: gaps.slice(0, GAP_TOP).map((c) => ({ customer: str(c.name), orders: num(c.order_count), lastOrder: str(c.last_order_at).slice(0, 10) || null, url: `${origin}/scm/sales-orders?q=${enc(str(c.name))}` })),
    url: `${origin}/scm/sales-orders`,
  };
}

export type GapInputs = { apAging: GapRead; salesOrders: { ok: true; rows: Obj[]; truncated: boolean } | { ok: false; r: GapRead }; products: GapRead; customers: GapRead; books?: GapRead };

/** The data-gaps list: every section the person may read, gaps first; what they cannot read is a plain line. */
export function buildDataGaps(inp: GapInputs, today: string, origin: string, since: string) {
  const sections: GapSection[] = [];
  const notAvailable: string[] = [];
  if (inp.apAging.ok) sections.push(gapUnappliedPayments(inp.apAging.value, origin));
  else notAvailable.push(missing(inp.apAging, "the creditor (AP) aging"));
  if (inp.salesOrders.ok) sections.push(gapSoNoDeliveryDate(inp.salesOrders.rows, origin, inp.salesOrders.truncated, since));
  else notAvailable.push(missing(inp.salesOrders.r, "sales orders"));
  if (inp.products.ok) {
    const p = gapProducts(inp.products.value, origin);
    sections.push(p.noCost, p.noPrice, p.noCategory);
  } else notAvailable.push(missing(inp.products, "the product list"));
  if (inp.customers.ok) sections.push(gapCustomersNoPhone(inp.customers.value, origin, since));
  else notAvailable.push(missing(inp.customers, "customers"));
  const owned = sections.map((s) => ({ ...s, owner_role: gapOwner(s.title) }));
  const open = owned.filter((s) => s.count > 0);
  const books = inp.books;
  return {
    today,
    since,
    note: `Records missing something the ERP needs, counting sales orders and customers from ${since} on (pass since for another day). Products and unapplied supplier payments are not dated. Only what this person can see. Each section: the count and the first 5, with the ERP link; a section with "cut" was not read in full.`,
    gaps: open,
    ...(open.some((s) => s.cut) ? { listsCut: open.filter((s) => s.cut).map((s) => s.title) } : {}),
    clean: owned.filter((s) => s.count === 0).map((s) => s.title),
    byCheck: owned.map((s) => ({ check: s.title, count: s.count, owner_role: s.owner_role })),
    ...(books ? { staleData: staleChecks(books.ok ? { value: books.value } : { unavailable: missing(books, "the finance dashboard") }, today) } : {}),
    ...(notAvailable.length ? { notAvailable } : {}),
  };
}

const asGap = (r: R3Read): GapRead => (r.ok ? { ok: true, value: r.value } : { ok: false, status: r.status, message: r.message });

async function openSalesOrderRows(ctx: R3Ctx, since: string): Promise<GapInputs["salesOrders"]> {
  const tabs = await Promise.all(SO_OPEN_TABS.map((t) => pagedRows(ctx, "/api/scm/mfg-sales-orders", "salesOrders", { status: t, sort: "so_date:asc", from: since }, GAP_SO_PAGES)));
  const rows: Obj[] = [];
  let truncated = false;
  for (const t of tabs) {
    if (!t.ok) return { ok: false, r: asGap(t.r) };
    rows.push(...t.rows);
    truncated = truncated || t.truncated;
  }
  return { ok: true, rows, truncated };
}

export const DATA_GAPS_TOOL = {
  name: "data_gaps",
  title: "Records with missing data (quick answer)",
  description:
    "What is incomplete in the ERP, in ONE call: supplier payments not matched to a bill (unapplied, RM), open sales orders with no delivery date, products with no supplier cost / no selling price / no category, and customers with no phone. Each with a count, who fixes it (owner_role) and the first 5 with links; staleData says whether last month is posted in the books yet. Only what the person may see.",
  inputSchema: { type: "object", properties: { since: SINCE_PROP, company: { type: "string", description: "Which company's data, as for the other tools: HOUZS (default) or 2990" } }, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

export const DATA_GAPS_INSTRUCTIONS = "- Incomplete records (unapplied supplier payments, SOs without a delivery date, products without cost / price / category, customers without a phone): data_gaps.";

/** data_gaps: four reads as the person (AP aging, open SO tabs, the SKU Master with cost markers, the SO customers list). */
export async function dataGaps(ctx: R3Ctx, args: Record<string, unknown>): Promise<R3Outcome> {
  const today = myToday(new Date(ctx.now));
  const since = gapsSinceArg(args);
  const target = `data-gaps:${today}:since ${since}`;
  const month = booksCheckMonth(today);
  const [apAging, salesOrders, products, customers, books] = await Promise.all([
    ctx.read("/api/scm/accounting/ap-aging", { buckets: "day", basis: "invoice", asOf: today }),
    openSalesOrderRows(ctx, since),
    ctx.read("/api/scm/mfg-products", { anchorState: 1 }),
    ctx.read("/api/scm/mfg-sales-orders/customers", undefined),
    ctx.read("/api/scm/accounting/dashboard", { granularity: "month", from: month, to: month }),
  ]);
  const out = buildDataGaps({ apAging: asGap(apAging), salesOrders, products: asGap(products), customers: asGap(customers), books: asGap(books) }, today, ctx.origin, since);
  return { result: { content: [{ type: "text", text: JSON.stringify(out) }] }, status: 200, note: "", target };
}
