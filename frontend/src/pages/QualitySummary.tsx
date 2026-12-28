// Quality Overview · the top (owner, 2026-10-17). Every performance figure
// follows the picked period, so it shows how the team does NOW:
//   opened / closed in the period; average to close over the cases OPENED in
//   the period; time per stage over the stages that ENDED in it; suppliers'
//   cases against the items received from them in the same period. The open
//   cases, their age and the overdue list are as of today.
// Data: GET /api/assr/quality-overview (backend routes/lib/assr-quality.ts).
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { DrillDrawer, col, type Drill } from "../components/scm-v2/DrillDrawer";
import { useQuery } from "../hooks/useQuery";
import { api } from "../api/client";
import { fmtDate } from "../../../shared/src/vendor/shared/format";
import { Panel, Toggle, StepTabs, showPanel, useTableSort } from "../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../components/scm-v2/FigureTable";
import { HeroFigure, HeroFigures, OverviewHero } from "../components/scm-v2/OverviewHero";
import { Columns, HBars, TONE, PALETTE } from "../components/scm-v2/Charts";

type StageDays = Partial<Record<string, { avgDays: number | null; cases: number }>>;
type Supplier = {
  creditor: string; codes: string[]; name: string; receivedQty: number; receivedLines: number; cases: number; items: number;
  ratePct: number | null; open: number; overdue: number; closed: number; avgDaysToClose: number | null; stageDays: StageDays;
  months: Array<{ month: string; receivedQty: number; items: number; ratePct: number | null }>;
};
type Overdue = {
  id: number; assrNo: string | null; customer: string | null; supplier: string | null; stage: string;
  complaint: string | null; issueCategory: string | null;
  enteredAt: string; targetDays: number; daysInStage: number; daysOver: number; caseAgeDays: number;
};
export type QualityOptions = { suppliers: Array<{ code: string; name: string }>; categories: string[]; companies: number[] };
type Quality = {
  opened: number; closed: number; ongoingNow: number; openedStillOpen: number;
  avgDaysToClose: number | null; avgDaysToCloseCases: number; avgDaysToClosePrev30: number | null; stageDays: StageDays;
  avgDaysToClose90: number | null; avgDaysToClose90Cases: number; stageDays90: StageDays;
  ages: Array<{ label: string; count: number }>;
  trend: Array<{ month: string; opened: number; closed: number; backlog: number; avgDaysToClose: number | null }>;
  overdue: Overdue[]; suppliers: Supplier[]; unattributed: number; rateFrom: string;
  options: QualityOptions;
  caseList: CaseRow[];
};
type CaseRow = {
  id: number; assrNo: string | null; customer: string | null; creditor: string | null; supplier: string | null;
  complaint: string | null; issueCategory: string | null;
  stage: string; openedAt: string; closedAt: string | null; open: boolean; openedInPeriod: boolean; ageDays: number;
};

const STAGES: Array<[string, string]> = [
  ["pending_review", "Review"], ["under_verification", "Verification"], ["pending_solution", "Solution"],
  ["pending_supplier_pickup", "Pickup / Return"], ["pending_item_ready", "Item ready"], ["pending_delivery_service", "Delivery / Service"],
];
const stageLabel = (k: string) => STAGES.find(([s]) => s === k)?.[1] ?? k.replace(/_/g, " ");
const dayTxt = (x: number | null | undefined) => (x == null ? "—" : `${x} ${x === 1 ? "day" : "days"}`);
const monthTxt = (m: string) => m.replace("-", "/");
const rateTxt = (x: number | null) => (x == null ? "—" : x > 100 ? "Check code" : `${x}%`);
const rateTone = (x: number | null) => (x == null ? "text-ink-muted" : x > 100 ? "text-warning-text" : x >= 5 ? "font-semibold text-err" : x >= 2 ? "text-warning-text" : "text-synced");
/* A rate on fewer items than this says nothing (owner 2026-10-20: "数据太少的都不需要说出来"). */
const MIN_RECEIVED = 30;
const AGE_COLOR = ["#4f8a5b", "#7fa86a", "#c9a77c", "#d9b25c", TONE.warn, TONE.bad, "#8f2d2d"];

/** `breakdowns` (issue categories, resolution mix) sit under the trend;
 *  `repeats` (items / customers coming back) under the suppliers; the long
 *  overdue list is last (owner 2026-10-17), and Overdue now, first in the band, opens it. */
