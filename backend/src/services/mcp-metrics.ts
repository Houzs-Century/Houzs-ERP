import registry from "../../mcp/metrics.json";
import { NO_GUIDE_NOTE, redactQuestion } from "./mcp-howto";
import { myToday } from "./mcp-quick";
import { dashboardFigures } from "./mcp-round4-shape";

/** How fresh a metric's data is: read live, or from posted journal entries (a month is provisional until finance posts it). */
export type Freshness = { kind: "live" | "books_posted"; how: string };

/** One entry of backend/mcp/metrics.json. */
export type Metric = {
  id: string;
  label: string;
  definition_text: string;
  source: string;
  formula: string;
  grain: string;
  filters: string[];
  owner_role: string;
  freshness: Freshness;
  stale_after: string | null;
  version: number;
  aliases?: string[];
};

/** The system name used in "not defined in ..." answers. */
export const SYSTEM_NAME = "Houzs ERP";

/** Every registered metric. */
export const METRICS: readonly Metric[] = (registry as { metrics: Metric[] }).metrics;
const BY_ID = new Map(METRICS.map((m) => [m.id, m]));

/** A registered metric by id. */
export const metricById = (id: string): Metric | undefined => BY_ID.get(id);

/** Where a registered metric sits in a quick answer: dot path, a number picks an array item, [key=value] the item whose key equals value; a list = the first path that exists. */
export type Binding = { id: string; path: string | string[] };

const BRIEF = {
  soDue: "sections.[title=Your sales orders due for delivery (past or within 3 days)].count",
  poDue: "sections.[title=Purchase orders awaiting goods (past or within 3 days of the supplier date)].count",
  cases: "sections.[title=Your open service cases].count",
  leave: "sections.[title=Leave requests waiting for your approval].count",
  notices: "sections.[title=Announcements you have not acknowledged].count",
};

/** The data_gaps check titles, the metric each count is, and so who fixes it. */
export const GAP_CHECKS: Readonly<Record<string, string>> = {
  "Supplier payments not matched to a bill": "erp.data.unapplied_supplier_payments",
  "Open sales orders with no delivery date": "erp.data.so_no_delivery_date",
  "Products with no supplier cost": "erp.data.products_no_cost",
  "Products with no selling price": "erp.data.products_no_price",
  "Products with no category": "erp.data.products_no_category",
  "Customers with no phone number": "erp.data.customers_no_phone",
};

/** Who fixes a data_gaps check (the owner of its metric). */
export const gapOwner = (title: string): string => metricById(GAP_CHECKS[title] ?? "")?.owner_role ?? "ERP admin";

