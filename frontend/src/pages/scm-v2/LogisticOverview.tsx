// Logistic Overview (owner, 2026-10-16/17; reordered 2026-12-25: what needs somebody first):
//   1. to do now — today's deliveries, past the date, due in 3 days without stock,
//      ready without a date agreed;
//   2. still to deliver as of today — by when it is due, by where the order is;
//   3. delivered in the period — amount, orders, averages, day by day, by region,
//      by category, jobs by type, lorries, on-time delivery;
//   4. reports — weekly and monthly volume, and what is not finished in the system.
// Data: the Delivery Planning board (open orders) and
// GET /api/scm/logistic-overview (the period, weeks, months, process gaps).
import { LorryCapacity } from "./LorryCapacity";
import { LogisticOnTimeSection } from "./LogisticOnTimeSection";
import { useOnTime, onTimeKey, onTimeUrl, type OnTimeData } from "../../vendor/scm/lib/on-time-queries";
import { CacheStamp } from "../../components/CacheStamp";
import { useCacheRefresh, withFresh, oldestCachedAt } from "../../lib/cacheStamp";
import { jobDone } from "./logisticDone";
import { useJobProgressMap } from "../../vendor/scm/lib/job-progress-queries";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { OWN_MONEY_NOTE, withMoney } from "./logisticMoney";
import { PageHeader } from "../../components/Layout";
import { authedFetch } from "../../vendor/scm/lib/authed-fetch";
import { api } from "../../api/client";
import { DELIVERY_STATES, DELIVERY_STATE_LABEL, rowRefOf, sumPerOrder, type PlanningOrder } from "../../vendor/scm/lib/delivery-planning-queries";
import { useBandedBoard } from "../../vendor/scm/lib/delivery-board-bands";
import { useBoardRefresh } from "../../vendor/scm/lib/board-change-poll";
import { BoardLoadStatus } from "../../vendor/scm/components/BoardLoadStatus";
import { fmtDate, fmtSen } from "../../../../shared/src/vendor/shared/format";
import { cn } from "../../lib/utils";
import { Panel, Toggle } from "../../components/scm-v2/OverviewKit";
import { PageFilters } from "../../components/scm-v2/PageFilters";
import { FigureTable, type Figure } from "../../components/scm-v2/FigureTable";
import { useSmallViewport } from "../../hooks/useSmallViewport";
import { DashboardPeriodPicker, periodEnd, useDashboardPeriod } from "../../components/scm-v2/DashboardPeriod";
import { LogisticPeriodSection, type PeriodTotals } from "./LogisticPeriodSection";
import { LogisticLorryDrawer, type LorryWorkRow } from "./LogisticLorryDrawer";
import { focusPeriod, jobDate, lorryOtherJobs, windowsInRange } from "./logisticFocus";
import { regionOf } from "../../vendor/shared/logistic-region";
import { LogisticDailySection, LorrySection, type DoDrill } from "./LogisticDailySection";
import type { DoRow } from "./LogisticPeriodSection";
import { DrillDrawer, col, type Drill } from "../../components/scm-v2/DrillDrawer";
import { humaniseStatusKey } from "../../../../shared/src/vendor/scm/lib/status-pill";
import { DELIVER_BEFORE_LABEL, isAfterDeliverBefore } from "../../vendor/scm/lib/deliver-before";
import { DeliverBeforeText } from "../../vendor/scm/components/DeliverBeforeText";
import { Columns, SplitBar, Tile, TONE, PALETTE } from "../../components/scm-v2/Charts";
import { deliveryProgressBreakdown, messageStatusBreakdown, ordersOfSlice, progressKeyOf, topWithOther, NO_MESSAGE_STATUS, OUT_NOT_CLOSED } from "./logisticStatus";
import { useToday } from "../../hooks/useToday";

const PROGRESS_TONES = ["main", "warn", "bad", "good"] as const;
const PROGRESS_TONE: Record<string, keyof typeof TONE> = Object.fromEntries(
  [...DELIVERY_STATES.map((s, i) => [s, PROGRESS_TONES[i] ?? "muted"]), [OUT_NOT_CLOSED, "warn"]],
);

type Week = { from: string; to: string; doCount: number; doAmountSen: number; delivered: number; current: boolean };
type History = {
  cachedAt?: string;
  today: string; thisMonday: string; weeks: Week[]; deliveredMonths: Array<{ month: string; doCount: number; doAmountSen: number }>;
  months: Array<{ month: string; doCount: number; doAmountSen: number }>;
  deliveredOwing: { count: number; balanceSen: number; oldestDays: number };
  deliveredOwingOver30: { count: number; balanceSen: number; oldestDays: number };
  doNotClosed: { count: number; amountSen: number; over30: number; over30Sen: number };
  doNoCost: { count: number; amountSen: number };
  period: PeriodTotals;
  moneyScope?: "own";
};

const DAY = 86400000;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const dd = (d: string) => d.slice(5).replace("-", "/");
// Money reads like AutoCount everywhere: "RM 15,000.00" (owner 2026-09-15).
const rm = fmtSen;
const n = (v: number) => v.toLocaleString();
const orders = (count: number) => `${n(count)} ${count === 1 ? "order" : "orders"}`;
const FOLLOW_UP: Array<[string, RegExp]> = [
  ["Waiting for the customer to reply", /Done Send|Done Amend|To Remind Customer Reply/i],
  ["To reschedule", /Pending Reschedule|Postpone/i],
  ["Delivery date not sent yet", /To Send Delivery Date|Not Sent/i],
  ["Balance to collect", /Collect Balance|Balance Reminder/i],
  ["Date agreed", /Done Scheduling|Driver|Done Remind|Done Postage|Done Delivered/i],
  ["Address or contact wrong", /Invalid/i],
];
const followUpOf = (s: string | null) => (s ? FOLLOW_UP.find(([, rx]) => rx.test(s))?.[0] ?? "Other" : "No follow-up yet");

