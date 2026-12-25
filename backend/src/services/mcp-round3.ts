// ---------------------------------------------------------------------------
// mcp-round3.ts — AI Connector round 3 (owner 2026-11-26): more quick answers
// (outlet_sales, pos_sales, after_sales_summary, attendance_today), the
// daily_brief, and export_excel. Registered from routes/mcp.ts.
//
// RBAC by construction: every read goes through the `read` the route hands in
// (routes/mcp.ts readValue — the in-process GET as the person, then the
// credential strip and redactMoney). Nothing here runs its own SQL or adds a
// permission rule. A read the person may not make (401 / 403) becomes "you
// don't have access to X"; the rest of the answer still comes back.
// ---------------------------------------------------------------------------
import { buildBrief, type BriefRead } from "./mcp-brief";
import { FAQ_INSTRUCTIONS, FAQ_TOOL_NAMES, FAQ_TOOLS, runFaqTool } from "./mcp-faq";
import { filePart, partArg, type FileItem } from "./mcp-file-parts";
import { hiddenFamilies, maskedKeysIn, maskHiddenMoney } from "./mcp-masked-money";
import { myToday } from "./mcp-quick";
import { summariseAfterSales, summariseAttendance } from "./mcp-quick2";
import { PERIOD_TOOL_SCHEMA, ROUND4_INSTRUCTIONS, ROUND4_TOOL_NAMES, ROUND4_TOOLS, runRound4Tool } from "./mcp-round4";
import { DATA_GAPS_INSTRUCTIONS, DATA_GAPS_TOOL, dataGaps } from "./mcp-data-gaps";
import { buildXlsx, flattenRow, missingFields, pickColumns } from "./mcp-xlsx";

type Obj = Record<string, unknown>;
export type R3Read =
  | { ok: true; status: number; value: unknown; removed: string[]; target: string }
  | { ok: false; status: number; message: string; note: string; target: string };
export type R3Ctx = {
  read: (path: string, query: Record<string, unknown> | undefined) => Promise<R3Read>;
  origin: string;
  userId: number;
  now: number;
};
type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
export type R3Outcome = { result: ToolResult; status: number; note: string; target: string; attached?: FileItem[] };

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
const refused = (r: R3Read & { ok: false }, target: string, what: string): R3Outcome => ({
  result: text(r.status === 401 || r.status === 403 ? `You don't have access to ${what} in the ERP.` : r.message, true),
  status: r.status,
  note: r.note,
  target,
});
const answer = (v: unknown, target: string): R3Outcome => ({ result: text(JSON.stringify(v)), status: 200, note: "", target });
const asBrief = (r: R3Read): BriefRead => (r.ok ? { ok: true, value: r.value } : { ok: false, status: r.status, message: r.message });


const readOnly = { readOnlyHint: true, openWorldHint: false };
const COMPANY = { type: "string", description: "Which company's data, as for the other tools (default: the person's usual company)" };
const noArgs = { type: "object", properties: { company: COMPANY }, additionalProperties: false };

/**
 * One list export_excel can write. `dates` names the list's own from / to filters; `status: "row"` means the page takes
 * no status, so rows are kept by their own status; `rowDate` = the row's own date, for a page with no date filter; `cap` is where the ERP page itself stops, so a full file says it is cut.
 */
export type ExportList = { path: string; rowsKey: string; paging: "zero" | "assr" | "none"; search: string; title: string; dates: readonly [string, string] | null; status?: "row"; cap?: number; query?: Obj; rowDate?: string };

const DAYS = ["from", "to"] as const;
const DATES = ["dateFrom", "dateTo"] as const;