/** Each number tool and the registered metrics its answer carries. */
export const TOOL_METRICS: Record<string, Binding[]> = {
  sales_summary: [
    { id: "erp.sales.orders", path: "orders" },
    { id: "erp.sales.amount_rm", path: "salesRm" },
    { id: "erp.sales.outstanding_balance_rm", path: "outstandingBalanceRm" },
    { id: "erp.sales.orders_below_deposit", path: "ordersBelowDeposit" },
  ],
  delivery_summary: [
    { id: "erp.delivery.orders", path: "deliveryOrders" },
    { id: "erp.delivery.amount_rm", path: "amountRm" },
    { id: "erp.delivery.pod_closed", path: "podClosed" },
    { id: "erp.delivery.delivered_owing_rm", path: "gaps.deliveredStillOwing.balanceRm" },
  ],
  outlet_sales: [
    { id: "erp.sales.orders", path: "totals.orders" },
    { id: "erp.sales.amount_rm", path: "totals.salesRm" },
  ],
  pos_sales: [
    { id: "erp.pos.bills", path: "totals.bills" },
    { id: "erp.pos.net_rm", path: "totals.netRm" },
  ],
  after_sales_summary: [
    { id: "erp.service.open_cases", path: "openCases" },
    { id: "erp.service.pending_review", path: "pendingReview" },
    { id: "erp.service.past_deadline", path: "pastDeadline" },
    { id: "erp.service.avg_days_to_close", path: "avgDaysToClose" },
  ],
  attendance_today: [
    { id: "erp.hr.staff_counted", path: "staff" },
    { id: "erp.hr.on_leave_today", path: "onLeaveCount" },
    { id: "erp.hr.absent_today", path: "absentCount" },
    { id: "erp.hr.late_today", path: "lateCount" },
    { id: "erp.hr.no_record_yet", path: "noRecordYetCount" },
  ],
  daily_brief: [
    { id: "erp.brief.my_so_due", path: BRIEF.soDue },
    { id: "erp.brief.po_due", path: BRIEF.poDue },
    { id: "erp.service.my_open_cases", path: BRIEF.cases },
    { id: "erp.hr.leave_pending_approval", path: BRIEF.leave },
    { id: "erp.brief.unacknowledged_notices", path: BRIEF.notices },
  ],
  po_overdue: [
    { id: "erp.purchasing.po_overdue", path: "overdue.pos" },
    { id: "erp.purchasing.po_overdue_rm", path: "overdue.valueRm" },
    { id: "erp.purchasing.po_awaiting", path: "awaitingReceipt.pos" },
    { id: "erp.purchasing.po_awaiting_rm", path: "awaitingReceipt.valueRm" },
    { id: "erp.purchasing.po_partly_received", path: "awaitingReceipt.partlyReceived" },
  ],
  supplier_lateness: [
    { id: "erp.purchasing.pos_received", path: "receivedPosInWindow" },
    { id: "erp.purchasing.late_deliveries", path: "lateDeliveries" },
  ],
  payables_summary: [
    { id: "erp.ap.total_rm", path: "totalRm" },
    { id: "erp.ap.past_due_rm", path: "pastDueRm" },
    { id: "erp.ap.due_this_week_rm", path: "dueThisWeekRm" },
    { id: "erp.ap.unapplied_rm", path: "unappliedRm" },
  ],
  so_overdue: [
    { id: "erp.sales.so_overdue", path: "overdue" },
    { id: "erp.sales.so_overdue_rm", path: "valueRm" },
  ],
  deliveries_due: [
    { id: "erp.delivery.due_today", path: "today.deliveryOrders" },
    { id: "erp.delivery.due_week", path: "thisWeek.deliveryOrders" },
    { id: "erp.delivery.so_without_do_week", path: "thisWeek.salesOrdersWithoutDo" },
  ],
  receivables_summary: [
    { id: "erp.ar.total_rm", path: "invoicedNotPaid.totalRm" },
    { id: "erp.ar.past_due_rm", path: "invoicedNotPaid.pastDueRm" },
    { id: "erp.ar.unbilled_dos", path: "deliveredNotInvoiced.deliveryOrders" },
    { id: "erp.ar.unbilled_rm", path: "deliveredNotInvoiced.unbilledRm" },
  ],
  stock_check: [{ id: "erp.stock.product_stock", path: "items" }],
  inventory_summary: [
    { id: "erp.stock.skus_with_stock", path: "skusWithStock" },
    { id: "erp.stock.short_skus", path: "short.skus" },
    { id: "erp.stock.negative_skus", path: "negative.skus" },
    { id: "erp.stock.ledger_mismatch", path: "ledgerMismatch" },
  ],
  uninvoiced_deliveries: [
    { id: "erp.ar.unbilled_dos", path: "deliveryOrders" },
    { id: "erp.ar.unbilled_rm", path: "unbilledRm" },
  ],
  po_awaiting_receipt: [
    { id: "erp.purchasing.po_awaiting", path: "stillBeingReceived.pos" },
    { id: "erp.purchasing.qty_remaining", path: "stillBeingReceived.qtyRemaining" },
    { id: "erp.purchasing.po_partly_received", path: "partlyReceived.pos" },
  ],
  customer_overview: [
    { id: "erp.customer.orders", path: "salesOrders.count" },
    { id: "erp.customer.outstanding_rm", path: "outstanding.rm" },
    { id: "erp.service.customer_open_cases", path: "openServiceCases.count" },
  ],
  after_sales_sla: [
    { id: "erp.service.past_deadline", path: "pastDeadline" },
    { id: "erp.service.stuck_in_stage", path: "stuckInStage.cases" },
  ],
  service_cases: [
    { id: "erp.service.cases_reported", path: "cases" },
    { id: "erp.service.cases_still_open", path: "stillOpen" },
  ],
  company_report: [
    { id: "erp.pnl.sales_rm", path: "profitAndLoss.salesRm" },
    { id: "erp.pnl.gross_profit_rm", path: "profitAndLoss.grossProfitRm" },
    { id: "erp.pnl.gross_margin_pct", path: "profitAndLoss.grossMarginPct" },
    { id: "erp.pnl.net_profit_rm", path: "profitAndLoss.netProfitRm" },
    { id: "erp.sales.orders", path: "salesOrders.orders" },
    { id: "erp.sales.amount_rm", path: "salesOrders.salesRm" },
    { id: "erp.ar.total_rm", path: "receivables.totalRm" },
    { id: "erp.ap.total_rm", path: "payables.totalRm" },
    { id: "erp.service.open_cases", path: "afterSales.openCases" },
    { id: "erp.service.past_deadline", path: "afterSales.pastDeadline" },
  ],
  data_gaps: Object.entries(GAP_CHECKS).map(([title, id]) => ({ id, path: `byCheck.[check=${title}].count` })),
};

/** Quick answers that pass a screen's own data through unsummarised: no registered metric on purpose (they still get as_of). */
export const NOT_NUMBER_TOOLS: Readonly<Record<string, string>> = {
  projects_overview: "Passes the Projects screen's own rows through; not a summarised figure.",
  fleet_summary: "Passes the fleet dashboard and the day's trips through; not a summarised figure.",
  accounting_pnl: "Passes the accounting Profit & Loss report through line by line; the summarised P&L metrics are company_report's erp.pnl.*.",
  hr_leave: "Passes the leave request list through; not a summarised figure.",
};

/** The tools that answer with registered figures. */
export const NUMBER_TOOLS: ReadonlySet<string> = new Set(Object.keys(TOOL_METRICS));

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** The value at a binding path, or undefined. */
export function valueAt(body: unknown, path: string): unknown {
  let cur: unknown = body;
  for (const step of path.match(/\[[^\]]*\]|[^.]+/g) ?? []) {
    if (cur === undefined || cur === null) return undefined;
    const sel = /^\[(\w+)=(.*)\]$/.exec(step);
    if (sel) cur = Array.isArray(cur) ? cur.find((x) => isObj(x) && String(x[sel[1]]) === sel[2]) : undefined;
    else if (/^\d+$/.test(step)) cur = Array.isArray(cur) ? cur[Number(step)] : undefined;
    else cur = isObj(cur) ? cur[step] : undefined;
  }
  return cur;
}

const firstValue = (body: unknown, path: string | string[]): unknown => {
  for (const p of Array.isArray(path) ? path : [path]) {
    const v = valueAt(body, p);
    if (v !== undefined) return v;
  }
  return undefined;
};

