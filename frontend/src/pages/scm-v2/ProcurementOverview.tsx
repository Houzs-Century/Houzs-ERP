// Procurement Overview (owner, 2026-10-16/17) — replaces the PO CHASING LIST
// sheet. Every figure follows the period picked at the top: PO raised, due,
// received and billed in it; what was still to come and how late at its last
// day; the overdue and arriving-soon lists; how long suppliers really take and
// how early we order against the customer's date; and dead stock.
// By category and By supplier are one switch over the same layout.
// Data: GET /api/scm/procurement-overview (backend lib/procurement-period.ts).
import { useMemo, useState, type ReactNode } from "react";
import { narrowedBy } from "../../lib/narrowedBy";
import { useNavigate, useSearchParams } from "react-router-dom";
import { DrillDrawer, col, type Drill } from "../../components/scm-v2/DrillDrawer";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "../../components/Layout";
import { authedFetch } from "../../vendor/scm/lib/authed-fetch";
import { fmtDate, fmtSen } from "../../../../shared/src/vendor/shared/format";
import { cn } from "../../lib/utils";
import { showPanel, Panel, Toggle, SELECT_CLS } from "../../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../../components/scm-v2/FigureTable";
import { useSmallViewport } from "../../hooks/useSmallViewport";
import { DashboardPeriodPicker, useDashboardPeriod, periodEnd } from "../../components/scm-v2/DashboardPeriod";
import { Columns, Donut, Tile, TONE, PALETTE } from "../../components/scm-v2/Charts";
import { useUpdateCategoryLeadTime, type LeadCategory } from "../../vendor/scm/lib/mrp-queries";
import { PoLineList, type LayerKey } from "./PoLineList";
import { SupplierScorecard, supplierKey } from "./SupplierScorecard";
import { api } from "../../api/client";
import { addDays } from "../../hooks/pendingDigest";
import { StockHealthList } from "./StockHealthList";
import { CacheStamp } from "../../components/CacheStamp";
import { useCacheRefresh, withFresh, oldestCachedAt, cacheStampLabel } from "../../lib/cacheStamp";
import { useToday } from "../../hooks/useToday";

type PeriodLine = {
  poId: string; poNumber: string; poDate: string; supplier: string; category: string; itemCode: string | null;
  itemDesc: string | null; soDocNo: string | null; qty: number; sen: number; raised: boolean; due: boolean; dueDate: string | null;
  receivedQty: number; receivedSen: number; lastReceived: string | null; openQty: number; openSen: number; daysLate: number | null;
};
type BucketKey = "late5" | "late0to4" | "due2to7" | "due8plus";
type Group = {
  key: string;
  raised: { pos: number; lines: number; sen: number; receivedSen: number; openSen: number };
  due: { lines: number; sen: number; receivedSen: number; openSen: number };
  receivedSen: number;
  open: { lines: number; sen: number; late: number; lateSen: number; buckets: Record<BucketKey, { lines: number; sen: number }> };
  supplierLead: { receipts: number; midDays: number | null; avgDays: number | null; p80Days: number | null; onTimePct: number | null; latePct: number | null; onTimeAmountPct: number | null; avgDaysLate: number | null };
  ordering: { lines: number; avgOrderAheadDays: number | null; avgDueBeforeNeedDays: number | null; measured: number; midPoDueBeforeNeedDays: number | null; avgPoDueBeforeNeedDays: number | null; midArrivedBeforeNeedDays: number | null; p20ArrivedBeforeNeedDays: number | null; canOrderLaterDays: number | null };
};
type OpenLine = { poId: string; poNumber: string; poDate: string; supplier: string; category: string; itemCode: string | null; itemDesc: string | null; soDocNo: string | null; openQty: number; openSen: number; originalDue: string | null; promised: string | null; needDate: string | null; daysLate: number };
type Ages = { d0to90: number; d91to180: number; d181to365: number; d365plus: number };
type StockGroup = { key: string; skus: number; valueSen: number; deadSkus: number; deadSen: number; bufferSkus: number; bufferSen: number; ages: Ages };
type TurnRow = { key: string; stockSen: number; outSen: number; turnsPerYear: number | null; daysOfStock: number | null };
type Turnover = {
  firstOut: string | null; turnFrom: string; turnTo: string; days: number; sellerDays: number; zeroCostOuts: number;
  total: { stockSen: number; outSen: number; turnsPerYear: number | null; daysOfStock: number | null };
  byCategory: TurnRow[]; byWarehouse: TurnRow[];
  byCategoryInWarehouse?: Record<string, TurnRow[]>; byWarehouseInCategory?: Record<string, TurnRow[]>;
  topSellers: Array<{ itemCode: string; name: string | null; category: string; qty: number; salesSen: number; stockQty: number; coverDays: number | null }>;
  lowSellers: Array<{ itemCode: string; name: string | null; category: string; stockQty: number; stockSen: number; soldQty: number }>;
};
type Payload = {
  turnover: Turnover;
  today: string; from: string; to: string; asOf: string; basis: "original" | "promised";
  cachedAt?: string;
  stockScope: string; warehouseKinds: Record<string, string>; needSource: { stored: number; estimated: number };
  categories: string[]; currentLead: Partial<Record<string, number>>; leadOverrides: Partial<Record<string, Array<{ warehouse: string; days: number }>>>;
  billed: { totalSen: number; count: number; bySupplier: Record<string, number>; byCategory: Record<string, number> };
  total: Group; byCategory: Group[]; bySupplier: Group[]; overdue: OpenLine[]; dueSoon: OpenLine[]; lines: PeriodLine[];
  deadStock: { asOf: string; totalSen: number; skus: number; deadSen: number; deadSkus: number; bufferSen: number; bufferSkus: number; byCategory: StockGroup[]; byWarehouse: StockGroup[]; byCategoryInWarehouse?: Record<string, StockGroup[]>; byWarehouseInCategory?: Record<string, StockGroup[]>; top: Array<{ warehouse: string; kind: string; category: string; itemCode: string; variantKey: string; name: string | null; qty: number; onHand: number; valueSen: number; idleDays: number | null; poolOnHand: number; scheduled: number; unscheduled: number; byKind: ByKind }>;
    bufferTop: Array<{ itemCode: string; variantKey: string; name: string | null; category: string; warehouse: string; kind: string; poolOnHand: number; scheduled: number; unscheduled: number; byKind: ByKind; bufferQty: number; valueSen: number; lastIn: string | null; heldDays: number | null }> };
};

