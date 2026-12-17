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
  "week", "quarter", "today", "now", "total", "number", "count", "rm", "by", "per", "all", "company", "companies", "erp", "houzs", "figure",
  "figures", "show", "give", "tell", "rate", "amount", "with", "from", "at", "it", "so", "far", "there", "currently", "right", "2990",
]);
const terms = (s: string): string[] => [...new Set(s.toLowerCase().replace(/[^a-z0-9& ]+/g, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w)))];
const stem = (w: string) => w.replace(/(ies|es|s)$/, "");

const ZH_TERMS: [RegExp, string][] = [
  [/逾期采购订?单|过期采购订?单/g, " overdue purchase orders "],
  [/逾期销售订?单|逾期订单/g, " overdue sales orders "],
  [/采购订?单/g, " purchase orders "],
  [/销售订?单/g, " sales orders "],
  [/逾期|过期/g, " overdue "],
  [/毛利率/g, " gross margin "],
  [/毛利/g, " gross profit "],
  [/净利润?|利润/g, " net profit "],
  [/营业额|营收|销售额|销售|卖了/g, " sales "],
  [/应收(账款|帐款)?|客户欠/g, " receivables "],
  [/应付(账款|帐款)?|欠供应商/g, " payables "],
  [/送货单|交货单/g, " delivery orders "],
  [/送货|交货/g, " deliveries "],
  [/库存/g, " stock "],
  [/售后|投诉/g, " service cases "],
];

export type Unit = "count" | "money" | "percent";
/** A metric's unit: RM (label "(RM)", id _rm), % (label "(%)", id _pct), else a count. */
export const unitOf = (m: Metric): Unit => (/\(RM\)/.test(m.label) || /_rm$/.test(m.id) ? "money" : /\(%\)/.test(m.label) || /_pct$/.test(m.id) ? "percent" : "count");
/** The units a question asks for, read before any word is dropped: how many / number / count; RM / value / amount; % / margin / rate. Empty = no unit asked. */
export function questionUnits(question: string): Set<Unit> {
  const u = new Set<Unit>();
  if (/\bhow many\b|\bnumber of\b|\bno\. of\b|\bcount\b|多少个|几张|几个|几单|几位|几间|几次/i.test(question)) u.add("count");
  if (/\brm\b|\bringgit\b|\bvalue\b|\bamount\b|\bhow much\b|金额|多少钱|的钱|销售额|营业额|营收/i.test(question)) u.add("money");
  if (/%|\bpct\b|\bpercent(age)?\b|\bmargins?\b|\bratios?\b|率/i.test(question)) u.add("percent");
  return u;
}

/** Registered metrics a question names, best first (a match needs half of its meaningful words; rarer words weigh more). A unit the question asks for (how many / RM / %) keeps only metrics in that unit; two units at once is no one figure. null = no meaningful words. */
export function matchMetrics(question: string): Metric[] | null {
  const en = ZH_TERMS.reduce((t, [re, w]) => t.replace(re, w), question);
  const units = questionUnits(question);
  if (units.size > 1) return [];
  const q = terms(en).map(stem);
  if (!q.length) return null;
  const words = METRICS.map((m) => new Set(terms(`${m.label} ${m.id.replace(/[._]/g, " ")} ${(m.aliases ?? []).join(" ")}`).map(stem)));
  const weight = (w: string) => 1 / Math.max(1, words.filter((ws) => ws.has(w)).length);
  return METRICS.map((m, i) => {
    const hits = q.filter((w) => words[i].has(w));
    return { m, hit: hits.length, score: hits.reduce((s, w) => s + weight(w), 0) };
  })
    .filter((x) => !units.size || units.has(unitOf(x.m)))
    .filter((x) => x.hit > 0 && x.hit / q.length >= 0.5)
    .sort((a, b) => b.score - a.score)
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
  description: `The Houzs ERP metric registry: what each figure the quick answers give means (definition, source, formula, grain, data owner, freshness). No arguments = the list; id = one metric; question = which metric answers it. If a number question maps to no metric it answers "${NOT_DEFINED}" and logs the question for IT. Read-only.`,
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

/** metric_definition's answer, the log note (no-guide = unanswered) and the logged target. */
export function metricDefinition(args: Record<string, unknown>): { body: Obj; note: string; target: string } {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  const question = typeof args.question === "string" ? args.question.trim().slice(0, 300) : "";
  if (id) {
    const m = metricById(id);
    if (m) return { body: { system: SYSTEM_NAME, metric: full(m) }, note: "", target: `metric:${id}` };
    return { body: { system: SYSTEM_NAME, matched: false, answer: `"${id.slice(0, 60)}" is ${NOT_DEFINED}.`, known: METRICS.map((x) => x.id) }, note: NO_GUIDE_NOTE, target: `metric:${redactQuestion(id)}` };
  }
  const hits = question ? matchMetrics(question) : null;
  if (hits) {
    if (hits.length) return { body: { system: SYSTEM_NAME, matched: true, metrics: hits.slice(0, 5).map(full) }, note: "", target: `metric?${redactQuestion(question)}` };
    return {
      body: {
        system: SYSTEM_NAME,
        matched: false,
        answer: `That figure is ${NOT_DEFINED}. Say so to the person; do not work it out from other numbers. The question was logged for IT.`,
        known: METRICS.map((x) => ({ id: x.id, label: x.label })),
      },
      note: NO_GUIDE_NOTE,
      target: redactQuestion(question),
    };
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