/** Malaysia-time ISO timestamp, e.g. 2026-11-20T10:00:00+08:00. */
export function myIso(now: number): string {
  return `${new Date(now + 8 * 3_600_000).toISOString().slice(0, 19)}+08:00`;
}

const DAY = 86_400_000;
const monthEnd = (ym: string): string => new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).toISOString().slice(0, 10);

/** "15d" -> 15; the default grace when a books_posted metric gives none. */
export const staleDays = (s: string | null): number => Number(/^(\d+)d$/.exec(s ?? "")?.[1] ?? 15);

/** The months a stale_after grace has run out for: ended more than the grace before today. */
export function monthsPastGrace(months: readonly string[], staleAfter: string | null, today: string): string[] {
  const grace = staleDays(staleAfter);
  return months.filter((m) => Date.parse(`${monthEnd(m)}T00:00:00Z`) + grace * DAY < Date.parse(`${today}T00:00:00Z`));
}

/** Books freshness from a company_report answer: stale when a month past its grace shows no posted sales. */
export function booksFreshness(body: unknown, metric: Metric, today: string): { stale: boolean; why?: string } {
  const b = isObj(body) ? body : {};
  const months = Array.isArray(b.months) ? b.months.map(String) : [];
  const due = monthsPastGrace(months, metric.stale_after, today);
  const pl = isObj(b.profitAndLoss) ? b.profitAndLoss : null;
  const posted = !!pl && typeof pl.salesRm === "number" && pl.salesRm !== 0;
  if (!due.length || posted) return { stale: false };
  return { stale: true, why: `No sales posted in the books yet for ${due.join(", ")}, more than ${staleDays(metric.stale_after)} days after month end.` };
}

/** One figure with what it means and how fresh it is. */
export type MetricValue = { metric: string; label: string; value: unknown; definition: string; source: string; as_of: string; stale: boolean; stale_why?: string };

/** One figure with its definition, source, as_of and stale flag. */
export function withMetric(id: string, value: unknown, ctx: { now: number; body?: unknown }): MetricValue {
  const m = metricById(id);
  if (!m) throw new Error(`metric ${id} is not in backend/mcp/metrics.json`);
  const base = { metric: m.id, label: m.label, value, definition: m.definition_text, source: m.source, as_of: myIso(ctx.now) };
  if (m.freshness.kind === "books_posted") {
    const f = booksFreshness(ctx.body, m, myToday(new Date(ctx.now)));
    return { ...base, stale: f.stale, ...(f.why ? { stale_why: f.why } : {}) };
  }
  return { ...base, stale: false };
}

/** A quick answer with as_of and, for a number tool, metrics[]; a binding whose path is absent (a section the role may not read) is left out. */
export function attachMetrics(tool: string, body: Obj, now: number): Obj {
  const binds = Object.prototype.hasOwnProperty.call(TOOL_METRICS, tool) ? TOOL_METRICS[tool] : undefined;
  if (!binds) return { ...body, as_of: myIso(now) };
  const metrics = binds.flatMap((b) => {
    const v = firstValue(body, b.path);
    return v === undefined || typeof v === "string" ? [] : [withMetric(b.id, v, { now, body })];
  });
  return { ...body, as_of: myIso(now), metrics };
}

type TextResult = { content: { type: "text"; text: string }[]; isError?: boolean };

/** callTool's step for every quick answer: parse the JSON text and add as_of / metrics. Errors, other tools and non-JSON text are untouched. */
export function withMetricsResult<T extends { result: TextResult }>(name: string, outcome: T, now: number): T {
  if (!NUMBER_TOOLS.has(name) && !Object.prototype.hasOwnProperty.call(NOT_NUMBER_TOOLS, name)) return outcome;
  const r = outcome.result;
  if (r.isError || !r.content.length) return outcome;
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.content[0].text);
  } catch {
    return outcome;
  }
  if (!isObj(parsed)) return outcome;
  const text = JSON.stringify(attachMetrics(name, parsed, now));
  return { ...outcome, result: { ...r, content: [{ ...r.content[0], text }, ...r.content.slice(1)] } };
}

const STOP = new Set([
  "a", "an", "the", "of", "in", "on", "for", "to", "and", "or", "is", "are", "was", "were", "be", "how", "many", "much", "what", "whats",
  "which", "who", "our", "we", "us", "my", "me", "i", "do", "does", "did", "have", "has", "this", "that", "last", "next", "month", "year",
  "quarter", "now", "people", "person", "yet", "make", "made", "get", "got", "total", "number", "count", "rm", "by", "per", "all", "company", "companies", "erp", "houzs", "figure",
  "figures", "show", "give", "tell", "rate", "amount", "with", "from", "at", "it", "so", "far", "there", "currently", "right", "2990",
]);
const terms = (s: string): string[] => [...new Set(s.toLowerCase().replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)))];
const WHEN = new Set(["today", "week"]);
const stem = (w: string) => w.replace(/ies$/, "y").replace(/(x|z|ch|sh|ss)es$/, "$1").replace(/([^s])s$/, "$1");