const AGES: Array<{ k: keyof Ages; label: string; color: string }> = [
  { k: "d0to90", label: "Moved in the last 90 days", color: "#c9a77c" },
  { k: "d91to180", label: "91–180 days", color: TONE.warn },
  { k: "d181to365", label: "181–365 days", color: "#c2603d" },
  { k: "d365plus", label: "Over a year", color: TONE.bad },
];
const CAT_LABEL: Record<string, string> = { MATTRESS: "Mattress", BEDFRAME: "Bedframe", SOFA: "Sofa", ACCESSORY: "Accessories", DINING: "Dining", OTHERS: "Others" };
const rm = fmtSen;
const catLabel = (k: string) => CAT_LABEL[k] ?? k;
const pctTxt = (x: number | null) => (x == null ? "—" : `${x}%`);
const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "—");
const MIN_RECEIPTS = 10;
const STOCK_SCOPE_OPTIONS: Array<[string, string]> = [
  ["all", "All locations"], ["no_display", "Exclude display"], ["no_display_service", "Exclude display and service"],
  ["warehouse", "Warehouse only"], ["display", "Display only"], ["service", "Service only"], ["others", "Others only"],
];
const MRP_CATEGORY: Partial<Record<string, LeadCategory>> = { MATTRESS: "mattress", BEDFRAME: "bedframe", SOFA: "sofa", ACCESSORY: "accessory" };