/** export_excel's lists: the documents and master lists people export in the ERP, each read as the person. */
export const EXPORT_LISTS: Record<string, ExportList> = {
  sales_orders: { path: "/api/scm/mfg-sales-orders", rowsKey: "salesOrders", paging: "zero", search: "q", title: "Sales orders", dates: DAYS },
  delivery_orders: { path: "/api/scm/delivery-orders-mfg", rowsKey: "deliveryOrders", paging: "zero", search: "q", title: "Delivery orders", dates: DAYS },
  sales_invoices: { path: "/api/scm/sales-invoices", rowsKey: "salesInvoices", paging: "zero", search: "q", title: "Sales invoices", dates: DAYS },
  purchase_orders: { path: "/api/scm/mfg-purchase-orders", rowsKey: "purchaseOrders", paging: "zero", search: "q", title: "Purchase orders", dates: DAYS },
  grns: { path: "/api/scm/grns", rowsKey: "grns", paging: "zero", search: "q", title: "Goods received", dates: DAYS },
  sales_order_lines: { path: "/api/scm/sales-analysis/lines", rowsKey: "lines", paging: "none", search: "", title: "Sales order lines", dates: null, status: "row", rowDate: "soDate" },
  service_cases: { path: "/api/assr", rowsKey: "data", paging: "assr", search: "search", title: "Service cases", dates: DAYS },
  suppliers: { path: "/api/scm/suppliers", rowsKey: "suppliers", paging: "none", search: "search", title: "Suppliers", dates: null },
  customers: { path: "/api/scm/other-debtors", rowsKey: "debtors", paging: "none", search: "", title: "Customers", dates: null },
  purchase_invoices: { path: "/api/scm/purchase-invoices", rowsKey: "purchaseInvoices", paging: "zero", search: "q", title: "Purchase invoices", dates: DAYS },
  purchase_returns: { path: "/api/scm/purchase-returns", rowsKey: "purchaseReturns", paging: "none", search: "", title: "Purchase returns", dates: null, cap: 300 },
  delivery_returns: { path: "/api/scm/delivery-returns", rowsKey: "deliveryReturns", paging: "none", search: "", title: "Delivery returns", dates: null, cap: 500 },
  payment_vouchers: { path: "/api/scm/payment-vouchers", rowsKey: "paymentVouchers", paging: "none", search: "q", title: "Payment vouchers", dates: null, cap: 500 },
  ap_invoices: { path: "/api/scm/ap-invoices", rowsKey: "rows", paging: "none", search: "", title: "AP and purchase invoices", dates: null, status: "row" },
  credit_notes: { path: "/api/scm/credit-notes", rowsKey: "rows", paging: "none", search: "", title: "Credit notes", dates: null, cap: 500 },
  payment_requests: { path: "/api/scm/payment-requests", rowsKey: "requests", paging: "none", search: "", title: "Payment requests", dates: null, status: "row", cap: 500 },
  product_requests: { path: "/api/scm/product-requests", rowsKey: "requests", paging: "none", search: "", title: "Product requests", dates: null, status: "row", cap: 500 },
  consignment_orders: { path: "/api/scm/consignment-orders", rowsKey: "salesOrders", paging: "zero", search: "q", title: "Consignment orders", dates: null },
  purchase_consignment_orders: { path: "/api/scm/purchase-consignment-orders", rowsKey: "purchaseOrders", paging: "none", search: "", title: "Purchase consignment orders", dates: null },
  purchase_consignment_receives: { path: "/api/scm/purchase-consignment-receives", rowsKey: "grns", paging: "none", search: "", title: "Purchase consignment receives", dates: null },
  purchase_consignment_returns: { path: "/api/scm/purchase-consignment-returns", rowsKey: "purchaseReturns", paging: "none", search: "", title: "Purchase consignment returns", dates: null, cap: 300 },
  outstanding_sales_orders: { path: "/api/scm/outstanding/so", rowsKey: "rows", paging: "none", search: "", title: "Outstanding sales orders", dates: DAYS, status: "row" },
  outstanding_sales_invoices: { path: "/api/scm/outstanding/si", rowsKey: "rows", paging: "none", search: "", title: "Outstanding sales invoices", dates: DAYS, status: "row" },
  outstanding_purchase_order_lines: { path: "/api/scm/outstanding/po-lines", rowsKey: "rows", paging: "none", search: "", title: "Outstanding PO lines", dates: DAYS, status: "row" },
  purchase_order_lines: { path: "/api/scm/outstanding/po-lines", rowsKey: "rows", paging: "none", search: "", title: "PO lines", dates: DAYS, status: "row", query: { outstanding: "all" } },
  stock_balances: { path: "/api/scm/inventory/products", rowsKey: "products", paging: "none", search: "search", title: "Stock by product", dates: null, status: "row" },
  stock_balances_by_warehouse: { path: "/api/scm/inventory", rowsKey: "balances", paging: "none", search: "search", title: "Stock by warehouse", dates: null, status: "row" },
  stock_movements: { path: "/api/scm/inventory/movements", rowsKey: "movements", paging: "none", search: "", title: "Stock movements", dates: DATES, status: "row", cap: 500, query: { limit: 500 } },
  stock_transfers: { path: "/api/scm/stock-transfers", rowsKey: "transfers", paging: "none", search: "", title: "Stock transfers", dates: DATES },
  stock_takes: { path: "/api/scm/stock-takes", rowsKey: "takes", paging: "none", search: "", title: "Stock takes", dates: DATES },
  stock_adjustments: { path: "/api/scm/inventory/adjustments", rowsKey: "adjustments", paging: "none", search: "", title: "Stock adjustments", dates: DATES, status: "row" },
  products: { path: "/api/scm/mfg-products", rowsKey: "products", paging: "none", search: "search", title: "Products", dates: null, status: "row" },
  product_models: { path: "/api/scm/product-models", rowsKey: "models", paging: "none", search: "", title: "Product models", dates: null, status: "row" },
  sofa_combos: { path: "/api/scm/sofa-combos", rowsKey: "rules", paging: "none", search: "", title: "Sofa combos", dates: null, status: "row" },
  fabrics: { path: "/api/scm/fabric-tracking", rowsKey: "fabrics", paging: "none", search: "search", title: "Fabrics", dates: null, status: "row" },
  trips: { path: "/api/scm/trips", rowsKey: "trips", paging: "none", search: "", title: "Trips", dates: DAYS },
  drivers: { path: "/api/scm/drivers", rowsKey: "drivers", paging: "none", search: "", title: "Drivers", dates: null, status: "row", query: { active: "false" } },
  helpers: { path: "/api/scm/helpers", rowsKey: "helpers", paging: "none", search: "", title: "Helpers", dates: null, status: "row", query: { active: "false" } },
  lorries: { path: "/api/scm/lorries", rowsKey: "lorries", paging: "none", search: "", title: "Lorries", dates: null, status: "row", query: { active: "false" } },
  projects: { path: "/api/projects", rowsKey: "data", paging: "assr", search: "search", title: "Projects", dates: null },
  holidays: { path: "/api/hr/holidays", rowsKey: "holidays", paging: "none", search: "", title: "Public holidays", dates: null, status: "row" },
  hr_penalties: { path: "/api/hr/penalties", rowsKey: "penalties", paging: "none", search: "", title: "Penalties", dates: null, status: "row" },
};