/** Chinese phrasing read into the registry's English words, longest first. */
export const ZH_TERMS: [RegExp, string][] = [
  [/营业收入/g, " revenue "],
  [/\bhasil jualan\b|\bpendapatan\b|\bhasil(?= (bulan|hari|minggu|tahun))/gi, " revenue "],
  [/\bjualan\b/gi, " sales "],
  [/\bbulan ini\b/gi, " this month "],
  [/\bhari ini\b/gi, " today "],
  [/\bminggu ini\b/gi, " this week "],
  [/\btahun ini\b/gi, " this year "],
  [/逾期采购订?单|过期采购订?单|采购订?单(已经)?(逾期|过期)/g, " overdue purchase orders "],
  [/逾期销售订?单|逾期订单/g, " overdue sales orders "],
  [/采购订?单/g, " purchase orders "],
  [/销售订?单/g, " sales orders "],
  [/送了货还欠|送货后还欠|送了还欠|送完还欠/g, " owing after delivery "],
  [/没有送货日期|没送货日期|无送货日期/g, " no delivery date "],
  [/没开送货单|没有送货单|未开送货单/g, " no delivery order "],
  [/还没开发票|没开发票|未开发票|还没开票|没开票|未开票/g, " not invoiced "],
  [/送货单|交货单|出货单/g, " delivery orders "],
  [/已经签收|已签收|签收/g, " closed proof of delivery "],
  [/今天要送|今日要送/g, " today due deliveries "],
  [/要送货|要送/g, " due delivery "],
  [/送了|送出|发货|出货|送货|交货/g, " deliveries "],
  [/快到货|即将到货|快到/g, " awaiting goods soon "],
  [/没收完货|没收完|未收完|还在收货/g, " still being received "],
  [/只收了一部分|收了一部分|部分收货/g, " partly received "],
  [/没收到|未收到|还没到货/g, " still to be received "],
  [/收了/g, " received "],
  [/迟交|晚交|延迟交货|交货迟/g, " late supplier deliveries "],
  [/供应商账单|供应商的账单/g, " supplier bills "],
  [/供应商付款|给供应商的付款/g, " supplier payments "],
  [/没对上账单|没有对上账单|对不上账单/g, " not matched bill "],
  [/没对账|未对账|还没对账/g, " unapplied "],
  [/应收(账款|帐款)?|客户欠款?|欠款/g, " receivables "],
  [/应付(账款|帐款)?|欠供应商/g, " payables "],
  [/要付/g, " due "],
  [/供应商/g, " supplier "],
  [/发票/g, " invoices "],
  [/某个客户|一个客户/g, " single customer "],
  [/下了|下单/g, " sales orders "],
  [/没有成本|无成本|没成本/g, " no supplier cost "],
  [/没有售价|无售价|没售价/g, " no selling price "],
  [/没有分类|无分类|没分类/g, " no category "],
  [/没有电话|无电话|没电话/g, " no phone "],
  [/这个产品|这款产品|一个产品/g, " one product "],
  [/产品/g, " products "],
  [/客户/g, " customers "],
  [/负库存/g, " negative stock "],
  [/账和库存对不上|账对不上|对不上/g, " ledger disagree "],
  [/缺货/g, " short "],
  [/库存/g, " stock "],
  [/逾期|过期/g, " overdue past due "],
  [/毛利率/g, " gross margin "],
  [/毛利/g, " gross profit "],
  [/净利润?|利润|赚了/g, " net profit "],
  [/账上|账面|入账/g, " books "],
  [/营业额|营收|销售额|销售|卖了/g, " sales "],
  [/订金|定金|按金/g, " deposit "],
  [/未付余额|还欠余额|还没付的余额/g, " unpaid balance "],
  [/订单(总额|总值)/g, " sales "],
  [/订单/g, " orders "],
  [/收银|收据/g, " receipts "],
  [/售后案件|售后个案|售后/g, " service cases "],
  [/案件|个案/g, " cases "],
  [/投诉/g, " new complaints "],
  [/没结|未结|没有结案|还没结案/g, " open "],
  [/等审核|待审核|审核/g, " pending review "],
  [/过了期限|超过期限|超期/g, " past deadline "],
  [/卡住/g, " stuck "],
  [/平均/g, " average days "],
  [/结案/g, " close "],
  [/报的|报了|新报/g, " reported "],
  [/请假单|请假申请/g, " leave requests "],
  [/等我批|待我批|等我审批|要我批/g, " waiting your approval "],
  [/我手上|我的|我有/g, " your "],
  [/考勤|出勤/g, " attendance "],
  [/员工|职员/g, " staff "],
  [/请假|休假/g, " on leave "],
  [/缺勤|旷工/g, " absent "],
  [/迟到/g, " late "],
  [/没打卡|未打卡/g, " not clocked in "],
  [/打卡/g, " attendance "],
  [/公告|通知/g, " announcements "],
  [/没确认|未确认/g, " not acknowledged "],
  [/几件/g, " units "],
  [/今天|今日/g, " today "],
  [/这个星期|这星期|本星期|本周|这周|这礼拜/g, " week "],
];