/** `embedded`: inside the phone shell, which draws its own header. */
export function ProcurementOverview({ embedded }: { embedded: boolean }) {
  const today = useToday();
  const small = useSmallViewport();
  const [period, setPeriod] = useDashboardPeriod(today, "from", "to", []);
  /* Decision A (owner 2026-10-17): late and on time are counted against the
     date first put on the PO, never the latest revised one. */
  const basis = "original";
  /* Due looks ahead: this month = due up to the month's last day (owner 2026-10-19). */
  const dueTo = periodEnd(period);
  const [by, setBy] = useState<"category" | "supplier">("category");
  const [focus, setFocus] = useState<string | null>(null);
  const [layer, setLayer] = useState<LayerKey | null>(null);
  const navigate = useNavigate();
  /* The second layer (owner 2026-10-18): a figure opens the PO lines behind it. */
  const [drill, setDrill] = useState<Drill<PeriodLine> | null>(null);
  const [itemsOf, setItemsOf] = useState<"dead" | "buffer">("dead");
  /* Two tabs (owner 2026-10-17, "too long"): the PO money and lists, and the
     slower-moving lead time, dead stock and turnover. */
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "stock" ? "stock" : "overview";
  const setTab = (v: "overview" | "stock") => setParams((p) => { const n = new URLSearchParams(p); if (v === "overview") n.delete("tab"); else n.set("tab", v); return n; }, { replace: true });
  /* Which locations the stock figures cover (owner 2026-10-19), kept in the URL. */
  const scope = STOCK_SCOPE_OPTIONS.some(([k]) => k === params.get("loc")) ? (params.get("loc") as string) : "all";
  /* A clicked category or location narrows the dead / buffer list (owner 2026-11-01), kept in the URL. */
  const stockCat = params.get("scat");
  const stockWh = params.get("swh");
  const pickStock = (k: "scat" | "swh", v: string | null) => setParams((p) => { const n = new URLSearchParams(p); if (v == null || n.get(k) === v) n.delete(k); else n.set(k, v); return n; }, { replace: true });
  const setScope = (v: string) => setParams((p) => { const n = new URLSearchParams(p); if (v === "all") n.delete("loc"); else n.set("loc", v); return n; }, { replace: true });
  const mainUrl = `/procurement-overview?from=${period.from}&to=${period.to}&dueTo=${dueTo}&basis=${basis}&scope=${scope}`;
  const mainKey = ["procurement-overview", period.from, period.to, dueTo, basis, scope];
  const q = useQuery({
    queryKey: mainKey,
    queryFn: () => authedFetch<Payload>(mainUrl),
    staleTime: 60_000,
  });
  const d = q.data;
  /* The supplier score always reads the last 90 days to today, whatever period is picked (owner 2026-11-01):
     early in a month "this month" has too few receipts to judge anyone. Same report, same cache. */
  const scoreFrom = addDays(today, -89);
  const scoreUrl = `/procurement-overview?from=${scoreFrom}&to=${today}&dueTo=${today}&basis=${basis}&scope=${scope}`;
  const scoreKey = ["procurement-overview", scoreFrom, today, today, basis, scope];
  const scoreQ = useQuery({
    queryKey: scoreKey,
    queryFn: () => authedFetch<Payload>(scoreUrl),
    staleTime: 60_000,
  });
  const { refresh, refreshing } = useCacheRefresh();
  const onRefresh = () => void refresh([
    { queryKey: mainKey, load: () => authedFetch<Payload>(withFresh(mainUrl)) },
    ...(scoreUrl === mainUrl ? [] : [{ queryKey: scoreKey, load: () => authedFetch<Payload>(withFresh(scoreUrl)) }]),
  ]);
  const cachedAt = oldestCachedAt([q.data?.cachedAt, scoreQ.data?.cachedAt]);
  const quality = useQuery({
    queryKey: ["quality-overview", scoreFrom, today],
    queryFn: () => api.get<{ suppliers: Array<{ name: string; receivedQty: number; ratePct: number | null }> }>(`/api/assr/quality-overview?from=${scoreFrom}&to=${today}`),
    staleTime: 60_000,
  });
  const qualityRate = useMemo(() => (quality.data ? new Map(quality.data.suppliers
    .filter((x) => x.receivedQty >= 30 && x.ratePct != null && x.ratePct <= 100)
    .flatMap((x) => x.name.split(" + ").map((n) => [supplierKey(n), x.ratePct as number] as const))) : null), [quality.data]);
  /* Decision C (owner 2026-10-17): the system only suggests a lead time; it
     changes when someone presses Apply. */
  const applyLead = useUpdateCategoryLeadTime();
  const label = (k: string) => (by === "category" ? CAT_LABEL[k] ?? k : k);
  const groups = (by === "category" ? d?.byCategory : d?.bySupplier) ?? [];
  const billedOf = (k: string) => (by === "category" ? d?.billed.byCategory[k] : d?.billed.bySupplier[k]) ?? 0;
  const t = d?.total;
  /* A row with nothing in any figure is not shown (owner 2026-10-31: "0的 not active不需要show"). */
  const shown = groups.filter((g) => g.raised.sen || g.due.openSen || g.receivedSen || billedOf(g.key) || g.open.sen);
  const outstanding = useMemo(() => (d?.lines ?? []).filter((l) => l.openQty > 0
    && (!focus || (by === "category" ? l.category === focus : l.supplier === focus))), [d, focus, by]);
  const when = period.key === "month" ? "this month" : period.key === "quarter" ? "this quarter" : period.key === "year" ? "this year" : `in ${period.label}`;
  const stamp = cacheStampLabel(cachedAt);
  const asOfNote = d ? `${d.asOf === today ? "as of today" : `as of ${fmtDate(d.asOf)}, the period's last day`}${stamp ? ` (${stamp.toLowerCase()})` : ""}` : "";

  const openLines = (title: string, measure: "raised" | "due" | "received" | "open", group: string | null) => {
    const inGroup = (l: PeriodLine) => !group || (by === "category" ? l.category === group : l.supplier === group);
    const keep = (l: PeriodLine) => inGroup(l) && (measure === "raised" ? l.raised : measure === "due" ? l.due && l.openQty > 0 : measure === "received" ? l.receivedQty > 0 : l.openQty > 0);
    const amount = (l: PeriodLine) => (measure === "received" ? l.receivedSen : measure === "open" ? l.openSen : l.sen);
    setDrill({
      title: group ? `${title} · ${label(group)}` : title, subtitle: `${fmtDate(period.from)} – ${fmtDate(period.to)}`,
      rows: (d?.lines ?? []).filter(keep).sort((a, b) => amount(b) - amount(a)), rowKey: (l) => `${l.poId}|${l.itemCode}|${l.qty}|${l.dueDate}`,
      onRow: (l) => navigate(`/scm/purchase-orders/${l.poId}`), groupBy: null,
      columns: [
        col<PeriodLine>("PO", true, (l) => <span className="text-primary">{l.poNumber}</span>, (l) => l.poNumber, null, null, "line"),
        col<PeriodLine>("PO date", false, (l) => fmtDate(l.poDate), null, null, null, "off"),
        ...(measure === "received" ? [col<PeriodLine>("Received on", false, (l) => fmtDate(l.lastReceived), null, null, null, "line")] : []),
        col<PeriodLine>("Supplier", true, (l) => l.supplier, (l) => l.supplier, null, null, "name"),
        col<PeriodLine>("Item", true, (l) => l.itemCode ?? "—", (l) => l.itemCode ?? "", null, null, "line"),
        col<PeriodLine>("Due", false, (l) => fmtDate(l.dueDate), null, null, null, "line"),
        col<PeriodLine>(measure === "received" ? "Received" : measure === "open" ? "Still to come" : "Qty", false, (l) => (measure === "received" ? l.receivedQty : measure === "open" ? l.openQty : l.qty), null, null, null, "line"),
        ...(measure === "open" ? [col<PeriodLine>("Days late", false, (l) => (l.daysLate != null && l.daysLate > 0 ? <span className="text-err">{l.daysLate}</span> : "—"), null, null, null, "line")] : []),
        col<PeriodLine>("Amount", false, (l) => rm(amount(l)), null, amount, rm, "main"),
      ],
    });
  };

  const goToLines = () => showPanel("po-lines");
  const pickGroup = (k: string) => { if (small) { setFocus(k); goToLines(); } else setFocus(focus === k ? null : k); };
  const lateLines = (k: string | null) => { if (k) setFocus(k); setLayer("late"); goToLines(); };
  const asOfOther = d && d.asOf !== today ? ` on ${fmtDate(d.asOf)}` : "";
  const amountLink = (amount: number, act: () => void) => (
    <button type="button" className="cursor-pointer underline-offset-2 hover:underline" onClick={(e) => { e.stopPropagation(); act(); }}>{rm(amount)}</button>
  );
  const groupLabel = by === "category" ? "Category" : "Supplier";
  const byGroup: Array<Figure<Group>> = t ? [
    { k: "name", label: groupLabel, left: true, phone: "name", tone: () => "max-w-[240px] truncate", cell: (g) => label(g.key), total: "Total" },
    { k: "late", label: "Overdue", phone: "line", tone: (g) => (g.open.lateSen ? "text-err" : ""), cell: (g) => amountLink(g.open.lateSen, () => lateLines(g.key)),
      say: (g) => (g.open.lateSen ? `${rm(g.open.lateSen)} overdue` : null), total: <span className={t.open.lateSen ? "text-err" : ""}>{rm(t.open.lateSen)}</span> },
    { k: "notDue", label: "Not yet due", phone: "more", cell: (g) => rm(g.open.sen - g.open.lateSen), total: rm(t.open.sen - t.open.lateSen) },
    { k: "open", label: "Total outstanding", phone: "main", tone: () => "font-semibold", cell: (g) => amountLink(g.open.sen, () => openLines("Total outstanding", "open", g.key)), plain: (g) => rm(g.open.sen), total: rm(t.open.sen) },
    { k: "raised", label: `PO raised ${when}`, phone: "more", cell: (g) => amountLink(g.raised.sen, () => openLines(`PO raised ${when}`, "raised", g.key)), total: rm(t.raised.sen) },
    { k: "pos", label: "POs", phone: "line", cell: (g) => g.raised.pos, say: (g) => (g.raised.pos ? `${g.raised.pos} PO${g.raised.pos === 1 ? "" : "s"} raised` : null), total: t.raised.pos },
    { k: "received", label: `Received ${when}`, phone: "more", cell: (g) => amountLink(g.receivedSen, () => openLines(`Received ${when}`, "received", g.key)), total: rm(t.receivedSen) },
    { k: "billed", label: `Supplier billed ${when}`, phone: "more", cell: (g) => rm(billedOf(g.key)), total: rm(d.billed.totalSen) },
  ] : [];
  const received = groups.filter((g) => g.supplierLead.receipts > 0);
  const daysTxt = (x: number | null) => (x == null ? "—" : `${x} days`);
  const suggestedOf = (g: Group) => (g.supplierLead.receipts < MIN_RECEIPTS ? null : g.supplierLead.p80Days);
  const applyButton = (g: Group) => {
    const mrp = MRP_CATEGORY[g.key];
    const sug = suggestedOf(g);
    if (!mrp || sug == null || sug === (d?.currentLead[g.key] ?? null)) return null;
    return (
      <button type="button" disabled={applyLead.isPending}
        onClick={() => applyLead.mutate({ warehouseId: null, category: mrp, leadDays: sug }, { onSuccess: () => { void q.refetch(); } })}
        className="min-h-[40px] rounded-md border border-primary/40 px-2.5 py-0.5 text-[12px] text-primary hover:bg-primary-soft disabled:opacity-50 sm:min-h-0 sm:px-2 sm:text-[11.5px]">
        Apply {sug} days
      </button>
    );
  };
  const fewNeed = (g: Group) => g.ordering.measured < MIN_RECEIPTS;
  const onlyLines = (g: Group) => <span className="block text-[10.5px] text-ink-muted">only {g.ordering.measured} lines</span>;
  const leadFigures: Array<Figure<Group>> = d ? [
    { k: "name", label: groupLabel, left: true, phone: "name", tone: () => "max-w-[220px] truncate", cell: (g) => label(g.key) },
    { k: "takes", label: "Supplier takes · average", phone: "main", plain: (g) => daysTxt(g.supplierLead.avgDays),
      cell: (g) => <>{daysTxt(g.supplierLead.avgDays)}<span className="block text-[10.5px] text-ink-muted">median {g.supplierLead.midDays ?? "—"}</span></> },
    { k: "onTime", label: "On time", phone: "line", cell: (g) => pctTxt(g.supplierLead.onTimePct), say: (g) => (g.supplierLead.onTimePct == null ? null : `${g.supplierLead.onTimePct}% on time`),
      tone: (g) => (g.supplierLead.receipts < MIN_RECEIPTS || g.supplierLead.onTimePct == null ? "" : g.supplierLead.onTimePct >= 80 ? "text-synced" : g.supplierLead.onTimePct >= 60 ? "text-warning-text" : "text-err") },
    { k: "lateBy", label: "Late by · average", phone: "line", cell: (g) => daysTxt(g.supplierLead.avgDaysLate), say: (g) => (g.supplierLead.avgDaysLate == null ? null : `${g.supplierLead.avgDaysLate} days late when late`) },
    { k: "receipts", label: "Lines received", phone: "line", cell: (g) => g.supplierLead.receipts, say: (g) => `${g.supplierLead.receipts} lines received` },
    { k: "measured", label: "Lines with a customer date", phone: "more", tone: () => "text-ink-secondary", cell: (g) => g.ordering.measured },
    /* Shown even on a few lines (owner 2026-10-18), greyed with the count so it is read with care. */
    { k: "before", label: "Date on PO before customer date · average", phone: "more", tone: (g) => (fewNeed(g) ? "text-ink-muted" : ""),
      cell: (g) => (g.ordering.avgPoDueBeforeNeedDays == null ? "—" : <>{daysTxt(g.ordering.avgPoDueBeforeNeedDays)}{fewNeed(g) ? onlyLines(g) : <span className="block text-[10.5px] text-ink-muted">median {g.ordering.midPoDueBeforeNeedDays ?? "—"}</span>}</>) },
    { k: "arrives", label: "Arrives before customer date · median", phone: "more", tone: (g) => (fewNeed(g) ? "text-ink-muted" : ""),
      cell: (g) => (g.ordering.midArrivedBeforeNeedDays == null ? "—" : <>{`${g.ordering.midArrivedBeforeNeedDays} days early`}{fewNeed(g) && onlyLines(g)}</>) },
    { k: "later", label: "Could order later by", phone: "more", tone: () => "font-semibold",
      cell: (g) => (g.ordering.canOrderLaterDays == null ? <span className="font-normal text-ink-muted">too few lines</span> : g.ordering.canOrderLaterDays > 0 ? daysTxt(g.ordering.canOrderLaterDays) : "no") },
    ...(by === "category" ? ([
      { k: "mrp", label: "MRP setting", phone: "more", cell: (g) => <>{daysTxt(d.currentLead[g.key] ?? null)}
        {(d.leadOverrides[g.key] ?? []).length > 0 && <span className="block text-[10.5px] text-ink-muted">{(d.leadOverrides[g.key] ?? []).map((o) => `${o.warehouse.replace(" WAREHOUSE", "")} ${o.days}`).join(" · ")}</span>}</> },
      { k: "suggested", label: "Suggested", phone: "more", tone: () => "font-semibold", cell: (g) => daysTxt(suggestedOf(g)) },
      { k: "apply", label: " ", left: true, phone: "more", cell: applyButton },
    ] satisfies Array<Figure<Group>>) : []),
  ] : [];

  return (
    <div className="space-y-4">
      {!embedded && <PageHeader eyebrow="Supply chain · Procurement" title="Procurement Overview" />}

      <div className="flex flex-wrap items-center gap-2">
        <Toggle value={tab} options={[["overview", "Overdue & lead time"], ["stock", "Inventory turnover"]]} onChange={setTab} />
        <DashboardPeriodPicker period={period} today={today} onChange={(f, to) => { setFocus(null); setPeriod(f, to); }} />
        {tab === "stock" && (
          <select className={SELECT_CLS} value={scope} onChange={(e) => setScope(e.target.value)} aria-label="Locations">
            {STOCK_SCOPE_OPTIONS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        )}
        {q.isFetching && !d ? <span className="text-[11.5px] text-ink-muted">Loading…</span> : d && <CacheStamp cachedAt={cachedAt} onRefresh={onRefresh} refreshing={refreshing || q.isFetching} />}
      </div>
      {q.error && <div className="rounded-md border border-err/40 bg-err/5 px-3 py-2 text-[12.5px] text-err">Could not load: {(q.error as Error).message}</div>}

      {tab === "overview" && <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile label="Overdue" value={t ? rm(t.open.lateSen) : "…"} tone={t?.open.lateSen ? "bad" : "good"} trend={null} onClick={() => lateLines(null)}
          note={t ? `${t.open.late} lines late${asOfOther}` : ""} />
        <Tile label="Total outstanding" value={t ? rm(t.open.sen) : "…"} tone={t?.open.late ? "warn" : "main"} trend={null} onClick={() => openLines("Total outstanding", "open", focus)}
          note={t ? `${t.open.lines} lines still to come${asOfOther}` : ""} />
        <Tile label={`PO raised ${when}`} value={t ? rm(t.raised.sen) : "…"} tone="brass" trend={null} onClick={() => openLines(`PO raised ${when}`, "raised", focus)}
          note={t ? `${t.raised.pos} purchase orders` : ""} />
        <Tile label={`Received ${when}`} value={t ? rm(t.receivedSen) : "…"} tone="main" trend={null} onClick={() => openLines(`Received ${when}`, "received", focus)}
          note={t ? `${t.supplierLead.receipts} lines received` : ""} />
        <Tile label={`Supplier billed ${when}`} value={d ? rm(d.billed.totalSen) : "…"} tone="main" trend={null} onClick={null}
          note={d ? `${d.billed.count} supplier invoices` : ""} />
      </div>}

      {tab === "overview" && <div className="flex flex-wrap items-center gap-2 pt-1">
        <Toggle value={by} options={[["category", "By category"], ["supplier", "By supplier"]]} onChange={(v) => { setBy(v); setFocus(null); }} />
        {/* A supplier or category straight from a list (owner 2026-11-01), the same pick as clicking its row. */}
        {(!small || by === "category") && <select className={SELECT_CLS} aria-label="Category" value={by === "category" ? focus ?? "" : ""} onChange={(e) => { setBy("category"); setFocus(e.target.value || null); }}>
          <option value="">All categories</option>{(d?.byCategory ?? []).map((g) => <option key={g.key} value={g.key}>{catLabel(g.key)}</option>)}
        </select>}
        {(!small || by === "supplier") && <select className={cn(SELECT_CLS, "max-w-full")} aria-label="Supplier" value={by === "supplier" ? focus ?? "" : ""} onChange={(e) => { setBy("supplier"); setFocus(e.target.value || null); }}>
          <option value="">All suppliers</option>{(d?.bySupplier ?? []).map((g) => g.key).sort().map((k) => <option key={k} value={k}>{k}</option>)}
        </select>}
      </div>}

      {d && t && tab === "overview" && (
        <>
          <Panel phone="open" title={`PO ${when}`} how={[
            "Amounts are quantity × the price on the purchase order.",
            `Total outstanding is everything ordered and not yet received, ${asOfNote}.`,
            "Press an amount to see its lines. Press a row to keep only its lines in the list below.",
          ]}>
            <FigureTable rows={shown} figures={byGroup} rowKey={(g) => g.key} onRow={(g) => pickGroup(g.key)} rowAction="Show these PO lines" sort={null} first={12}
              rowClass={(g) => (focus === g.key ? "bg-primary-soft/50" : "")} empty={`No purchase orders ${when}, and nothing outstanding.`} />
          </Panel>

          <Panel id="po-lines" phone="open" title={`Outstanding PO lines${focus ? ` · ${label(focus)}` : ""}`} how={[
            `Every line ordered and not yet received, ${asOfNote}.`,
            "Days late are counted from the date first put on the purchase order, also when the supplier gave a later one.",
          ]}>
            <PoLineList lines={outstanding} focusLabel={focus ? label(focus) : null} layer={layer} onLayer={setLayer} catLabel={catLabel} onClearFocus={() => setFocus(null)} />
          </Panel>

          <Panel phone="closed" title="Which supplier delays most" note="Last 90 days, worst first" how={SCORE_EXPLAINED}>
            {!scoreQ.data && <p className="py-2 text-[12.5px] text-ink-muted">{scoreQ.error ? "Could not load the last 90 days." : "Loading the last 90 days…"}</p>}
            {scoreQ.data && <SupplierScorecard groups={scoreQ.data.bySupplier} lines={scoreQ.data.lines} quality={qualityRate}
              onPick={(sup) => { setBy("supplier"); lateLines(sup); }} />}
          </Panel>

          <Panel phone="closed" title="Lead time" note={`Goods received ${when}`} how={[
            "How long a supplier really takes, how often they come by the date on the purchase order, and how many days before the customer's date we ask them to deliver. A large gap means we ask for goods too early.",
            `Supplier takes: the day the goods came in minus the PO date, averaged over every line received ${when}. The median is the middle line, for when a few very slow lines pull the average up.`,
            "On time: lines received on or before the date first put on the PO. Late by: how many days late, when a line was late.",
            "Date on PO before customer date: how early we ask the supplier to deliver. Only lines tied to a sales order. Arrives before customer date: how early the goods really came.",
            `Purchase orders for stock take the customer date of the order their goods went to: the open orders of that item due within 60 days, earliest first. Recorded when goods are received from now on${d.needSource.stored ? ` (${d.needSource.stored} lines)` : ""}; earlier ones are estimated the same way (${d.needSource.estimated} lines).`,
            `Could order later by: ordering that many days later would still have 8 in 10 lines in before the customer's date. Needs ${MIN_RECEIPTS} lines; grey rows have too few.`,
            ...(by === "category" ? ["MRP setting: how many days before the customer's date MRP tells you to order. Suggested: the days 8 in 10 lines came within. Apply changes the company-wide number only; the numbers of single warehouses (East Malaysia includes shipping) stay."] : []),
          ]}>
            {received.length > 0 && <Columns forecast={null} axes={false} valueLabels={false} height={190} stacked={false} format={(x) => `${x} days`} highlight={null} line={null}
              labels={received.slice(0, 8).map((g) => label(g.key).slice(0, 14))}
              series={[{ name: "Supplier takes · average", color: PALETTE[0]! }, { name: "Date on PO before the customer date · average", color: PALETTE[1]! }, { name: "Goods arrive before the customer date", color: TONE.good }]}
              values={[
                received.slice(0, 8).map((g) => g.supplierLead.avgDays ?? 0),
                received.slice(0, 8).map((g) => (g.ordering.avgPoDueBeforeNeedDays ?? 0)),
                received.slice(0, 8).map((g) => (g.ordering.midArrivedBeforeNeedDays ?? 0)),
              ]} />}
            <div className="mt-3">
              <FigureTable rows={received} figures={leadFigures} rowKey={(g) => g.key} onRow={null} rowAction={null} sort={null}
                rowClass={(g) => (g.supplierLead.receipts < MIN_RECEIPTS ? "text-ink-muted" : "")} empty={`Nothing was received ${when}.`} />
            </div>
          </Panel>
        </>
      )}

      {d && t && tab === "stock" && (
        <>
          <TurnoverPanel t={d.turnover} kinds={d.warehouseKinds} cat={stockCat} wh={stockWh} onPick={pickStock} />

          <section id="dead">
            <Panel phone="open" title="Excess stock · dead and buffer" note="As of today" how={[
              "Dead: stock no open order needs. If orders want 10 and the warehouse holds 15, the 5 extra are dead, and so is all service and display stock, because orders ship from the warehouse first.",
              "Buffer: stock held for orders with no delivery date yet. With 30 on hand, 5 on dated orders and 25 waiting for a date, 25 are buffer. It will sell, but was bought before it was needed.",
              "The stock of all locations is matched against the open sales orders together, per item and variant: the warehouse first, then service, then display. Sofas and bedframes count only orders for the same fabric and size.",
              "A piece is needed, buffer or dead, never two, so the figures add up.",
              "Press a category or a location to keep only its items in the list below.",
            ]}>
              <div className="mb-3 grid gap-2 sm:grid-cols-3">
                <ExcessFigure label="Dead · no open order needs it" sen={d.deadStock.deadSen} items={d.deadStock.deadSkus} of={d.deadStock.totalSen} />
                <ExcessFigure label="Buffer · bought before it was needed" sen={d.deadStock.bufferSen} items={d.deadStock.bufferSkus} of={d.deadStock.totalSen} />
                <ExcessFigure label="Dead + buffer" sen={d.deadStock.deadSen + d.deadStock.bufferSen} items={d.deadStock.deadSkus + d.deadStock.bufferSkus} of={d.deadStock.totalSen} />
              </div>
              <ExcessTable title={stockWh ? `Category in ${stockWh}` : "Category"} rows={narrowedBy(d.deadStock.byCategory, d.deadStock.byCategoryInWarehouse, stockWh)} name={(k) => CAT_LABEL[k] ?? k} picked={stockCat} onPick={(k) => pickStock("scat", k)} />
              <div className="mt-3" />
              <ExcessTable title={stockCat ? `Warehouse holding ${catLabelOf(stockCat)}` : "Warehouse"} rows={narrowedBy(d.deadStock.byWarehouse, d.deadStock.byWarehouseInCategory, stockCat)} name={(k) => <>{k} <span className="text-[10.5px] font-normal text-ink-muted">{d.warehouseKinds[k] ?? ""}</span></>} picked={stockWh} onPick={(k) => pickStock("swh", k)} />
              <div className="mb-2 mt-4 flex flex-wrap items-center gap-2">
                <Toggle value={itemsOf} options={[["dead", "Dead items"], ["buffer", "Buffer items"]]} onChange={setItemsOf} />
                {stockCat && <PickChip label={catLabel(stockCat)} onClear={() => pickStock("scat", null)} />}
                {stockWh && <PickChip label={stockWh} onClear={() => pickStock("swh", null)} />}
              </div>
              <StockHealthList kind={itemsOf} query={`from=${period.from}&to=${period.to}&dueTo=${dueTo}&basis=${basis}&scope=${scope}`} catLabel={catLabel} category={stockCat} warehouse={stockWh} />
            </Panel>
          </section>

          <SellersPanel t={d.turnover} when={when} />
        </>
      )}
      <DrillDrawer drill={drill} onClose={() => setDrill(null)} />
    </div>
  );
}

const SCORE_EXPLAINED = [
  "Score 0 to 100, higher is better: on time 40%, how late when late 20% (10 days late scores 0), share overdue 30%, quality cases 10% (20 cases per 100 received scores 0). A part with no data is left out. Under 60 is red, under 80 amber; fewer than 10 lines received is grey.",
  "Always the last 90 days, whatever period is picked: early in a month too little has come in to judge anyone.",
  "Overdue RM × days: each late line's amount × its days late, added up, so big and long-late weighs most.",
  "Quality cases: service cases per 100 items received, from Quality Overview.",
  "Press a supplier to see its overdue lines.",
];

type ByKind = { warehouse: number; others: number; service: number; display: number };
function ExcessFigure({ label, sen, items, of }: { label: string; sen: number; items: number; of: number }) {
  return (
    <div className="rounded-md border border-border bg-surface-2/40 px-3 py-2">
      <div className="text-[11.5px] text-ink-secondary">{label}</div>
      <div className="text-[18px] font-semibold tabular-nums text-ink">{fmtSen(sen)}</div>
      <div className="text-[11px] text-ink-muted">{items} items · {share(sen, of)} of all stock ({fmtSen(of)})</div>
    </div>
  );
}

function PickChip({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <button type="button" onClick={onClear} className="rounded-full border border-primary/40 bg-primary-soft/60 px-2 py-0.5 text-[11.5px] font-semibold text-ink hover:border-primary" aria-label={`Show all, not only ${label}`}>
      {label} ×
    </button>
  );
}

const pickedClass = (key: string, picked: string | null) => cn(picked === key && "bg-primary-soft/50", picked != null && picked !== key && "opacity-60");

/** Dead and buffer side by side, each with the same two shares (owner 2026-10-19: one panel, same words). */
function ExcessTable({ title, rows, name, picked, onPick }: { title: string; rows: StockGroup[]; name: (k: string) => ReactNode; picked: string | null; onPick: (k: string) => void }) {
  const tot = rows.reduce((a, r) => ({ v: a.v + r.valueSen, d: a.d + r.deadSen, b: a.b + r.bufferSen }), { v: 0, d: 0, b: 0 });
  const warn = (x: number) => (x ? "text-warning-text" : "text-ink-muted");
  const both = (r: StockGroup) => r.deadSen + r.bufferSen;
  const figures: Array<Figure<StockGroup>> = [
    { k: "name", label: title, left: true, phone: "name", cell: (r) => name(r.key), total: "Total" },
    { k: "value", label: "Stock value", phone: "more", cell: (r) => fmtSen(r.valueSen), total: fmtSen(tot.v) },
    { k: "dead", label: "Dead", phone: "line", tone: (r) => warn(r.deadSen), cell: (r) => fmtSen(r.deadSen), say: (r) => (r.deadSen ? `Dead ${fmtSen(r.deadSen)}` : null), total: fmtSen(tot.d) },
    { k: "deadAll", label: "Dead · % of all dead", phone: "more", cell: (r) => share(r.deadSen, tot.d), total: "100%" },
    { k: "deadOwn", label: "Dead · % of its stock", phone: "more", tone: () => "text-ink-secondary", cell: (r) => share(r.deadSen, r.valueSen), total: share(tot.d, tot.v) },
    { k: "buffer", label: "Buffer", phone: "line", tone: (r) => warn(r.bufferSen), cell: (r) => fmtSen(r.bufferSen), say: (r) => (r.bufferSen ? `Buffer ${fmtSen(r.bufferSen)}` : null), total: fmtSen(tot.b) },
    { k: "bufferAll", label: "Buffer · % of all buffer", phone: "more", cell: (r) => share(r.bufferSen, tot.b), total: "100%" },
    { k: "bufferOwn", label: "Buffer · % of its stock", phone: "more", tone: () => "text-ink-secondary", cell: (r) => share(r.bufferSen, r.valueSen), total: share(tot.b, tot.v) },
    { k: "both", label: "Dead + buffer", phone: "main", tone: () => "font-semibold", cell: (r) => fmtSen(both(r)), total: fmtSen(tot.d + tot.b) },
    { k: "bothOwn", label: "Dead + buffer · % of its stock", phone: "line", cell: (r) => share(both(r), r.valueSen), say: (r) => `${share(both(r), r.valueSen)} of its stock`, total: share(tot.d + tot.b, tot.v) },
  ];
  return <FigureTable rows={rows} figures={figures} rowKey={(r) => r.key} onRow={(r) => onPick(r.key)} rowAction="Show only these items" rowClass={(r) => pickedClass(r.key, picked)} sort={null} empty="No stock here." />;
}

function TurnoverPanel({ t, kinds, cat, wh, onPick }: { t: Turnover; kinds: Record<string, string>; cat: string | null; wh: string | null; onPick: (k: "scat" | "swh", v: string) => void }) {
  const early = !!t.firstOut && t.firstOut === t.turnFrom;
  const turns = (x: number | null) => (x == null ? "—" : `${x}×`);
  const daysTxt = (x: number | null) => (x == null ? "—" : `${x} days`);
  return (
    <Panel phone="open" title="Stock turnover" note={`Last 12 months, ${fmtDate(t.turnFrom)} – ${fmtDate(t.turnTo)}`} how={[
      `Turns a year: the cost of goods that left the warehouses (${fmtSen(t.total.outSen)} in ${t.days} days, scaled to a year) ÷ the stock now. Days of stock: how long today's stock lasts at that rate.`,
      "Always the last 12 months, whatever period is picked.",
      "Press a category to see it by warehouse, or a warehouse to see it by category. Both also narrow the dead and buffer lists below.",
      "Movements without a cost make turnover read low.",
    ]}>
      {early && <p className="mb-2 rounded-md bg-warning-bg px-2.5 py-1.5 text-[12px] text-warning-text">Stock movements in the ERP begin {fmtDate(t.firstOut)}, so these figures cover {t.days} days so far.</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Turns a year" value={turns(t.total.turnsPerYear)} note="higher is better" tone="main" trend={null} onClick={null} />
        <Tile label="Days of stock" value={daysTxt(t.total.daysOfStock)} note={`${fmtSen(t.total.stockSen)} on hand now`} tone={(t.total.daysOfStock ?? 0) > 120 ? "warn" : "main"} trend={null} onClick={null} />
        <Tile label="Top seller" value={t.topSellers[0]?.itemCode ?? "—"} note={t.topSellers[0] ? `${t.topSellers[0].qty} ordered · stock covers ${daysTxt(t.topSellers[0].coverDays)}` : ""} tone="good" trend={null} onClick={null} />
        <Tile label="Movements without cost" value={String(t.zeroCostOuts)} note="these make turnover read low" tone={t.zeroCostOuts ? "warn" : "good"} trend={null} onClick={null} />
      </div>
      <div className="mt-3 grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
        <TurnTable title={wh ? `Category in ${wh}` : "Category"} rows={narrowedBy(t.byCategory, t.byCategoryInWarehouse, wh)} name={(k) => CAT_LABEL[k] ?? k} picked={cat} onPick={(k) => onPick("scat", k)} />
        <TurnTable title={cat ? `Warehouse holding ${catLabelOf(cat)}` : "Warehouse"} rows={narrowedBy(t.byWarehouse, t.byWarehouseInCategory, cat)} name={(k) => <>{k} <span className="text-[10.5px] font-normal text-ink-muted">{kinds[k] ?? ""}</span></>} picked={wh} onPick={(k) => onPick("swh", k)} />
      </div>
    </Panel>
  );
}

/* Top and low sellers, at the bottom of the turnover tab (owner 2026-11-01). */
type TopSeller = Turnover["topSellers"][number];
type LowSeller = Turnover["lowSellers"][number];
function SellersPanel({ t, when }: { t: Turnover; when: string }) {
  const daysTxt = (x: number | null) => (x == null ? "—" : `${x} days`);
  const named = (r: { itemCode: string; name: string | null }) => <span title={r.name ?? ""}>{r.itemCode}</span>;
  const top: Array<Figure<TopSeller>> = [
    { k: "item", label: "Item / sofa model", left: true, phone: "name", cell: named },
    { k: "qty", label: "Ordered", phone: "main", cell: (r) => r.qty },
    { k: "sales", label: "Sales", phone: "line", cell: (r) => fmtSen(r.salesSen) },
    { k: "stock", label: "In stock", phone: "line", cell: (r) => r.stockQty },
    { k: "cover", label: "Stock lasts", phone: "line", tone: (r) => (r.coverDays != null && r.coverDays < 14 ? "font-semibold text-err" : ""), cell: (r) => daysTxt(r.coverDays), say: (r) => (r.coverDays == null ? null : `Lasts ${r.coverDays} days`) },
  ];
  const low: Array<Figure<LowSeller>> = [
    { k: "item", label: "Item / sofa model", left: true, phone: "name", cell: named },
    { k: "qty", label: "Ordered", phone: "line", tone: (r) => (r.soldQty === 0 ? "text-err" : ""), cell: (r) => r.soldQty, say: (r) => (r.soldQty === 0 ? "None ordered" : `${r.soldQty} ordered`) },
    { k: "stock", label: "In stock", phone: "line", cell: (r) => r.stockQty },
    { k: "value", label: "Stock value", phone: "main", cell: (r) => fmtSen(r.stockSen) },
  ];
  return (
    <Panel phone="closed" title="Top and low sellers" note={`Ordered ${when}`} how={[
      "Quantity on sales orders. Service lines and free items are left out; sofas are counted by model.",
      "Stock lasts: the stock on hand ÷ the quantity ordered a day. Under 14 days is red: order again.",
      "Low sellers: the items with the most money in stock come first.",
    ]}>
      <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
        <div>
          <div className="mb-1 text-[12.5px] font-semibold text-ink">Top sellers</div>
          <FigureTable rows={t.topSellers} figures={top} rowKey={(r) => r.itemCode} onRow={null} rowAction={null} sort={null} empty={`Nothing was ordered ${when}.`} />
        </div>
        <div>
          <div className="mb-1 text-[12.5px] font-semibold text-ink">Low sellers · most money held first</div>
          <FigureTable rows={t.lowSellers} figures={low} rowKey={(r) => r.itemCode} onRow={null} rowAction={null} sort={null} empty="No stock is standing still." />
        </div>
      </div>
    </Panel>
  );
}

const catLabelOf = (k: string): string => CAT_LABEL[k] ?? k;

function TurnTable({ title, rows, name, picked, onPick }: { title: string; rows: TurnRow[]; name: (k: string) => ReactNode; picked: string | null; onPick: (k: string) => void }) {
  const figures: Array<Figure<TurnRow>> = [
    { k: "name", label: title, left: true, phone: "name", cell: (r) => name(r.key) },
    { k: "stock", label: "Stock now", phone: "line", cell: (r) => fmtSen(r.stockSen) },
    { k: "out", label: "Cost of goods out", phone: "line", cell: (r) => fmtSen(r.outSen), say: (r) => (r.outSen ? `Out ${fmtSen(r.outSen)}` : "Nothing went out") },
    { k: "turns", label: "Turns a year", phone: "main", tone: (r) => (r.turnsPerYear == null ? "" : r.turnsPerYear < 3 ? "text-err" : r.turnsPerYear < 4 ? "text-warning-text" : "text-synced"), cell: (r) => (r.turnsPerYear == null ? "—" : `${r.turnsPerYear}×`) },
    { k: "days", label: "Days of stock", phone: "line", cell: (r) => r.daysOfStock ?? "—", say: (r) => (r.daysOfStock == null ? null : `${r.daysOfStock} days of stock`) },
  ];
  return <FigureTable rows={rows.filter((r) => r.stockSen > 0 || r.outSen > 0)} figures={figures} rowKey={(r) => r.key} onRow={(r) => onPick(r.key)} rowAction={null} rowClass={(r) => pickedClass(r.key, picked)} sort={null} empty="No stock and nothing went out." />;
}

export default ProcurementOverview;