export const ROUND3_TOOLS = [
  {
    name: "outlet_sales",
    title: "Sales by outlet for a period (quick answer)",
    description: "Sales orders and sales (RM) for every showroom / outlet for a period (default: this month to date, with today's figures), vs the previous period and the same days last month, in ONE call. Same numbers as the Sales Report's Sales Order stage. company 2990 = the 2990's month to date.",
    inputSchema: PERIOD_TOOL_SCHEMA,
    annotations: readOnly,
  },
  {
    name: "pos_sales",
    title: "Booth POS sales for a period (quick answer)",
    description: "The booth POS (Cash & Carry and fair terminals) for a period (default: this month to date): bills and net sales (RM) for the events active in it (up to 3), vs the previous period and the same days last month, payment methods and top items. Needs POS Admin access.",
    inputSchema: PERIOD_TOOL_SCHEMA,
    annotations: readOnly,
  },
  {
    name: "after_sales_summary",
    title: "Open service cases by status and age (quick answer)",
    description: "Open after-sales service cases (ASSR) in ONE call: count, pending review, past deadline, by stage, by status, by age (0-7, 8-30, 31-90, over 90 days) and the oldest cases with links.",
    inputSchema: noArgs,
    annotations: readOnly,
  },
  {
    name: "attendance_today",
    title: "Who is on leave or absent today (quick answer)",
    description: "Today's HR attendance: who is on leave, absent, late, or has not clocked in yet. HR access only; anyone else is told they have no access.",
    inputSchema: noArgs,
    annotations: readOnly,
  },
  {
    name: "daily_brief",
    title: "What do I need to look at today?",
    description:
      "The signed-in person's own to-do in ONE call: approvals and Mail Center threads waiting for them, their sales orders due for delivery (past or within 3 days), purchase orders past their supplier date, their open service cases, leave requests to approve and unacknowledged announcements. Each with a count and the first 5 with links.",
    inputSchema: noArgs,
    annotations: readOnly,
  },
  {
    name: "export_excel",
    title: "Export a list to Excel",
    description:
      "Export one ERP list as a real .xlsx file (money in RM). Returns the file itself, never a link; big files come in parts (part=1..N, at most 10 MB each, pieces to join in order). Up to 5,000 rows; the reply says when the list was cut. Only what the person may see in the ERP.",
    inputSchema: {
      type: "object",
      properties: {
        list: { type: "string", enum: Object.keys(EXPORT_LISTS), description: "Which list" },
        search: { type: "string", description: "Search text, as typed in the list's search box (a number or a name)" },
        status: { type: "string", description: "Status filter as the list takes it (e.g. CONFIRMED, outstanding)" },
        from: { type: "string", description: "YYYY-MM-DD, document date from (transaction lists)" },
        to: { type: "string", description: "YYYY-MM-DD, document date to (transaction lists)" },
        fields: { type: "array", items: { type: "string" }, description: "Only these columns (e.g. [\"doc_no\",\"debtor_name\",\"total_sen\"]); default all" },
        part: { type: "integer", minimum: 1, description: "Which part of a file over 10 MB (1..N, default 1); the reply says how many parts there are" },
        company: COMPANY,
      },
      required: ["list"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  ...FAQ_TOOLS,
  ...ROUND4_TOOLS,
  DATA_GAPS_TOOL,
];

const NAMES = new Set(ROUND3_TOOLS.map((t) => t.name));
export const isRound3Tool = (name: string): boolean => NAMES.has(name);
/** The read-only summaries the route may answer from the 30-second cache (services/mcp-ratelimit.ts). */
export const CACHEABLE_TOOLS = new Set(["sales_summary", "delivery_summary", "outlet_sales", "pos_sales", "after_sales_summary", "attendance_today", "daily_brief", "data_gaps", ...FAQ_TOOL_NAMES, ...ROUND4_TOOL_NAMES]);

export const ROUND3_INSTRUCTIONS = `- Sales by showroom / outlet for a period (today, this week, month to date, last month...): outlet_sales {period}. Booth POS sales: pos_sales {period}. Open service cases by status and age: after_sales_summary. Who is on leave or absent today (HR only): attendance_today.
- "What do I need to look at today?": daily_brief. A list as an Excel file: export_excel {list, search, status, from, to, fields}; the .xlsx file itself comes back in the reply, give it to the person.
${FAQ_INSTRUCTIONS}
${ROUND4_INSTRUCTIONS}
${DATA_GAPS_INSTRUCTIONS}`;


const ASSR_PAGE = 200;
const ASSR_PAGES_MAX = 3;

async function afterSales(ctx: R3Ctx): Promise<R3Outcome> {
  const today = myToday(new Date(ctx.now));
  const target = `after-sales:${today}`;
  const page = (n: number) => ctx.read("/api/assr", { exclude_stage: "completed,voided", per_page: ASSR_PAGE, page: n, sort_by: "id", sort_dir: "asc" });
  const [summary, first] = await Promise.all([ctx.read("/api/assr/summary", undefined), page(1)]);
  if (!first.ok) return refused(first, target, "service cases");
  const total = Number((first.value as { total?: unknown }).total) || 0;
  const rows: Obj[] = [...(((first.value as { data?: unknown }).data as Obj[] | undefined) ?? [])];
  const more = Math.min(ASSR_PAGES_MAX, Math.ceil(total / ASSR_PAGE)) - 1;
  if (more > 0) {
    const rest = await Promise.all(Array.from({ length: more }, (_, i) => page(i + 2)));
    for (const r of rest) if (r.ok) rows.push(...(((r.value as { data?: unknown }).data as Obj[] | undefined) ?? []));
  }
  return answer(summariseAfterSales(summary.ok ? summary.value : null, rows, total, today, ctx.origin), target);
}

async function attendanceToday(ctx: R3Ctx): Promise<R3Outcome> {
  const today = myToday(new Date(ctx.now));
  const target = `attendance:${today}`;
  const r = await ctx.read("/api/hr/attendance", { date: today });
  if (!r.ok) return refused(r, target, "HR attendance");
  return answer(summariseAttendance(r.value), target);
}


export const BRIEF_BADGE_SOURCES = [
  "amendment-approvals",
  "po-amendment-approvals",
  "payment-backdate-approvals",
  "payment-requests-waiting",
  "product-request-approvals",
  "stock-take-approvals",
  "transfer-acknowledgements",
  "finance-todo",
  "fair-links-to-settle",
  "mail-waiting",
  "meetings-unread",
  "it-support-replies",
];

async function dailyBrief(ctx: R3Ctx): Promise<R3Outcome> {
  const today = myToday(new Date(ctx.now));
  const target = `brief:${today}`;
  const since = new Date(Date.parse(today) - 180 * 86_400_000).toISOString().slice(0, 10);
  const [badges, salesOrders, purchaseOrders, cases, leave, notices] = await Promise.all([
    ctx.read("/api/badge-counts", { sources: BRIEF_BADGE_SOURCES.join(",") }),
    ctx.read("/api/scm/mfg-sales-orders/mine", { from: since, to: today }),
    ctx.read("/api/scm/mfg-purchase-orders", { page: 0, pageSize: 100, status: "outstanding", sort: "po_date:asc" }),
    ctx.read("/api/assr/my-cases", undefined),
    ctx.read("/api/attendance/leave", undefined),
    ctx.read("/api/announcements/banner", undefined),
  ]);
  const brief = buildBrief(
    { badges: asBrief(badges), salesOrders: asBrief(salesOrders), purchaseOrders: asBrief(purchaseOrders), cases: asBrief(cases), leave: asBrief(leave), notices: asBrief(notices) },
    today,
    ctx.origin,
  );
  return answer(brief, target);
}


export const EXPORT_MAX_ROWS = 5000;
const PAGE_SIZE: Record<"zero" | "assr", number> = { zero: 100, assr: 200 };
const PAGES_PARALLEL = 4;
const YMD = /^\d{4}-\d{2}-\d{2}$/;
export const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const ymd = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** The query string a list takes for the person's filters; null + message when a filter is unreadable. */
export function exportQuery(spec: ExportList, args: Obj): { ok: true; q: Obj } | { ok: false; message: string } {
  const q: Obj = { ...spec.query };
  const s = (k: string) => (typeof args[k] === "string" ? (args[k] as string).trim() : "");
  if (s("search")) {
    if (!spec.search) return { ok: false, message: "This list has no search; export it whole and filter in Excel." };
    q[spec.search] = s("search").slice(0, 100);
  }
  if (s("status") && spec.status !== "row") q.status = s("status").slice(0, 40);
  for (const [i, k] of (["from", "to"] as const).entries()) {
    if (!s(k)) continue;
    if (!spec.dates && !spec.rowDate) return { ok: false, message: "This list has no date filter." };
    if (!YMD.test(s(k))) return { ok: false, message: "Dates are YYYY-MM-DD." };
    if (spec.dates) q[spec.dates[i]] = s(k);
  }
  return { ok: true, q };
}

/** Client-side search for a list the ERP hands over whole (customers): any text field contains the words. */
export function matchesSearch(row: Obj, search: string): boolean {
  const needle = search.toLowerCase();
  return Object.values(row).some((v) => typeof v === "string" && v.toLowerCase().includes(needle));
}

/** Every row the person may see, page by page (4 pages at a time), up to EXPORT_MAX_ROWS. */
export async function fetchAllRows(ctx: R3Ctx, spec: ExportList, q: Obj, days: { from?: string; to?: string } = {}): Promise<{ ok: true; rows: Obj[]; truncated: boolean; reads: number } | { ok: false; r: R3Read & { ok: false } }> {
  const rowsOf = (v: unknown): Obj[] => {
    const x = (v as Obj | null)?.[spec.rowsKey];
    return Array.isArray(x) ? (x as Obj[]) : [];
  };
  if (spec.paging === "none") {
    const r = await ctx.read(spec.path, q);
    if (!r.ok) return { ok: false, r };
    const listed = rowsOf(r.value);
    const day = (x: Obj) => String(x[spec.rowDate ?? ""] ?? "").slice(0, 10);
    const all = spec.rowDate ? listed.filter((x) => (!days.from || day(x) >= days.from) && (!days.to || day(x) <= days.to)) : listed;
    return { ok: true, rows: all.slice(0, EXPORT_MAX_ROWS), truncated: all.length > EXPORT_MAX_ROWS || (spec.cap !== undefined && all.length >= spec.cap), reads: 1 };
  }
  const size = PAGE_SIZE[spec.paging];
  const pageQuery = (n: number): Obj => (spec.paging === "zero" ? { ...q, page: n, pageSize: size } : { ...q, page: n + 1, per_page: size });
  const first = await ctx.read(spec.path, pageQuery(0));
  if (!first.ok) return { ok: false, r: first };
  const rows = rowsOf(first.value);
  const total = Number((first.value as Obj).total) || rows.length;
  const pages = Math.min(Math.ceil(total / size), Math.ceil(EXPORT_MAX_ROWS / size));
  let reads = 1;
  for (let p = 1; p < pages; p += PAGES_PARALLEL) {
    const batch = Array.from({ length: Math.min(PAGES_PARALLEL, pages - p) }, (_, i) => p + i);
    // eslint-disable-next-line no-await-in-loop -- bounded fan-out: 4 in-process page reads at a time, so one export never floods the DB pool
    const got = await Promise.all(batch.map((n) => ctx.read(spec.path, pageQuery(n))));
    reads += got.length;
    for (const g of got) {
      if (!g.ok) return { ok: false, r: g };
      rows.push(...rowsOf(g.value));
    }
  }
  return { ok: true, rows: rows.slice(0, EXPORT_MAX_ROWS), truncated: total > EXPORT_MAX_ROWS || rows.length > EXPORT_MAX_ROWS, reads };
}

async function exportExcel(ctx: R3Ctx, args: Obj): Promise<R3Outcome> {
  const list = String(args.list ?? "");
  const target = `export:${list}`.slice(0, 200);
  const spec = Object.prototype.hasOwnProperty.call(EXPORT_LISTS, list) ? EXPORT_LISTS[list] : null;
  if (!spec) return { result: text(`export_excel takes one of: ${Object.keys(EXPORT_LISTS).join(", ")}.`, true), status: 400, note: "", target };
  const q = exportQuery(spec, args);
  if (!q.ok) return { result: text(q.message, true), status: 400, note: "", target };
  const part = partArg(args.part);
  if (part === null) return { result: text("part is a whole number from 1.", true), status: 400, note: "", target };
  const got = await fetchAllRows(ctx, spec, q.q, { from: ymd(args.from), to: ymd(args.to) });
  if (!got.ok) return refused(got.r, target, spec.title.toLowerCase());
  let rows = got.rows.map(flattenRow);
  const status = typeof args.status === "string" ? args.status.trim() : "";
  if (spec.status === "row" && status) {
    if (rows.length && !rows.some((r) => "status" in r)) return { result: text(`${spec.title} has no status to filter on. Leave status out.`, true), status: 400, note: "", target };
    rows = rows.filter((r) => String(r.status ?? "").toLowerCase() === status.toLowerCase());
  }
  const search = typeof args.search === "string" ? args.search.trim() : "";
  if (!spec.search && search) rows = rows.filter((r) => matchesSearch(r, search));
  const fields = Array.isArray(args.fields) ? (args.fields as unknown[]).map(String).filter(Boolean).slice(0, 60) : [];
  const cols = pickColumns(rows, fields);
  const notFound = rows.length ? missingFields(rows, fields) : [];
  if (rows.length && !cols.length) return { result: text(`None of those fields are in this list (${notFound.join(", ")}). Try without "fields".`, true), status: 400, note: "", target };
  const bytes = await buildXlsx(spec.title, cols, rows);
  const today = myToday(new Date(ctx.now));
  const filename = `${list}-${today}.xlsx`;
  const sent = await filePart({ bytes, fileName: filename, mimeType: XLSX_TYPE, uriKind: "export", uriId: list, part, callFor: (k) => `export_excel with the same arguments and part: ${k}` });
  if (!sent.ok) return { result: text(sent.message, true), status: sent.status, note: `${rows.length} rows, file refused`, target };
  return {
    result: text(
      JSON.stringify({
        ...sent.meta,
        rows: rows.length,
        columns: cols.length,
        ...(notFound.length ? { fieldsNotFound: notFound, fieldsNote: `Not in this list, so not in the file: ${notFound.join(", ")}.` } : {}),
        ...(got.truncated ? { truncated: true, note: spec.cap !== undefined && got.rows.length <= spec.cap ? `The ERP lists only the latest ${spec.cap} here, so older ones are not in the file.` : `Cut at ${EXPORT_MAX_ROWS} rows. Narrow it with search, status or dates for the rest.` } : {}),
        howTo: "The attached file is the Excel file itself. Money columns are in RM.",
      }),
    ),
    status: 200,
    note: `${rows.length} rows${got.truncated ? " (truncated)" : ""}, ${got.reads} reads, ${sent.note}`,
    target: `${target} ${JSON.stringify(q.q)}`.slice(0, 200),
    attached: [sent.item],
  };
}

/** Run one round-3 tool. */
/** A quick answer as the person sees it: a money field their role may not see prints "hidden (no access)" in the answer too, never 0 or a partial total. */
export async function runRound3Tool(ctx: R3Ctx, name: string, args: Obj): Promise<R3Outcome> {
  const masked = new Set<string>();
  const read: R3Ctx["read"] = async (path, query) => {
    const r = await ctx.read(path, query);
    if (r.ok) maskedKeysIn(r.value, masked);
    return r;
  };
  const o = await runRound3ToolAsIs({ ...ctx, read }, name, args);
  const families = hiddenFamilies(masked);
  const first = o.result.content[0] as { type: "text"; text: string } | undefined;
  if (!families.length || o.result.isError || o.result.content.length !== 1 || !first) return o;
  let parsed: unknown;
  try {
    parsed = JSON.parse(first.text);
  } catch {
    return o;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return o;
  const m = maskHiddenMoney(parsed as Obj, families);
  return m.masked ? { ...o, result: { ...o.result, content: [{ ...first, text: JSON.stringify(m.value) }] } } : o;
}

async function runRound3ToolAsIs(ctx: R3Ctx, name: string, args: Obj): Promise<R3Outcome> {
  switch (name) {
    case "after_sales_summary":
      return afterSales(ctx);
    case "attendance_today":
      return attendanceToday(ctx);
    case "daily_brief":
      return dailyBrief(ctx);
    case "export_excel":
      return exportExcel(ctx, args);
    case "data_gaps":
      return dataGaps(ctx, args);
    default:
      return runFaqTool(ctx, name, args) ?? runRound4Tool(ctx, name, args) ?? { result: text(`Unknown tool: ${name}`, true), status: 400, note: "", target: "" };
  }
}