/** Everyday English read into the registry's words: abbreviations (SO, DO, PO, GRN, AR, AP), period words (MTD / YTD / so far), common typos, and "this customer" / "my". Case matters for SO / DO / PO, so "so far" and "do we" stay plain English. */
export const EN_TERMS: [RegExp, string][] = [
  [/\b(mtd|ytd|qtd|wtd|so far|to date|month to date|year to date|quarter to date)\b/gi, " "],
  [/\b(employee|staff|people) (turnover|attrition)\b/gi, " attrition "],
  [/\bhow much (money )?(did|do|have|has) (we|the company|houzs) (make|made|earn|earned)\b|\bearnings\b/gi, " net profit "],
  [/\b(stock|inventory) value\b|\bvalue of (our |the )?(stock|inventory)\b|(库存|存货)(价值|总额|总值)/gi, " stock valuation "],
  [/\bsal(se|es?)\b/gi, " sales "],
  [/\bde(l|li)(i|e)?(v|ve)(a|e)?ry\b|\bdelivey\b|\bdilivery\b/gi, " delivery "],
  [/\brec(ie|ei)vables?\b/gi, " receivables "],
  [/\brec(ie|ei)ved\b/gi, " received "],
  [/\b(porfit|proft|profti|prfit)\b/gi, " profit "],
  [/\binv(io|oi)ces?\b/gi, " invoices "],
  [/\binvent(o)?ry\b/gi, " stock "],
  [/\bGRNs?\b|\bgoods received notes?\b/gi, " purchase orders received "],
  [/\bSOs?\b/g, " sales orders "],
  [/\bDOs?\b/g, " delivery orders "],
  [/\bPOs\b|\bPO\b|\bpo\b|\bpos (?=(due|overdue|late|outstanding|received|still|awaiting|partly|worth|value))/g, " purchase orders "],
  [/\bAR\b|\bar\b/g, " receivables "],
  [/\bAP\b|\bap\b/g, " payables "],
  [/\blate\s+(purchase orders|sales orders)\b/gi, " overdue $1 "],
  [/\boutstanding\s+purchase orders\b/gi, " purchase orders still being received "],
  [/\bworth\b/gi, " value "],
  [/\b(who|what) owes? us\b|\bowe(s|d)? us\b|\bowed to us\b/gi, " receivables "],
  [/\b(haven't|have not|hasn't|has not) paid enough\b|\bnot enough\b|\binsufficient\b/gi, " below "],
  [/\buncategori[sz]ed\b/gi, " no category "],
  [/\b(without|missing|lacking)\b|\b(aren't|are not|isn't|is not|not yet)\b(?= matched)/gi, " no "],
  [/\babsentees?\b/gi, " absent "],
  [/\bpartially\b/gi, " partly "],
  [/\bapplications?\b/gi, " requests "],
  [/\b(need to |have to )?approve\b/gi, " approval "],
  [/\b(one|a|each|single|any) customer'?s?\b/gi, " single customer "],
  [/\b(this|that|a|one) product\b/gi, " one product "],
  [/\b(am i|i am|i'm) handling\b/gi, " your open "],
  [/\b(do i have|do i need|i have|my|mine)\b/gi, " your "],
];

export type Unit = "count" | "money" | "percent";
/** A metric's unit: RM (label "(RM)", id _rm), % (label "(%)", id _pct), else a count. */
export const unitOf = (m: Metric): Unit => (/\(RM\)/.test(m.label) || /_rm$/.test(m.id) ? "money" : /\(%\)/.test(m.label) || /_pct$/.test(m.id) ? "percent" : "count");
/** The units a question asks for, read before any word is dropped: how many / number / count; RM / value / amount; % / margin / rate. Empty = no unit asked. */
export function questionUnits(question: string): Set<Unit> {
  const u = new Set<Unit>();
  if (/\bhow many\b|\bnumber of\b|\bno\. of\b|\bcount\b|多少个|几张|几个|几单|几位|几间|几次|总数|人数/i.test(question)) u.add("count");
  if (/\brm\b|\bringgit\b|\bvalue\b|\bamount\b|\bhow much\b(?! stock| inventory)|金额|价值|总额|总值|多少钱|的钱|销售额|营业额|营收/i.test(question)) u.add("money");
  if (/%|\bpct\b|\bpercent(age)?\b|\bmargins?\b|\bratios?\b|率/i.test(question)) u.add("percent");
  return u;
}

/** Registered metrics a question names, best first (a match needs half of its meaningful words; rarer words weigh more; ties go to the metric with an alias that is exactly the question, then to the one whose own label the words cover most, then to the one named for the day or week asked). A unit the question asks for (how many / RM / %) keeps only metrics in that unit; two units at once is no one figure. null = no meaningful words. */
export function matchMetrics(question: string): Metric[] | null {
  const en = [...EN_TERMS, ...ZH_TERMS].reduce((t, [re, w]) => t.replace(re, w), question);
  const units = questionUnits(question);
  if (units.size > 1) return [];
  const all = terms(en).filter((w) => !/^\d+$/.test(w)).map(stem);
  if (!all.length) return null;
  const core = all.filter((w) => !WHEN.has(w));
  const q = core.length ? core : all;
  const words = METRICS.map((m) => new Set(terms(`${m.label} ${m.id.replace(/[._]/g, " ")} ${(m.aliases ?? []).join(" ")}`).map(stem)));
  const named = METRICS.map((m) => new Set(terms(`${m.label} ${m.id.replace(/[._]/g, " ")}`).map(stem)));
  const weight = (w: string) => 1 / Math.max(1, words.filter((ws) => ws.has(w)).length);
  const asked = [...new Set(q)].sort().join(" ");
  const aliasIs = (m: Metric) => (m.aliases ?? []).some((a) => [...new Set(terms(a).map(stem))].sort().join(" ") === asked);
  return METRICS.map((m, i) => {
    const hits = q.filter((w) => words[i].has(w));
    return {
      m,
      hit: hits.length,
      score: hits.reduce((s, w) => s + weight(w), 0),
      alias: aliasIs(m) ? 1 : 0,
      cover: q.filter((w) => named[i].has(w)).length / named[i].size,
      when: all.filter((w) => WHEN.has(w) && words[i].has(w)).length,
    };
  })
    .filter((x) => !units.size || units.has(unitOf(x.m)))
    .filter((x) => x.hit > 0 && x.hit / q.length >= 0.5)
    .sort((a, b) => b.score - a.score || b.alias - a.alias || b.cover - a.cover || b.when - a.when)
    .map((x) => x.m);
}

/** The tools whose answers carry a metric. */
export const toolsFor = (id: string): string[] => Object.entries(TOOL_METRICS).filter(([, bs]) => bs.some((b) => b.id === id)).map(([t]) => t);

/** The answer for a number question with no registered metric. */
export const NOT_DEFINED = `not defined in ${SYSTEM_NAME}`;

/** The metric_definition tool. */
export const METRIC_DEFINITION_TOOL = {
  name: "metric_definition",
  title: "What a figure means",
  description: `The Houzs ERP metric registry: what each figure the quick answers give means (definition, source, formula, grain, data owner, freshness). No arguments = the list; id = one metric; question = which metric answers it. If a number question maps to no metric it answers "${NOT_DEFINED}" and logs the question for IT. A question about one document, customer, person or supplier (HC-SO-013402, this customer, customer Tan, 张三) is detail, not a metric: use search, then fetch or erp_get. Chinese questions work too. Read-only.`,
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "A metric id, e.g. erp.sales.amount_rm" },
      question: { type: "string", description: "The person's number question, to find the metric that answers it" },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
};

const full = (m: Metric) => ({ ...m, tools: toolsFor(m.id) });

/** Company figures Houzs ERP does not register, though their words overlap registered ones ("cash flow" is not POS cash, "stock turnover" is not sales turnover): answered "not defined". */
export const NOT_REGISTERED =
  /\b(ebitda|ebit|oee|otif|dio|aov|cac|ltv|arpu|gmroi|cash ?flow|liquidity|budget|forecast|churn|nps|roe|roi|roa|dso|dpo|satisfaction|lifetime value)\b|\b(stock|inventory|asset|customer|supplier|staff|employee|people) turnover\b|\bturnover of (staff|employees?|people|stock|inventory|assets?|customers?|suppliers?)\b|\bturnover (rate|ratio)\b|\b(current|quick) ratio\b|平均每天|每天平均|平均每日|每日平均|平均每月|每月平均|\b(average|avg)\b[^.?]{0,40}\b(per|a|each) (day|month)\b|\bdaily average\b|\baverage order value\b|采购(了|的)?(多少钱|金额|总额)|\bpurchase (spend|amount|total)\b|\bhow much did we (buy|purchase)\b|\b(sales|revenue|orders|deliveries) per (day|week)\b|现金流|库存周转|存货周转|员工流失|人员流失/i;

const ZH_QUESTION_WORDS =
  /到目前为止|告诉我|帮我|一下|统计|情况|大概|大约|最多|最少|哪个|哪些|哪位|排名|前几|平均|每天|每月|想知道|查查|看看|给我|全部|所有|多少钱|总额|总数|人数|总值|合计|金额|额|数|钱|(多少|几)(个|位)?[张单件套笔人天次间宗]?|到期|不够|不足|货|值|算|接|开|这个月|本月|上个月|上月|下个月|今年|去年|本季度?|这季度?|上季度?|今天|昨天|明天|本周|这周|上周|下周|现在|目前|我们|公司|一共|总共|总|请问|是多少|是不是|是|的|了|还|也|都|吗|呢|吧|啊|有没有|有|没有|没|要|在|给|跟|和|到|从|被|把|让|个|位|单|件|共|月|年|天|周|季度|号|为什么|怎么|哪些|哪个|什么|欠|付|收|[，。？?！!、：:\s]/g;
const ZH_POLITE_OR_TIME_START =
  /^(请问|我想知道|想知道|我想看|想看|帮我|帮忙|麻烦你?|你好|告诉我|查查|查一下|看看|看下|看一下|给我|请|今天|昨天|前天|今年|去年|这个月|本月|上个月|上月|这周|本周|上周|这个星期|上个星期|这季度|本季度?|上季度|最近一周|最近|[，, ])+/;
const ZH_COMMON_SUBJECT = new Set("门市 门店 展厅 分店 仓库 工厂 司机 业务员 销售员 员工 工人 同事 大家 客户 供应商 部门 各部门 销售部 我们 公司 全部 所有人 师傅".split(" "));
const ZH_ROLE_THEN_NAME = /^(客户|司机|员工|工人|供应商|业务员|销售员|师傅|老板)[\u3400-\u9fff]{2,3}$/;
const ZH_ROLE_BEFORE = /(客户|司机|员工|工人|供应商|业务员|销售员|师傅|老板)$/;
const ZH_PERSON_VERB_AFTER = /^(今天|昨天|今年|去年|这个月|本月|上个月|上月|这周|本周|上周|最近|也|都|还|一共|总共)*(欠|卖|送|请假|打卡|做|下单|买|付|收)/;
const ZH_DOCUMENT_AFTER = /^的(订单|送货单|发票|单|应收|应付|欠款|销售|业绩)/;
const ZH_FUNCTION_CHARS = /[的了吗呢吧啊我们你他她这那个些有是在和跟给把被让多少几么什]/g;
const ZH_DETAIL = /(这个|这位|那个|那位|该)(客户|人|员工|同事|司机|供应商|工人|业务员|销售员)|这张|那张|单号|发票号/;
const EN_DETAIL = /\b(this|that|these|those) (customer|client|supplier|vendor|person|staff|employee|driver|worker|salesperson|salesman|agent)s?\b/i;
const WORDS_BEFORE_A_NAME = new Set(["customer", "client", "supplier", "vendor", "driver", "worker", "staff", "employee", "salesperson", "salesman", "agent", "to", "from", "by", "for"]);
const TIME_AND_TALK_WORDS = (
  "today yesterday tomorrow week weeks month months year years quarter daily weekly monthly yearly end start beginning date " +
  "january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec " +
  "monday tuesday wednesday thursday friday saturday sunday please can could would you any anything still been being sell sold owe owes owed " +
  "place placed open need waiting handle handling right each every single one them they their customers suppliers staff people team outlets outlet"
).split(" ");
let knownMemo: Set<string> | null = null;
const knownWords = (): Set<string> =>
  (knownMemo ??= new Set([...METRICS.flatMap((m) => terms(`${m.label} ${m.id.replace(/[._]/g, " ")} ${(m.aliases ?? []).join(" ")}`).map(stem)), ...TIME_AND_TALK_WORDS.map(stem), ...STOP]));

/** Whether a question asks a company figure ("kpi") or about one document, customer, person or supplier ("detail"): a document number; "this customer" / 这个客户; a name (a run of 2 to 4 Chinese characters left over once the registry's words and question words are read, counted only by its place: after a role word (客户 / 司机 / 员工 ...), as the subject (after any polite or time opening, and not a common subject such as 门市 / 仓库 / 大家 / 业务员) followed by a person verb (欠 / 卖 / 送 / 请假 / 打卡 ...), or before 的 + a document word; Chinese written against an unknown Latin word (阿Ming, ABC家具); an unknown capitalised English word; an unknown word after customer / driver / staff / supplier / to / from / by / for). */
export function questionScope(question: string): "kpi" | "detail" {
  if (DOC_NUMBER.test(question) || ZH_DETAIL.test(question) || EN_DETAIL.test(question)) return "detail";
  const en = [...EN_TERMS, ...ZH_TERMS].reduce((t, [re, w]) => t.replace(re, w), question);
  const known = knownWords();
  const isKnown = (w: string) => /^\d+$/.test(w) || STOP.has(w.toLowerCase()) || known.has(stem(w.toLowerCase()));
  if ([...question.matchAll(/[\u3400-\u9fff]([A-Za-z]{2,})|([A-Za-z]{2,})[\u3400-\u9fff]/g)].some((m) => !isKnown(m.slice(1).find(Boolean) ?? ""))) return "detail";
  const asked = question.replace(ZH_POLITE_OR_TIME_START, "");
  const runs = ([...EN_TERMS, ...ZH_TERMS].reduce((t, [re, w]) => t.replace(re, w), asked).replace(ZH_QUESTION_WORDS, " ").match(/[\u3400-\u9fff]+/g) ?? []).filter((run) => run.length >= 2 && run.length <= 4 && run.replace(ZH_FUNCTION_CHARS, "").length > 0);
  for (const run of runs) {
    const at = asked.indexOf(run);
    if (at < 0) continue;
    const after = asked.slice(at + run.length);
    const subject = at === 0 && !ZH_COMMON_SUBJECT.has(run.replace(/们$/, "")) && ZH_PERSON_VERB_AFTER.test(after);
    if (ZH_ROLE_BEFORE.test(asked.slice(0, at)) || ZH_ROLE_THEN_NAME.test(run) || subject || ZH_DOCUMENT_AFTER.test(after)) return "detail";
  }
  const words = en.replace(/[^A-Za-z0-9&' ]+/g, " ").replace(/'s?\b/g, "").split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/[A-Z]/.test(w) && (i > 0 || (w.length > 1 && w === w.toUpperCase())) && !isKnown(w)) return "detail";
    if (i > 0 && WORDS_BEFORE_A_NAME.has(stem(words[i - 1].toLowerCase())) && !isKnown(w)) return "detail";
  }
  return "kpi";
}

/** A document number (HC-SO-013402, PO-2612-0001, 2990-DO-00012): the question is about one record, not a company figure. */
export const DOC_NUMBER = /\b(?=[A-Z0-9-]*[A-Z])[A-Z0-9]{2,}(?:-[A-Z0-9]+)*-\d{3,}\b/i;
/** metric_definition's answer for a question about one record. */
export const DETAIL_ANSWER = "That asks about one record, not a company figure: look it up with search, then fetch or erp_get. It is not a metric.";

const REVENUE_WORD = /\b(revenues?|turnover|pendapatan|hasil)\b|营收|营业额|营业收入/i;
const NET_REVENUE = /\bnet (revenues?|turnover)\b/i;
const NOT_A_WHOLE_MONTH = /\b(today|todays|yesterday|week|weekly|day|daily|pos|booth|per|by|each|outlets?|showrooms?|stores?|branch(es)?|brands?|salesperson|salespeople|hari|minggu|semalam|cawangan|setiap)\b|今天|今日|昨天|昨日|每天|每日|周|星期|门店|分店|展厅|店|品牌|销售员|业务员|各|每个/i;
const SAYS_WHICH = /\bsales?\b|\bbooks?\b|\bbooked\b|\borders?\b|\bposted\b|销售|订单|账上|入账/i;

/** "Revenue" / "turnover" alone names two figures here: orders taken and sales posted in the books. The booked one is offered only to a person who may read it. */
export function revenueReading(question: string, hits: readonly Metric[], booksReadable: boolean): { say: string; metrics: Metric[] } | null {
  const taken = metricById("erp.sales.amount_rm");
  const booked = metricById("erp.pnl.sales_rm");
  if (!taken || !booked || !(hits[0]?.id === taken.id || (NET_REVENUE.test(question) && hits.includes(taken))) || !REVENUE_WORD.test(question) || SAYS_WHICH.test(question)) return null;
  if (NOT_A_WHOLE_MONTH.test(question)) return { metrics: [taken], say: "Give sales orders taken (sales_summary, outlet_sales or pos_sales) and say that is what it is. Revenue posted in the books is only for whole months of the whole company, so it cannot answer this." };
  return booksReadable
    ? { metrics: [taken, booked], say: "Revenue can mean two figures here. Give sales orders taken (sales_summary) and say that is what it is. Then say that sales posted in the books (company_report, profitAndLoss.salesRm) is a different figure, provisional until finance has posted the month, and offer it." }
    : { metrics: [taken], say: "Revenue can mean two figures here. Give sales orders taken (sales_summary) and say that is what it is. Revenue posted in the books needs finance access; say that, never estimate it." };
}

/** metric_definition's answer, the log note (no-guide = unanswered) and the logged target. A caller that does not say is treated as a person who may not read the books. */
export function metricDefinition(args: Record<string, unknown>, booksReadable = false): { body: Obj; note: string; target: string } {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  const question = typeof args.question === "string" ? args.question.trim().slice(0, 300) : "";
  if (id) {
    const m = metricById(id);
    if (m) return { body: { system: SYSTEM_NAME, metric: full(m) }, note: "", target: `metric:${id}` };
    return { body: { system: SYSTEM_NAME, matched: false, answer: `"${id.slice(0, 60)}" is ${NOT_DEFINED}.`, known: METRICS.map((x) => x.id) }, note: NO_GUIDE_NOTE, target: `metric:${redactQuestion(id)}` };
  }
  const notDefined = () => ({
    body: {
      system: SYSTEM_NAME,
      matched: false,
      answer: `That figure is ${NOT_DEFINED}. Say so to the person; do not work it out from other numbers. The question was logged for IT.`,
      known: METRICS.map((x) => ({ id: x.id, label: x.label })),
    },
    note: NO_GUIDE_NOTE,
    target: redactQuestion(question),
  });
  if (question && NOT_REGISTERED.test(question)) return notDefined();
  if (question && questionScope(question) === "detail") {
    return {
      body: { system: SYSTEM_NAME, matched: false, detail: true, answer: DETAIL_ANSWER, next: "search, then fetch or erp_get" },
      note: "",
      target: `metric?detail`,
    };
  }
  const hits = question ? matchMetrics(question) : null;
  if (hits) {
    const two = revenueReading(question, hits, booksReadable);
    if (two) return { body: { system: SYSTEM_NAME, matched: true, ambiguous: two.say, metrics: two.metrics.map(full) }, note: "", target: `metric?${redactQuestion(question)}` };
    if (hits.length) return { body: { system: SYSTEM_NAME, matched: true, metrics: hits.slice(0, 5).map(full) }, note: "", target: `metric?${redactQuestion(question)}` };
    return notDefined();
  }
  return {
    body: {
      system: SYSTEM_NAME,
      count: METRICS.length,
      metrics: METRICS.map((m) => ({ id: m.id, label: m.label, owner_role: m.owner_role, tools: toolsFor(m.id) })),
      how: "Pass id for one metric's definition, source, formula, grain, owner and freshness.",
    },
    note: "",
    target: "metric:list",
  };
}

/** The server-instructions rule for numbers. */
export const METRIC_RULE = `NUMBERS: every figure a quick answer gives is a registered Houzs ERP metric; the answer's metrics[] says which (metric, definition, source, as_of, stale). When asked how a figure is counted, quote its definition; when stale is true, say the data may be behind and why. A number question that maps to no registered metric (metric_definition lists them): call metric_definition with the question, then tell the person it is ${NOT_DEFINED}. Never derive such a figure yourself from erp_get rows or other numbers.`;

/** The metrics whose data can go stale (not read live). */
export const FRESHNESS_CHECKED = METRICS.filter((m) => m.freshness.kind !== "live");

const prevMonth = (today: string): string => {
  const i = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 2;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
};

/** The month data_gaps checks the books for: last month. */
export const booksCheckMonth = prevMonth;

/** data_gaps' stale checks: is last month posted in the books, once its grace is over. dashboard = the finance dashboard for last month, or why it could not be read. */
export function staleChecks(dashboard: { value: unknown } | { unavailable: string }, today: string) {
  const month = prevMonth(today);
  return [...new Set(FRESHNESS_CHECKED.map((m) => m.freshness.kind))].map((kind) => {
    const ms = FRESHNESS_CHECKED.filter((m) => m.freshness.kind === kind);
    const head = { check: kind, metrics: ms.map((m) => m.id), how: ms[0].freshness.how, owner_role: ms[0].owner_role, stale_after: ms[0].stale_after, month };
    if ("unavailable" in dashboard) return { ...head, stale: null, unavailable: dashboard.unavailable };
    const fig = dashboardFigures(dashboard.value, [month]);
    const posted = !!fig && typeof fig.salesSen === "number" && fig.salesSen !== 0;
    const due = monthsPastGrace([month], ms[0].stale_after, today).length > 0;
    return { ...head, posted, stale: due && !posted, ...(due && !posted ? { why: `No sales posted in the books for ${month}, more than ${staleDays(ms[0].stale_after)} days after month end.` } : {}) };
  });
}