const stockWords = (o: PlanningOrder): string => {
  if (o.is_ship_ready) return "Ready";
  const status = o.stock_status === "PENDING" ? null : o.stock_status;
  return o.stock_remark || (status ? humaniseStatusKey(status) : "Not ready");
};

/** `embedded`: inside the phone shell, which draws its own header. */
export function LogisticOverview({ embedded }: { embedded: boolean }) {
  const today = useToday();
  const small = useSmallViewport();
  const navigate = useNavigate();
  const [period, setPeriod] = useDashboardPeriod(today, "from", "to", []);
  /* Every warehouse unless one is picked (owner 2026-10-17). */
  const [params, setParams] = useSearchParams();
  const warehouse = params.get("warehouse") ?? "";
  const setWarehouse = (w: string) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (w) next.set("warehouse", w); else next.delete("warehouse");
    return next;
  }, { replace: true });
  const board = useBandedBoard({ state: "ALL", first: 1 });
  const boardRefresh = useBoardRefresh({ changeFeed: false, countsState: null });
  const boardRows = board.orders;
  const companies = useQuery({ queryKey: ["companies"], queryFn: () => api.get<{ activeCompanyCode: string | null }>("/api/companies"), staleTime: 300_000 });
  const activeCode = companies.data?.activeCompanyCode ?? null;
  const histUrl = `/logistic-overview?from=${period.from}&to=${period.to}${warehouse ? `&warehouse=${warehouse}` : ""}`;
  const histKey = ["logistic-overview", period.from, period.to, warehouse];
  const hist = useQuery({
    queryKey: histKey,
    queryFn: () => authedFetch<History>(histUrl),
    staleTime: 60_000,
  });
  const onTime = useOnTime(period.from, period.to, warehouse || null);
  const { refresh, refreshing } = useCacheRefresh();
  const onRefresh = () => { boardRefresh.refreshNow(); void refresh([
    { queryKey: histKey, load: () => authedFetch<History>(withFresh(histUrl)) },
    { queryKey: onTimeKey(period.from, period.to, warehouse || null), load: () => authedFetch<OnTimeData>(withFresh(onTimeUrl(period.from, period.to, warehouse || null))) },
  ]); };
  const boardAt = board.updatedAt ? new Date(board.updatedAt).toISOString() : null;
  const stamp = hist.data ? <CacheStamp cachedAt={oldestCachedAt([hist.data.cachedAt, onTime.data?.cachedAt, boardAt])} onRefresh={onRefresh} refreshing={refreshing || hist.isFetching} />
    : hist.isFetching ? <span className="text-[11.5px] text-ink-muted">Loading…</span> : null;

  const warehouses = useMemo(() => {
    const map = new Map<string, string>();
    for (const o of boardRows) if (o.warehouse_id && (!activeCode || !o.company_code || o.company_code === activeCode)) map.set(o.warehouse_id, [o.warehouse_name, o.warehouse_code].filter(Boolean).join(" · ") || o.warehouse_id);
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [boardRows, activeCode]);
  const allRows: PlanningOrder[] = useMemo(() => boardRows
    .filter((o) => !activeCode || !o.company_code || o.company_code === activeCode)
    .filter((o) => !warehouse || o.warehouse_id === warehouse), [boardRows, warehouse, activeCode]);
  const region = params.get("region");
  const setRegion = (r: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (r) next.set("region", r); else next.delete("region");
    return next;
  }, { replace: true });
  const day = params.get("day");
  const setDay = (d: string | null) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (d) next.set("day", d); else next.delete("day");
    return next;
  }, { replace: true });
  const regionRows: PlanningOrder[] = useMemo(() => (region ? allRows.filter((o) => regionOf(o.customer_state) === region) : allRows), [allRows, region]);
  const rows: PlanningOrder[] = useMemo(() => allRows.filter((o) => o.row_type === "so"), [allRows]);
  /* Every open sales order, as of today, by when it is due (owner 2026-10-17:
     3 days, a week, two weeks, a month, later), with how many are short of
     stock and how many have a date agreed with the customer. */
  const progressMap = useJobProgressMap(true);
  const open = useMemo(() => rows.filter((o) => !jobDone(o, progressMap)), [rows, progressMap]);
  const buckets = useMemo(() => {
    const defs: Array<{ key: string; label: string; color: string; test: (e: string | null) => boolean }> = [
      { key: "overdue", label: "Past delivery date", color: TONE.bad, test: (e) => !!e && e < today },
      { key: "d3", label: "Within 3 days", color: TONE.warn, test: (e) => !!e && e >= today && e <= addDays(today, 3) },
      { key: "d7", label: "4 – 7 days", color: "#d9b25c", test: (e) => !!e && e > addDays(today, 3) && e <= addDays(today, 7) },
      { key: "d14", label: "8 – 14 days", color: PALETTE[2]!, test: (e) => !!e && e > addDays(today, 7) && e <= addDays(today, 14) },
      { key: "d30", label: "15 – 30 days", color: PALETTE[0]!, test: (e) => !!e && e > addDays(today, 14) && e <= addDays(today, 30) },
      { key: "later", label: "After 30 days", color: "#9aa39a", test: (e) => !!e && e > addDays(today, 30) },
      { key: "none", label: "No date yet", color: "#c9cdc4", test: (e) => !e },
    ];
    return defs.map((b) => {
      const xs = open.filter((o) => b.test(o.effective_delivery_date ?? null));
      return { ...b, rows: xs, count: xs.length, sen: sumPerOrder(xs), notReady: xs.filter((o) => !o.is_ship_ready).length, confirmed: xs.filter((o) => !!o.amended_delivery_date).length };
    });
  }, [open, today]);
  /* Overdue (owner 2026-10-17): the goods are ready but the order is not
     delivered and no delivery date has been confirmed with the customer yet —
     stock sitting in the warehouse waiting on us. Oldest customer date first. */
  const overdueRows = open.filter((o) => o.is_ship_ready && !o.amended_delivery_date)
    .sort((a, b) => String(a.customer_delivery_date ?? "9999").localeCompare(String(b.customer_delivery_date ?? "9999")));
  const overdueSen = sumPerOrder(overdueRows);
  const past = buckets[0]?.rows ?? [];
  const urgent = (buckets[1]?.rows ?? []).filter((o) => !o.is_ship_ready);
  const todays = open.filter((o) => o.effective_delivery_date === today);
  const openSen = sumPerOrder(open);
  const noPhone = open.filter((o) => !String(o.phone ?? "").trim());
  const ready = open.filter((o) => o.is_ship_ready);

  const h = hist.data;
  const showMoney = !!h && h.moneyScope !== "own";
  const withSum = (sen: number) => (showMoney ? fmtSen(sen) : "");
  const focus = useMemo(() => (h?.period ? focusPeriod(h.period, region, day) : null), [h, region, day]);
  const [reportSize, setReportSize] = useState<"week" | "fortnight" | "month">("week");
  const weeks = useMemo(() => {
    const orders = regionRows.filter((o) => o.row_type === "so");
    return windowsInRange(period.from, periodEnd(period), reportSize).map((w) => {
      const xs = orders.filter((o) => { const d = jobDate(o); return !!d && d >= w.from && d <= w.to; });
      return {
        ...w, rows: xs, doCount: xs.length, doAmountSen: sumPerOrder(xs),
        delivered: xs.filter((o) => jobDone(o, progressMap)).length, current: today >= w.from && today <= w.to,
      };
    });
  }, [regionRows, reportSize, period, today]);
  const months = (h?.months ?? []).map((m) => ({ ...m, confirmed: h?.deliveredMonths.find((x) => x.month === m.month)?.doCount ?? 0 }));
  const loading = board.firstLoading || hist.isLoading;
  const [monthPick, setMonthBy] = useState<"amount" | "orders">("amount");
  const [weekPick, setWeekBy] = useState<"amount" | "orders">("amount");
  /* The second layer (owner 2026-10-18): a figure opens the rows behind it. */
  const monthBy = hist.data && hist.data.moneyScope !== "own" ? monthPick : "orders";
  const weekBy = hist.data && hist.data.moneyScope !== "own" ? weekPick : "orders";
  const [doDrill, setDoDrill] = useState<Drill<DoRow> | null>(null);
  const [soDrill, setSoDrill] = useState<Drill<PlanningOrder> | null>(null);
  const openDos: DoDrill = (title, keep) => setDoDrill({
    title, subtitle: `${fmtDate(period.from)} – ${fmtDate(period.to)}`, rows: (h?.period.doList ?? []).filter(keep).sort((a, b) => b.date.localeCompare(a.date)), rowKey: (d) => d.id,
    onRow: (d) => navigate(`/scm/delivery-orders/${d.id}`), groupBy: (d) => fmtDate(d.date),
    columns: [
      col<DoRow>("DO", true, (d) => <span className="text-primary">{d.doNumber ?? "—"}</span>, (d) => d.doNumber ?? "", null, null, "line"),
      col<DoRow>("Date", false, (d) => fmtDate(d.date), null, null, null, "off"),
      col<DoRow>("Customer", true, (d) => d.customer ?? "—", (d) => d.customer ?? "", null, null, "name"),
      col<DoRow>("Region", true, (d) => d.region, (d) => d.region, null, null, "line"),
      col<DoRow>("Lorry", true, (d) => d.lorry ?? "—", (d) => d.lorry ?? "", null, null, "line"),
      col<DoRow>("Amount", false, (d) => (Number.isFinite(d.amountSen) ? fmtSen(d.amountSen) : ""), null, showMoney ? (d) => d.amountSen : null, showMoney ? fmtSen : null, "main"),
    ],
  });
  const [lorryDrill, setLorryDrill] = useState<string | null>(null);
  const lorryWork = (plate: string): LorryWorkRow[] => {
    const from = day ?? period.from;
    const to = day ?? period.to;
    const dos = (h?.period.doList ?? []).filter((d) => d.lorry === plate && d.date >= from && d.date <= to && (!region || d.region === region)).map((d): LorryWorkRow => ({
      key: d.id, date: d.date, type: "Delivery", ref: d.doNumber ?? "—", customer: d.customer ?? "—", region: d.region, amountSen: d.amountSen,
      onOpen: () => navigate(`/scm/delivery-orders/${d.id}`),
    }));
    const others = lorryOtherJobs(h?.period.lorryJobs ?? [], plate, from, to, region, new Set(dos.map((d) => d.key))).map((j, i): LorryWorkRow => ({
      key: `job-${i}`, date: j.date, type: j.type, ref: j.ref ?? "—", customer: j.customer ?? "—", region: "—", amountSen: 0,
      onOpen: j.assrId ? () => navigate(`/assr/${j.assrId}`) : null,
    }));
    return [...dos, ...others];
  };
  const openSos = (title: string, xs: PlanningOrder[], subtitle: string, byDay: boolean) => setSoDrill({
    title, subtitle, rowKey: rowRefOf,
    rows: byDay ? [...xs].sort((a, b) => (jobDate(a) ?? "").localeCompare(jobDate(b) ?? "")) : xs,
    groupBy: byDay ? (o) => { const at = jobDate(o); return at ? fmtDate(at) : "No date"; } : null,
    onRow: (o) => navigate(`/scm/sales-orders/${o.so_doc_no}`),
    columns: [
      col<PlanningOrder>("Status", true, (o) => DELIVERY_STATE_LABEL[o.delivery_state as keyof typeof DELIVERY_STATE_LABEL] , (o) => o.delivery_state, null, null, "line"),
      col<PlanningOrder>("Order", true, (o) => <span className="text-primary">{o.so_doc_no}</span>, (o) => o.so_doc_no, null, null, "line"),
      col<PlanningOrder>("Customer", true, (o) => o.debtor_name ?? "—", (o) => o.debtor_name ?? "", null, null, "name"),
      col<PlanningOrder>("Delivery", false, (o) => fmtDate(o.effective_delivery_date), null, null, null, "line"),
      col<PlanningOrder>(DELIVER_BEFORE_LABEL, false, (o) => <DeliverBeforeText value={o.customer_deliver_by_date} late={isAfterDeliverBefore(o.effective_delivery_date, o.customer_deliver_by_date)} className={null} toneClassName={null} />, null, null, null, "line"),
      col<PlanningOrder>("Stock", true, stockWords, stockWords, null, null, "line"),
      col<PlanningOrder>("Follow-up", true, (o) => followUpOf(o.delivery_message_status), (o) => followUpOf(o.delivery_message_status), null, null, "line"),
      ...(showMoney ? [col<PlanningOrder>("Amount", false, (o) => fmtSen(o.local_total_sen), null, (o) => o.local_total_sen, fmtSen, "main")] : []),
    ],
  });
  const followMap = new Map<string, { count: number; sen: number }>();
  for (const o of open) { const k = followUpOf(o.delivery_message_status); const g = followMap.get(k) ?? { count: 0, sen: 0 }; g.count += 1; followMap.set(k, g); }
  for (const [k, g] of followMap) g.sen = sumPerOrder(open.filter((o) => followUpOf(o.delivery_message_status) === k));
  const follow = [...followMap.entries()].sort((a, b) => b[1].count - a[1].count);
  /* Order-status breakdowns (owner 2026-11-04): every sales order on the board,
     by delivery progress and by the customer-message status. */
  const progress = useMemo(() => deliveryProgressBreakdown(rows, (o) => jobDone(o, progressMap)), [rows, progressMap]);
  const [progressPick, setProgressPick] = useState<string | null>(null);
  const pickedRows = useMemo(() => (progressPick ? rows.filter((o) => progressKeyOf(o, (x) => jobDone(x, progressMap)) === progressPick) : rows), [rows, progressPick, progressMap]);
  const msgStatus = useMemo(() => topWithOther(messageStatusBreakdown(pickedRows), 7), [pickedRows]);
  const pickedLabel = progress.find((s) => s.key === progressPick)?.label ?? null;
  const daysOver = (e: string | null) => (e ? Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${e}T00:00:00Z`)) / DAY) : 0);
  const asOfToday = "open sales orders, as of today";
  const orderFigure: Figure<PlanningOrder> = { k: "order", label: "Order", left: true, phone: "line", cell: (o) => <Link to={`/scm/sales-orders/${o.so_doc_no}`} className="text-primary hover:underline">{o.so_doc_no}</Link> };
  const customerFigure: Figure<PlanningOrder> = { k: "customer", label: "Customer", left: true, phone: "name", tone: () => "max-w-[180px] truncate", cell: (o) => o.debtor_name ?? "—" };
  const amountFigure: Figure<PlanningOrder> = { k: "amount", label: "Amount", phone: "main", cell: (o) => fmtSen(o.local_total_sen) };
  const followFigure: Figure<PlanningOrder> = { k: "follow", label: "Follow-up", left: true, phone: "line", tone: () => "text-ink-secondary", cell: (o) => followUpOf(o.delivery_message_status) };
  const stockFigure: Figure<PlanningOrder> = { k: "stock", label: "Stock", left: true, phone: "line", tone: (o) => (o.is_ship_ready ? "text-synced" : "text-err"), cell: stockWords };
  const overdueFigures: Array<Figure<PlanningOrder>> = [orderFigure, customerFigure,
    { k: "date", label: "Customer date", phone: "line", cell: (o) => fmtDate(o.customer_delivery_date) },
    { k: "days", label: "Days to / past", phone: "line", tone: (o) => (!o.customer_delivery_date ? "text-ink-muted" : daysOver(o.customer_delivery_date) > 0 ? "font-semibold text-err" : "text-ink-secondary"),
      cell: (o) => (!o.customer_delivery_date ? "—" : daysOver(o.customer_delivery_date) > 0 ? `${daysOver(o.customer_delivery_date)} past` : `in ${-daysOver(o.customer_delivery_date)}`) },
    amountFigure, followFigure];
  const urgentFigures: Array<Figure<PlanningOrder>> = [orderFigure, customerFigure,
    { k: "delivery", label: "Delivery", phone: "line", cell: (o) => fmtDate(o.effective_delivery_date) },
    { k: "before", label: DELIVER_BEFORE_LABEL, phone: "line", cell: (o) => <DeliverBeforeText value={o.customer_deliver_by_date} late={isAfterDeliverBefore(o.effective_delivery_date, o.customer_deliver_by_date)} className={null} toneClassName={null} /> },
    stockFigure];
  const todayFigures: Array<Figure<PlanningOrder>> = [orderFigure, customerFigure, { k: "state", label: "State", left: true, phone: "line", cell: (o) => o.customer_state ?? "—" }, amountFigure, stockFigure, followFigure];
  type Bucket = (typeof buckets)[number];
  const bucketFigures: Array<Figure<Bucket>> = [
    { k: "due", label: "Due", left: true, phone: "name", cell: (b) => <><span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: b.color }} />{b.label}</>, total: "Total" },
    { k: "orders", label: "Orders", phone: "main", tone: (b) => (b.key === "overdue" && b.count ? "font-semibold text-err" : ""), cell: (b) => b.count, total: open.length },
    { k: "amount", label: "Amount", phone: "line", cell: (b) => fmtSen(b.sen), say: (b) => (b.count ? fmtSen(b.sen) : null), total: fmtSen(openSen) },
    { k: "notReady", label: "Stock not ready", phone: "line", tone: (b) => (b.notReady && (b.key === "overdue" || b.key === "d3") ? "text-err" : ""), cell: (b) => b.notReady, say: (b) => (b.notReady ? `${b.notReady} without stock` : null), total: buckets.reduce((a, b) => a + b.notReady, 0) },
    { k: "agreed", label: "Date agreed with customer", phone: "line", cell: (b) => (b.key === "none" ? "—" : b.confirmed), say: (b) => (b.key === "none" || !b.count ? null : `${b.confirmed} with a date agreed`), total: buckets.reduce((a, b) => a + b.confirmed, 0) },
  ];
  type Follow = (typeof follow)[number];
  const followFigures: Array<Figure<Follow>> = [
    { k: "k", label: "Customer follow-up", left: true, phone: "name", tone: ([k]) => (k.startsWith("Waiting") || k.startsWith("To reschedule") ? "text-warning-text" : ""), cell: ([k]) => k },
    { k: "count", label: "Orders", phone: "main", cell: ([, g]) => g.count },
    { k: "sen", label: "Amount", phone: "line", cell: ([, g]) => fmtSen(g.sen), say: ([, g]) => fmtSen(g.sen) },
  ];
  type Message = (typeof msgStatus)[number];
  const messageFigures: Array<Figure<Message>> = [
    { k: "status", label: "Message status", left: true, phone: "name", tone: (x) => (x.key === NO_MESSAGE_STATUS || x.key === "__other__" ? "text-ink-muted" : "text-primary"), cell: (x) => x.label },
    { k: "orders", label: "Orders", phone: "main", cell: (x) => n(x.count) },
    { k: "share", label: "Share", phone: "line", cell: (x) => `${x.pct}%`, say: (x) => `${x.pct}%` },
    { k: "amount", label: "Amount", phone: "line", cell: (x) => fmtSen(x.sen), say: (x) => fmtSen(x.sen) },
  ];
  type ReportRow = (typeof weeks)[number];
  const average = (sen: number, count: number) => (count ? rm(Math.round(sen / count)) : "—");
  const reportFigures: Array<Figure<ReportRow>> = [
    { k: "when", label: { week: "Week", fortnight: "Fortnight", month: "Month" }[reportSize], left: true, phone: "name", cell: (w) => <>{w.label} <span className="font-normal text-ink-muted">{dd(w.from)} – {dd(w.to)}</span>{w.current ? " · now" : ""}</> },
    { k: "due", label: "Orders due", phone: weekBy === "orders" ? "main" : "line", cell: (w) => w.doCount, say: (w) => `${w.doCount} due` },
    { k: "amount", label: "Amount", phone: weekBy === "amount" ? "main" : "line", cell: (w) => rm(w.doAmountSen), say: (w) => rm(w.doAmountSen) },
    { k: "average", label: "Average order", phone: "line", cell: (w) => average(w.doAmountSen, w.doCount), say: (w) => (w.doCount ? `${average(w.doAmountSen, w.doCount)} an order` : null) },
    { k: "delivered", label: "Delivered", phone: "line", cell: (w) => w.delivered, say: (w) => (w.doCount ? `${w.delivered} delivered` : null) },
    { k: "left", label: "To deliver", phone: "line", tone: (w) => (w.doCount > w.delivered && w.to < today ? "text-err" : ""), cell: (w) => w.doCount - w.delivered, say: (w) => (w.doCount > w.delivered ? `${w.doCount - w.delivered} to deliver` : null) },
  ];
  type MonthRow = (typeof months)[number];
  const monthFigures: Array<Figure<MonthRow>> = [
    { k: "month", label: "Month", left: true, phone: "name", cell: (x) => x.month.replace("-", "/") },
    { k: "do", label: "Delivery orders", phone: monthBy === "orders" ? "main" : "line", cell: (x) => x.doCount, say: (x) => `${x.doCount} delivery orders` },
    { k: "amount", label: "Amount", phone: monthBy === "amount" ? "main" : "line", cell: (x) => rm(x.doAmountSen), say: (x) => rm(x.doAmountSen) },
    { k: "average", label: "Average order", phone: "line", cell: (x) => average(x.doAmountSen, x.doCount), say: (x) => (x.doCount ? `${average(x.doAmountSen, x.doCount)} an order` : null) },
    { k: "confirmed", label: "Confirmed delivered", phone: "line", cell: (x) => x.confirmed, say: (x) => `${x.confirmed} confirmed delivered` },
  ];

  /* Owner 2026-11-07: Lorry Capacity is this page's second view, on the same period and
     the same lorry figures. ?view=capacity holds it. */
  const view = params.get("view") === "capacity" ? "capacity" : "deliveries";
  const setView = (v: "deliveries" | "capacity") => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (v === "capacity") next.set("view", "capacity"); else next.delete("view");
    return next;
  }, { replace: true });
  const viewSwitch = (
    <div className="inline-flex rounded-lg border border-border bg-surface p-0.5" role="tablist" aria-label="Logistic view">
      {([["deliveries", "Deliveries"], ["capacity", "Lorry capacity"]] as const).map(([k, label]) => (
        <button key={k} type="button" role="tab" aria-selected={view === k} onClick={() => setView(k)}
          className={view === k ? "rounded-md bg-primary px-3 py-1.5 text-[12.5px] font-semibold text-white" : "rounded-md px-3 py-1.5 text-[12.5px] font-semibold text-ink-secondary hover:text-ink"}>{label}</button>
      ))}
    </div>
  );
  const header = !embedded && <PageHeader eyebrow="Supply chain · Transportation" title="Logistic Overview" />;

  if (view === "capacity") {
    return (
      <div className="space-y-4">
        {header}
        <div className="flex flex-wrap items-center gap-2">
          {viewSwitch}
          <DashboardPeriodPicker period={period} today={today} onChange={setPeriod} />
          {stamp}
        </div>
        {hist.error && <div className="rounded-md border border-err/40 bg-err/5 px-3 py-2 text-[12.5px] text-err">Could not load: {(hist.error as Error).message}</div>}
        <LorryCapacity period={{ from: period.from, to: period.to }} overviewLorries={h?.period.byLorry ?? []} />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {header}
      <div className="flex flex-wrap items-center gap-2">
        {viewSwitch}
        <DashboardPeriodPicker period={period} today={today} onChange={setPeriod} />
        <PageFilters onClear={() => { setWarehouse(""); setRegion(null); }} filters={[
          { label: "Warehouse", all: "All warehouses", value: warehouse, options: warehouses, onChange: setWarehouse },
          ...(h?.period ? [{ label: "Region", all: "All regions", value: region ?? "", options: [...new Set([...h.period.byRegion.map((r) => r.region), ...(region ? [region] : [])])].map((r) => [r, r] as const), onChange: (v: string) => setRegion(v || null) }] : []),
        ]} />
        {stamp}
      </div>
      <BoardLoadStatus updatedAt={0} bands={board} onRefresh={boardRefresh.refreshNow} />
      {h?.moneyScope === "own" && <p className="text-[12.5px] text-ink-secondary">{OWN_MONEY_NOTE}</p>}
      {hist.error && <div className="rounded-md border border-err/40 bg-err/5 px-3 py-2 text-[12.5px] text-err">Could not load: {(hist.error as Error).message}</div>}

      <div className="flex flex-wrap items-baseline justify-between gap-2 pt-1">
        <h2 className="text-[14px] font-semibold text-ink">To do now</h2>
        <Link to={`/scm/fleet-day?date=${today}`} className="text-[12.5px] font-semibold text-primary hover:underline">Open Last Mile</Link>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Delivering today" tone="main" trend={null} value={loading ? "…" : orders(todays.length)} note={withSum(sumPerOrder(todays))}
          onClick={todays.length ? () => openSos("Delivering today", todays, "dated today, not yet delivered", false) : null} />
        <Tile label="Past the delivery date" tone={past.length ? "bad" : "good"} trend={null} value={loading ? "…" : orders(past.length)} note={past.length ? withSum(sumPerOrder(past)) : "nothing is late"}
          onClick={past.length ? () => openSos("Past the delivery date", past, asOfToday, true) : null} />
        <Tile label="Due in 3 days, no stock" tone={urgent.length ? "warn" : "good"} trend={null} value={loading ? "…" : orders(urgent.length)} note={urgent.length ? "chase the stock or move the date" : "all have their stock"}
          onClick={urgent.length ? () => openSos("Due in 3 days, stock not ready", urgent, asOfToday, true) : null} />
        <Tile label="Ready, no date agreed" tone={overdueRows.length ? "warn" : "good"} trend={null} value={loading ? "…" : orders(overdueRows.length)} note={!overdueRows.length ? "every ready order has a date" : showMoney ? `${fmtSen(overdueSen)} waiting for a date` : "waiting for a date"}
          onClick={overdueRows.length ? () => openSos("Ready, no delivery date agreed", overdueRows, asOfToday, false) : null} />
      </div>
      {!small && (todays.length > 0 || overdueRows.length > 0 || urgent.length > 0) && (
        <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
          {overdueRows.length > 0 && <Panel phone="open" title="Ready, no delivery date agreed" note={[orders(overdueRows.length), withSum(overdueSen)].filter(Boolean).join(" · ")} how={["The stock is ready, but no delivery date is agreed with the customer yet. The oldest customer date comes first."]}>
            <FigureTable rows={overdueRows} figures={withMoney(overdueFigures, showMoney)} rowKey={rowRefOf} onRow={null} rowAction={null} sort={null} height={420} empty="" />
          </Panel>}
          {urgent.length > 0 && <Panel phone="open" title="Due in 3 days, stock not ready" note={orders(urgent.length)} how={null}>
            <FigureTable rows={urgent} figures={urgentFigures} rowKey={rowRefOf} onRow={null} rowAction={null} sort={null} height={420} empty="" />
          </Panel>}
          {todays.length > 0 && <Panel phone="open" title="Delivering today" note={`${orders(todays.length)}, not yet delivered`} how={null}>
            <FigureTable rows={todays} figures={withMoney(todayFigures, showMoney)} rowKey={rowRefOf} onRow={null} rowAction={null} sort={null} height={420} empty="" />
          </Panel>}
        </div>
      )}

      <h2 className="pt-2 text-[14px] font-semibold text-ink">Still to deliver</h2>
      <Panel phone="open" title={loading ? "Loading the orders…" : [orders(open.length), withSum(openSen)].filter(Boolean).join(" · ")} note={loading ? null : `${ready.length} ready to ship`} how={[
        `Every sales order not yet delivered, as of today, by its delivery date${warehouse ? ", for this warehouse" : ""}.`,
        "Customer follow-up is the message status filled in on Delivery Planning.",
      ]}>
        <SplitBar format={n} legend={false} parts={buckets.map((b) => ({ label: b.label, value: b.count, color: b.color }))} />
        <div className="mt-3 grid gap-4 xl:grid-cols-[1.5fr_1fr] [&>*]:min-w-0">
          <FigureTable rows={buckets.filter((b) => b.count > 0 || !small)} figures={withMoney(bucketFigures, showMoney)} rowKey={(b) => b.key} onRow={(b) => openSos(`Due · ${b.label}`, b.rows, asOfToday, true)} rowAction={null} sort={null} empty="Nothing is waiting to be delivered." />
          <FigureTable rows={follow} figures={withMoney(followFigures, showMoney)} rowKey={([k]) => k} onRow={([k]) => openSos(k, open.filter((o) => followUpOf(o.delivery_message_status) === k), asOfToday, true)} rowAction={null} sort={null} empty="No open order." />
        </div>
      </Panel>

      <Panel phone="closed" title="Where the orders are" note={`${n(rows.length)} sales orders`} how={[
        "Every sales order on Delivery Planning, with those delivered recently.",
        "Message status is what was last sent to the customer or answered, as filled in on Delivery Planning. Press a state above to see only its orders.",
      ]}>
        {rows.length === 0 ? <p className="text-[12.5px] text-ink-muted">No orders on Delivery Planning.</p> : (
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
              {progress.map((s) => (
                <div key={s.key} className={cn("rounded-xl", progressPick === s.key && "ring-2 ring-primary")}>
                  <Tile label={s.label} tone={PROGRESS_TONE[s.key] ?? "muted"} trend={null}
                    onClick={() => setProgressPick(progressPick === s.key ? null : s.key)}
                    value={n(s.count)} note={[`${s.pct}%`, withSum(s.sen)].filter(Boolean).join(" · ")} />
                </div>
              ))}
            </div>
            <div>
              {pickedLabel && (
                <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
                  <span className="font-semibold text-ink">{pickedLabel}</span>
                  <button type="button" className="min-h-[36px] font-semibold text-primary hover:underline sm:min-h-0" onClick={() => openSos(pickedLabel, pickedRows, "sales orders on Delivery Planning", true)}>See these orders</button>
                  <button type="button" className="min-h-[36px] text-primary hover:underline sm:min-h-0" onClick={() => setProgressPick(null)}>All orders</button>
                </div>
              )}
              <FigureTable rows={msgStatus} figures={withMoney(messageFigures, showMoney)} rowKey={(x) => x.key} rowAction={null} sort={null} empty="No order here."
                onRow={(x) => openSos([x.label, pickedLabel].filter(Boolean).join(" · "), ordersOfSlice(pickedRows, x.key, msgStatus), "sales orders on Delivery Planning", true)} />
            </div>
          </div>
        )}
      </Panel>

      <h2 className="pt-2 text-[14px] font-semibold text-ink">Delivered · {period.label}</h2>
      <LogisticPeriodSection showMoney={showMoney} rows={regionRows} period={period} progress={progressMap} totals={focus} onDrill={openDos} />
      {h?.period && focus && <LogisticDailySection showMoney={showMoney} days={focus.days} regions={h.period.byRegion} region={region} setRegion={setRegion} day={day} setDay={setDay} onDrill={openDos} />}
      {focus && <LorrySection showMoney={showMoney} lorries={focus.byLorry} days={focus.lorryDayList} recorded={focus.lorry.recordedOrders} total={focus.lorry.lorryRegionOrders} region={region} day={day} onLorry={setLorryDrill} />}
      <LogisticOnTimeSection data={onTime.data ?? null} loading={onTime.isLoading} error={onTime.error ? (onTime.error as Error).message : null} />

      <h2 className="pt-2 text-[14px] font-semibold text-ink">Reports</h2>
      <Panel phone="closed" title={`${{ week: "Weekly", fortnight: "Bi-weekly", month: "Monthly" }[reportSize]} report${region ? ` · ${region}` : ""}`} note={period.label} how={[
        "Every order by its delivery date on Delivery Planning, else its sales exemption date, confirmed or not: how much is due and how much is still to deliver.",
        "Press a row for its orders.",
      ]}
        right={<span className="flex flex-wrap items-center gap-2">
          <Toggle value={reportSize} options={[["week", "Weekly"], ["fortnight", "Bi-weekly"], ["month", "Monthly"]]} onChange={setReportSize} />
          {showMoney && <Toggle value={weekBy} options={[["amount", "By amount"], ["orders", "By orders"]]} onChange={setWeekBy} />}
        </span>}>
        <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr] [&>*]:min-w-0">
          <Columns forecast={null} axes={false} valueLabels={weekBy === "orders"} height={200} labels={weeks.map((w) => w.label)} highlight={weeks.findIndex((w) => w.current)} stacked={false}
            format={weekBy === "amount" ? rm : (x) => `${x} orders`}
            series={weekBy === "amount" ? [{ name: "Amount due", color: PALETTE[0]! }] : [{ name: "Orders due", color: PALETTE[0]! }, { name: "Delivered", color: TONE.good }]}
            values={weekBy === "amount" ? [weeks.map((w) => w.doAmountSen)] : [weeks.map((w) => w.doCount), weeks.map((w) => w.delivered)]}
            line={weekBy === "amount" ? { name: "Average order", color: PALETTE[1]!, values: weeks.map((w) => (w.doCount ? Math.round(w.doAmountSen / w.doCount) : null)), format: rm } : null} />
          <FigureTable rows={weeks} figures={withMoney(reportFigures, showMoney)} rowKey={(w) => w.key} rowAction={null} sort={null} first={12} empty="No week in this period." rowClass={(w) => (w.current ? "bg-primary-soft/40" : "")}
            onRow={(w) => openSos(`Due · ${w.label} (${dd(w.from)} – ${dd(w.to)})`, w.rows, "every order due, delivered or not", true)} />
        </div>
      </Panel>

      <div className="grid gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Panel phone="closed" title="Month by month" note={months.length ? `${months[months.length - 1]!.month.replace("-", "/")}: ${months[months.length - 1]!.doCount} delivery orders` : null} how={[
          "Delivery orders that went out each month. Months before this system was used read low.",
          "Confirmed delivered: closed with the customer's signature and photo, in the month that was done. It stays low until the crew closes each delivery.",
        ]}
          right={showMoney ? <Toggle value={monthBy} options={[["amount", "By amount"], ["orders", "By orders"]]} onChange={setMonthBy} /> : null}>
          <Columns forecast={null} axes={false} valueLabels={monthBy === "orders"} height={190} labels={months.map((x) => x.month.slice(2).replace("-", "/"))} highlight={months.length - 1} stacked={false} format={monthBy === "amount" ? rm : (x) => `${x} delivery orders`}
            series={[{ name: monthBy === "amount" ? "Delivered amount" : "Delivery orders", color: PALETTE[0]! }]} values={[months.map((x) => (monthBy === "amount" ? x.doAmountSen : x.doCount))]}
            line={null} />
          <div className="mt-2"><FigureTable rows={months.slice().reverse()} figures={withMoney(monthFigures, showMoney)} rowKey={(x) => x.month} onRow={null} rowAction={null} sort={null} first={6} empty="Nothing went out yet." /></div>
        </Panel>
        <div>
          <Panel phone="closed" title="Not finished in the system" note={h && h.doNotClosed.count > 0 ? `${n(h.doNotClosed.count)} loaded, never closed` : null} how={["While these are open, some figures on this page read too low or too high."]}>
            <ul className="divide-y divide-border text-[12.5px]">
              <Gap title="Loaded, never closed as delivered" figure={h ? [n(h.doNotClosed.count), withSum(h.doNotClosed.amountSen)].filter(Boolean).join(" · ") : "…"} bad={false} onOpen={null}>
                Loaded more than 7 days ago{h ? `, ${n(h.doNotClosed.over30)} of them over 30 days${showMoney ? ` (${rm(h.doNotClosed.over30Sen)})` : ""}` : ""}. Until the crew takes the signature and photo, the order does not count as delivered and what the customer still owes does not show.
              </Gap>
              <Gap title="Delivered, still owing after 30 days" figure={h ? [n(h.deliveredOwingOver30.count), withSum(h.deliveredOwingOver30.balanceSen)].filter(Boolean).join(" · ") : "…"} bad onOpen={null}>
                {h ? `The oldest is ${h.deliveredOwingOver30.oldestDays} days. ` : ""}The goods are with the customer and the balance is not paid.
              </Gap>
              <Gap title="Delivery orders without a cost, last 90 days" figure={h ? [n(h.doNoCost.count), withSum(h.doNoCost.amountSen)].filter(Boolean).join(" · ") : "…"} bad={false} onOpen={null}>
                They have a selling price but no cost, so profit looks higher than it is.
              </Gap>
              <Gap title="Open orders without a phone number" figure={`${n(noPhone.length)} of ${n(open.length)}`} bad={false} onOpen={noPhone.length ? () => openSos("Open orders without a phone number", noPhone, asOfToday, true) : null}>
                Nobody can call the customer to agree a delivery date.
              </Gap>
            </ul>
            <Link to="/scm/delivery-orders" className="mt-2 inline-flex min-h-[40px] items-center text-[12.5px] font-semibold text-primary hover:underline sm:min-h-0">Open delivery orders</Link>
          </Panel>
        </div>
      </div>

      <DrillDrawer drill={doDrill} onClose={() => setDoDrill(null)} />
      {lorryDrill && <LogisticLorryDrawer showMoney={showMoney} plate={lorryDrill} subtitle={[day ? fmtDate(day) : `${fmtDate(period.from)} – ${fmtDate(period.to)}`, region].filter(Boolean).join(" · ")} rows={lorryWork(lorryDrill)} onClose={() => setLorryDrill(null)} />}
      <DrillDrawer drill={soDrill} onClose={() => setSoDrill(null)} />
    </div>
  );
}

function Gap({ title, figure, bad, onOpen, children }: { title: string; figure: string; bad: boolean; onOpen: (() => void) | null; children: ReactNode }) {
  const body = (
    <>
      <span className="flex flex-wrap items-baseline justify-between gap-x-2"><b className="text-[13px] text-ink">{title}</b><span className={cn("text-[13px] font-semibold tabular-nums", bad ? "text-err" : "text-warning-text")}>{figure}</span></span>
      <span className="mt-0.5 block text-ink-secondary">{children}</span>
      {onOpen && <span className="mt-0.5 block font-semibold text-primary">See these orders</span>}
    </>
  );
  return <li className="py-2.5 first:pt-0">{onOpen ? <button type="button" onClick={onOpen} className="block w-full text-left">{body}</button> : body}</li>;
}

export default LogisticOverview;