/** `fq`: the page's filters as `&fSupplier=…`; `filters` draws them from the choices this read returns. */
export function QualitySummary({ from, to, fq, filters, periodLabel, breachNow, funnel, breakdowns, repeats, onDrill }: {
  from: string; to: string; fq: string; filters: (options: QualityOptions | null) => ReactNode; periodLabel: string; breachNow: number | null; funnel: (onStage: (stage: string) => void) => ReactNode; breakdowns: ReactNode; repeats: ReactNode; onDrill: (metric: string) => void;
}) {
  const q = useQuery<Quality>("/api/assr/quality-overview?from=:&to=:", () => api.get(`/api/assr/quality-overview?from=${from}&to=${to}${fq}`), [from, to, fq]);
  const d = q.data;
  const enough = (d?.suppliers ?? []).filter((x) => x.receivedQty >= MIN_RECEIVED);
  /* Click a header to rank the suppliers by it (owner 2026-10-23). */
  const supSort = useTableSort(enough, (x, k) =>
    k === "name" ? x.name : k === "rate" ? x.ratePct : k === "received" ? x.receivedQty : k === "cases" ? x.cases : k === "open" ? x.open : k === "overdue" ? x.overdue : x.avgDaysToClose);
  const thin = (d?.suppliers.length ?? 0) - enough.length;
  const [stageTab, setStageTab] = useState<string>("all");
  /* Time per stage over the last 30 or 90 days (owner 2026-10-18). */
  const [win, setWin] = useState<"30" | "90">("30");
  const stageDays = d ? (win === "30" ? d.stageDays : d.stageDays90) : {};
  const navigate = useNavigate();
  /* The second layer (owner 2026-10-18): a bar or a supplier opens its cases. */
  const [drill, setDrill] = useState<Drill<CaseRow> | null>(null);
  const openCases = (title: string, keep: (c: CaseRow) => boolean) => setDrill({
    title, subtitle: periodLabel, rows: (d?.caseList ?? []).filter(keep).sort((a, b) => b.ageDays - a.ageDays), rowKey: (c) => String(c.id),
    onRow: (c) => navigate(`/assr/${c.id}`), groupBy: null,
    columns: [
      col<CaseRow>("Case", true, (c) => <span className="text-primary">{c.assrNo ?? `#${c.id}`}</span>, (c) => c.assrNo ?? "", null, null, "line"),
      col<CaseRow>("Customer", true, (c) => c.customer ?? "—", (c) => c.customer ?? "", null, null, "name"),
      col<CaseRow>("Complaint", true, (c) => <span title={c.complaint ?? ""}>{c.complaint ?? "—"}</span>, (c) => `${c.complaint ?? ""} ${c.issueCategory ?? ""}`, null, null, "line"),
      col<CaseRow>("Supplier", true, (c) => c.supplier ?? "—", (c) => c.supplier ?? "", null, null, "line"),
      col<CaseRow>("Stage", true, (c) => (c.stage === "completed" ? "Completed" : stageLabel(c.stage)), (c) => c.stage, null, null, "line"),
      col<CaseRow>("Opened", false, (c) => fmtDate(c.openedAt), null, null, null, "line"),
      col<CaseRow>("Closed", false, (c) => fmtDate(c.closedAt), null, null, null, "line"),
      col<CaseRow>("Days", false, (c) => dayTxt(c.ageDays), null, null, null, "main"),
    ],
  });
  const ageRange = (label: string): [number, number] => {
    const m = label.match(/(\d+)\D+(\d+)/);
    return m ? [Number(m[1]), Number(m[2])] : [91, 100000];
  };
  const v = (x: number | undefined) => (d && x != null ? x.toLocaleString() : "…");
  const openTotal = d ? d.ages.reduce((a, x) => a + x.count, 0) : 0;
  const overdue = d ? d.overdue.filter((o) => stageTab === "all" || o.stage === stageTab) : [];
  const faster = d && d.avgDaysToClosePrev30 != null && d.avgDaysToClose != null ? d.avgDaysToClose <= d.avgDaysToClosePrev30 : null;
  const overAMonth = d ? d.ages.slice(4).reduce((a, x) => a + x.count, 0) : 0;
  const worst = enough.filter((x) => x.ratePct != null && x.ratePct <= 100).sort((a, b) => (b.ratePct ?? 0) - (a.ratePct ?? 0)).shift();
  const slowest = STAGES.map(([k, label]) => ({ label, days: stageDays[k]?.avgDays ?? null })).filter((x): x is { label: string; days: number } => x.days != null).sort((a, b) => b.days - a.days).shift();
  const suppliers: Array<Figure<Supplier>> = [
    { k: "name", label: "Supplier", left: true, phone: "name", tone: () => "max-w-[260px] truncate text-primary", cell: (x) => x.name },
    { k: "rate", label: "Service case rate", phone: "main", tone: (x) => rateTone(x.ratePct), cell: (x) => rateTxt(x.ratePct) },
    { k: "received", label: "Items in cases / received", phone: "line", tone: () => "text-ink-secondary", cell: (x) => `${x.items} / ${x.receivedQty.toLocaleString()}`, say: (x) => `${x.items} of ${x.receivedQty.toLocaleString()} items received` },
    { k: "cases", label: "Cases", phone: "line", cell: (x) => x.cases, say: (x) => `${x.cases} ${x.cases === 1 ? "case" : "cases"}` },
    { k: "open", label: "Still open", phone: "more", cell: (x) => x.open },
    { k: "overdue", label: "Overdue", phone: "line", tone: (x) => (x.overdue ? "text-err" : ""), cell: (x) => x.overdue, say: (x) => (x.overdue ? `${x.overdue} overdue` : null) },
    { k: "close", label: "Average to close", phone: "more", cell: (x) => dayTxt(x.avgDaysToClose) },
  ];
  const months = enough[0]?.months ?? [];
  const byMonth: Array<Figure<Supplier>> = [
    { k: "name", label: "Supplier", left: true, phone: "name", cell: (x) => x.name },
    ...months.map((m, i): Figure<Supplier> => ({
      k: m.month, label: monthTxt(m.month), phone: i === months.length - 1 ? "main" : "line", tone: (x) => rateTone(x.months[i]?.ratePct ?? null),
      cell: (x) => <span title={`${x.months[i]?.items ?? 0} items in cases / ${(x.months[i]?.receivedQty ?? 0).toLocaleString()} received`}>{rateTxt(x.months[i]?.ratePct ?? null)}</span>,
      say: (x) => (x.months[i]?.ratePct == null ? null : `${monthTxt(m.month)} ${rateTxt(x.months[i]?.ratePct ?? null)}`),
    })),
  ];
  type Month = Quality["trend"][number];
  const trend: Array<Figure<Month>> = [
    { k: "month", label: "Month", left: true, phone: "name", cell: (t) => monthTxt(t.month) },
    { k: "opened", label: "Opened", phone: "line", cell: (t) => t.opened, say: (t) => `${t.opened} opened` },
    { k: "closed", label: "Closed", phone: "line", cell: (t) => t.closed, say: (t) => `${t.closed} closed` },
    { k: "backlog", label: "Open at month end", phone: "main", cell: (t) => t.backlog },
    { k: "close", label: "Average to close", phone: "line", cell: (t) => dayTxt(t.avgDaysToClose), say: (t) => (t.avgDaysToClose == null ? null : `closed in ${dayTxt(t.avgDaysToClose)}`) },
  ];
  const overdueFigures: Array<Figure<Overdue>> = [
    { k: "case", label: "Case", left: true, phone: "line", tone: () => "text-primary", cell: (o) => o.assrNo ?? `#${o.id}`, say: (o) => o.assrNo ?? `#${o.id}` },
    { k: "customer", label: "Customer", left: true, phone: "name", tone: () => "max-w-[160px] truncate", cell: (o) => o.customer ?? "—" },
    { k: "complaint", label: "Complaint", left: true, phone: "line", tone: () => "max-w-[280px] truncate",
      cell: (o) => <><span title={[o.issueCategory, o.complaint].filter(Boolean).join(" · ")}>{o.complaint ?? "—"}</span>{o.issueCategory && <span className="block truncate text-[10.5px] text-ink-muted">{o.issueCategory}</span>}</>,
      say: (o) => <span className="block w-full whitespace-normal">{o.complaint ?? o.issueCategory}</span> },
    { k: "supplier", label: "Supplier", left: true, phone: "line", tone: () => "max-w-[160px] truncate text-ink-secondary", cell: (o) => o.supplier ?? "—", say: (o) => o.supplier },
    { k: "stage", label: "Stage", left: true, phone: "line", cell: (o) => stageLabel(o.stage), say: (o) => stageLabel(o.stage) },
    { k: "since", label: "In stage since", phone: "off", cell: (o) => fmtDate(o.enteredAt) },
    { k: "target", label: "Target", phone: "off", cell: (o) => dayTxt(o.targetDays) },
    { k: "days", label: "Days in stage", phone: "off", cell: (o) => o.daysInStage },
    { k: "over", label: "Days overdue", phone: "main", tone: (o) => (o.daysOver >= 7 ? "font-semibold text-err" : "text-warning-text"), cell: (o) => o.daysOver, plain: (o) => `${dayTxt(o.daysOver)} over` },
    { k: "age", label: "Case age", phone: "off", tone: () => "text-ink-secondary", cell: (o) => dayTxt(o.caseAgeDays) },
  ];
  return (
    <div className="mb-4 space-y-4">
      {filters(d?.options ?? null)}
      {q.error && <div className="rounded-md border border-err/40 bg-err/5 px-3 py-2 text-[12.5px] text-err">Could not load the quality summary: {q.error}</div>}
      <OverviewHero caption={`Service cases · ${periodLabel}`}>
        <HeroFigures cols={5}>
          <HeroFigure label="Overdue now" value={d ? String(d.overdue.length) : breachNow != null ? String(breachNow) : "…"} sub="too long at their stage" onClick={() => showPanel("quality-overdue")} tone={d?.overdue.length ? "bad" : "good"} />
          <HeroFigure label="Open now" value={v(d?.ongoingNow)} sub={overAMonth ? `${overAMonth} over a month old` : ""} onClick={() => onDrill("open_now")} tone={null} />
          <HeroFigure label="Opened" value={v(d?.opened)} sub={d ? `${d.openedStillOpen} still open` : ""} onClick={() => onDrill("total_period")} tone={null} />
          <HeroFigure label="Closed" value={v(d?.closed)} sub="" onClick={() => onDrill("closed_period")} tone="good" />
          <HeroFigure label="Average to close" value={dayTxt(d?.avgDaysToClose)} sub={faster == null || !d ? "last 30 days" : `last 30 days · was ${dayTxt(d.avgDaysToClosePrev30)}`}
            onClick={() => openCases("Closed in the last 30 days", (c) => !c.open && !!c.closedAt)} tone={faster == null ? null : faster ? "good" : "bad"} />
        </HeroFigures>
      </OverviewHero>

      <Panel phone="open" title="Where the open cases are" how={["Open cases by stage, with those completed in the period. Red: past the number of days set for the stage. Press a stage for its cases."]}>{funnel((stage) => openCases(`At ${stageLabel(stage)} now`, (c) => c.open && c.stage === stage))}</Panel>

      <div className="grid gap-4 xl:grid-cols-2 [&>*]:min-w-0">
        <Panel phone="closed" title="How old the open cases are" note={overAMonth ? `${overAMonth} of ${openTotal} are over a month old` : `${openTotal} open cases`} how={["Days since the customer complained. Press a bar for its cases."]}>
          {d && <HBars format={(x) => `${x} cases`} empty="No open cases."
            rows={d.ages.map((a, i) => ({ key: a.label, label: a.label, value: a.count, color: AGE_COLOR[i] ?? PALETTE[0]!, right: `${a.count} ${a.count === 1 ? "case" : "cases"}`, onClick: () => { const [lo, hi] = ageRange(a.label); openCases(`Open, ${a.label} old`, (c) => c.open && c.ageDays >= lo && c.ageDays <= hi); } }))} />}
        </Panel>
        <Panel phone="closed" title="How long each stage takes" note={slowest ? `Slowest: ${slowest.label}, ${dayTxt(slowest.days)}` : null} how={[
          `Average days, over stages finished in the last ${win} days, whatever period is picked, so that an older pace does not hide today's.`,
          `From opened to closed: ${d ? dayTxt(win === "30" ? d.avgDaysToClose : d.avgDaysToClose90) : "…"} on average. Press a bar for the cases at that stage now.`,
        ]}
          right={<Toggle value={win} options={[["30", "Last 30 days"], ["90", "Last 90 days"]]} onChange={setWin} />}>
          {d && <HBars format={(x) => dayTxt(x)} empty="No stage finished in this period."
            rows={STAGES.filter(([k]) => stageDays[k]?.avgDays != null).map(([k, label]) => {
              const st = stageDays[k] as { avgDays: number; cases: number };
              return { key: k, label: `${label} · ${st.cases} ${st.cases === 1 ? "case" : "cases"}`, value: st.avgDays, color: st.avgDays > 10 ? TONE.bad : st.avgDays > 5 ? TONE.warn : TONE.good, right: dayTxt(st.avgDays), onClick: () => openCases(`At ${label} now`, (c) => c.open && c.stage === k) };
            })} />}
        </Panel>
      </div>

      <Panel phone="closed" title="Month by month" note={d?.trend.length ? `${d.trend[d.trend.length - 1]!.backlog} open at the end of ${monthTxt(d.trend[d.trend.length - 1]!.month)}` : null} how={["Cases opened and closed in each month. Average to close is over the cases closed in that month."]}>
        {d && <Columns forecast={null} axes={false} valueLabels height={230} stacked={false} format={(x) => `${x} cases`} highlight={d.trend.length - 1}
          labels={d.trend.map((t) => `${t.month.slice(2, 4)}/${t.month.slice(5)}`)}
          series={[{ name: "Opened", color: "#c9a77c" }, { name: "Closed", color: TONE.good }]}
          values={[d.trend.map((t) => t.opened), d.trend.map((t) => t.closed)]}
          line={{ name: "Average days to close", color: TONE.bad, values: d.trend.map((t) => t.avgDaysToClose), format: (x) => dayTxt(x) }} />}
        {d && <div className="mt-2"><FigureTable rows={d.trend.slice().reverse()} figures={trend} rowKey={(t) => t.month} onRow={null} rowAction={null} sort={null} first={6} empty="No case yet." /></div>}
      </Panel>

      {breakdowns}

      {d && (
        <Panel phone="closed" title="Whose goods come back" note={worst ? `Highest: ${worst.name}, ${rateTxt(worst.ratePct)}` : null} how={[
          `Service case rate: items in that supplier's cases ÷ items received from them, ${fmtDate(d.rateFrom)} – ${fmtDate(to)} (at least 3 months, because a defect shows up weeks after delivery). Red from 5%.`,
          `"Check code": more items in cases than received, so the goods are booked under another supplier code.`,
          `Average to close: the supplier's cases opened in the period and already closed.`,
          ...(d.unattributed ? [`${d.unattributed} cases opened in the period have no supplier and are not counted.`] : []),
          ...(thin > 0 ? [`${thin} more ${thin === 1 ? "supplier" : "suppliers"} with fewer than ${MIN_RECEIVED} items received ${thin === 1 ? "is" : "are"} left out: too few to read a rate from.`] : []),
        ]}>
          <FigureTable rows={supSort.sorted} figures={suppliers} rowKey={(x) => x.creditor} rowAction="Show its cases" sort={{ state: supSort.sort, onSort: supSort.toggle }} empty="No supplier with enough goods received in this period."
            onRow={(x) => openCases(`${x.name} · cases opened`, (c) => c.openedInPeriod && !!c.creditor && x.codes.includes(c.creditor))} />
          {enough.length > 0 && months.length > 1 && (
            <div className="mt-4">
              <div className="mb-1 text-[12.5px] font-semibold text-ink">Service case rate, month by month</div>
              <FigureTable rows={enough} figures={byMonth} rowKey={(x) => x.creditor} onRow={null} rowAction={null} sort={null} empty="" />
            </div>
          )}
        </Panel>
      )}

      {repeats}

      {d && (
        <Panel id="quality-overdue" phone="closed" title="Overdue cases" note={`${d.overdue.length} of ${d.caseList.filter((c) => c.open).length} open cases, the longest first`} how={["Open cases that have stayed at their stage longer than the days set for it. On a tab, the red number is how many of its cases are overdue."]}>
          <StepTabs value={stageTab} onChange={setStageTab}
            tabs={[["all", "All", d.caseList.filter((c) => c.open).length, d.overdue.length] as [string, string, number, number],
              ...STAGES.map(([k, label]) => [k, label, d.caseList.filter((c) => c.open && c.stage === k).length, d.overdue.filter((o) => o.stage === k).length] as [string, string, number, number])]} />
          <FigureTable rows={overdue} figures={overdueFigures} rowKey={(o) => `${o.id}-${o.stage}`} onRow={(o) => navigate(`/assr/${o.id}`)} rowAction="Open the case" sort={null} height={440} empty="Nothing is overdue." />
        </Panel>
      )}

      <DrillDrawer drill={drill} onClose={() => setDrill(null)} />
    </div>
  );
}
