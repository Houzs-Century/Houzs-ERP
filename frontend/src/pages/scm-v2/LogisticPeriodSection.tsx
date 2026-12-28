// Logistic Overview · the selected period (owner, 2026-10-17): what was
// delivered (DO amount and orders), the average order (delivery orders only),
// the average a lorry carried, the average order per product category, and the
// jobs of the period by type.
import { jobDone, type Progress } from "./logisticDone";
import { jobDate } from "./logisticFocus";
import type { LorryJobDetail } from "../../vendor/shared/logistic-region";
import { useState } from "react";
import { withMoney } from "./logisticMoney";
import { fmtDate, fmtSen } from "../../../../shared/src/vendor/shared/format";
import { ASSR_JOB_KIND_LABEL, type AssrJobKind, type PlanningOrder } from "../../vendor/scm/lib/delivery-planning-queries";
import { Panel, Toggle } from "../../components/scm-v2/OverviewKit";
import { FigureTable, type Figure } from "../../components/scm-v2/FigureTable";
import { Tile } from "../../components/scm-v2/Charts";
import { periodEnd, type Period } from "../../components/scm-v2/DashboardPeriod";

import type { DayRow, RegionRow, LorryRow, LorryDay, DoDrill } from "./LogisticDailySection";

export type DoRow = { id: string; doNumber: string | null; soDocNo: string | null; customer: string | null; date: string; region: string; state: string | null; amountSen: number; lorry: string | null; status: string };

type JobRow = { type: string; jobs: number; done: number };
type CategoryRow = { category: string; orders: number; amountSen: number; avgSen: number | null };

export type PeriodTotals = {
  from: string; to: string; doCount: number; doAmountSen: number; podClosed: number;
  days: DayRow[]; byRegion: RegionRow[];
  lorry: { lorryDays: number; recordedOrders: number; lorryRegionOrders: number; perLorrySen: number | null; workingDays: number };
  byLorry: LorryRow[]; lorryDayList: LorryDay[]; doList: DoRow[];
  byCategory: CategoryRow[];
  chargesSen: number;
  lorryJobs: LorryJobDetail[];
  categoryByRegion: Partial<Record<string, { byCategory: CategoryRow[]; chargesSen: number }>>;
};

const titleCase = (s: string) => s.toLowerCase().replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

/** The job a board row is: a sales-order delivery, a service-case job, or a DP / event job. */
export function jobTypeOf(o: PlanningOrder): string {
  if (o.row_type === "assr") {
    const kind = ASSR_JOB_KIND_LABEL[(o.job_kind ?? "delivery") as AssrJobKind];
    return kind === "Service" ? "Service case" : `Service case · ${kind}`;
  }
  if (o.row_type === "dp" || o.row_type === "project") return titleCase(o.dp_job_type ?? "Other");
  return "Delivery";
}

export function LogisticPeriodSection({ rows, period, progress, totals, onDrill, showMoney }: {
  showMoney: boolean; rows: PlanningOrder[]; period: Period; progress: Progress; totals: PeriodTotals | null; onDrill: DoDrill;
}) {
  const [pick, setBy] = useState<"amount" | "orders">("amount");
  const by = showMoney ? pick : "orders";
  const amt = by === "amount";
  const date = (o: PlanningOrder) => jobDate(o);
  const end = periodEnd(period);
  const jobs = rows.filter((o) => !!date(o) && (date(o) as string) >= period.from && (date(o) as string) <= end);
  const byType = new Map<string, JobRow>();
  for (const o of jobs) {
    const t = jobTypeOf(o);
    const g = byType.get(t) ?? { type: t, jobs: 0, done: 0 };
    g.jobs += 1; if (jobDone(o, progress)) g.done += 1;
    byType.set(t, g);
  }
  const types = [...byType.values()].sort((a, b) => b.jobs - a.jobs);
  const openSo = rows.filter((o) => o.row_type === "so" && !jobDone(o, progress));
  const dated = (test: (d: string) => boolean) => openSo.filter((o) => { const d = date(o); return !!d && test(d); }).length;
  const reconcile = { before: dated((d) => d < period.from), inside: dated((d) => d >= period.from && d <= end), after: dated((d) => d > end), none: openSo.filter((o) => !date(o)).length };
  const avgOrder = totals && totals.doCount ? totals.doAmountSen / totals.doCount : null;

  const byCategory: Array<Figure<CategoryRow>> = [
    { k: "category", label: "Category", left: true, phone: "name", cell: (c) => c.category },
    { k: "orders", label: "Orders", phone: "line", cell: (c) => c.orders, say: (c) => `${c.orders} order${c.orders === 1 ? "" : "s"}` },
    { k: "amount", label: "Amount", phone: "line", cell: (c) => fmtSen(c.amountSen), say: (c) => fmtSen(c.amountSen) },
    { k: "average", label: "Average per order", phone: "main", tone: () => "font-semibold", cell: (c) => (c.avgSen != null ? fmtSen(c.avgSen) : "—") },
  ];
  const jobTotal = (f: (t: JobRow) => number) => (types.length > 0 ? types.reduce((a, t) => a + f(t), 0) : undefined);
  const byJob: Array<Figure<JobRow>> = [
    { k: "type", label: "Job", left: true, phone: "name", cell: (t) => t.type, total: types.length > 0 ? "Total" : undefined },
    { k: "jobs", label: "Jobs", phone: "main", cell: (t) => t.jobs, total: jobTotal((t) => t.jobs) },
    { k: "done", label: "Done", phone: "line", tone: () => "text-synced", cell: (t) => t.done, say: (t) => `${t.done} done`, total: jobTotal((t) => t.done) },
    { k: "open", label: "Not done", phone: "line", tone: (t) => (t.jobs - t.done ? "text-warning-text" : ""), cell: (t) => t.jobs - t.done, say: (t) => (t.jobs - t.done ? `${t.jobs - t.done} not done` : null), total: jobTotal((t) => t.jobs - t.done) },
  ];

  return (
    <Panel phone="open" title="What went out" how={[
      `Delivery orders issued from ${fmtDate(period.from)} to ${fmtDate(period.to)}: the day the goods leave on the lorry.`,
      "Average per lorry, per day: KL, Southern and Northern only, on delivery orders whose lorry is recorded.",
      `Average per order, by category: each order counts once, with its whole amount: Sofa or Mattress when it has one, Bedframe only when it has neither. Free items and fees (transport, disposal, storage${showMoney && totals?.chargesSen ? `: ${fmtSen(totals.chargesSen)} in this period` : ""}) are left out.`,
      "Jobs come from Delivery Planning by their delivery date. Done: the crew pressed Complete, or the delivery orders are closed as delivered. Loaded on the lorry is not done. Closed service jobs stay there 30 days, so an older period reads them low.",
      `Open deliveries: ${openSo.length}, of them ${reconcile.before} dated before this period, ${reconcile.inside} in it, ${reconcile.after} after it and ${reconcile.none} without a date.`,
    ]}
      right={showMoney ? <Toggle value={by} options={[["amount", "By amount"], ["orders", "By orders"]]} onChange={setBy} /> : null}>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Tile label="Delivered" tone="good" trend={null} onClick={() => onDrill(`Delivered · ${period.label}`, () => true)}
          value={totals ? (amt ? fmtSen(totals.doAmountSen) : `${totals.doCount} orders`) : "…"}
          note={totals ? (amt ? `${totals.doCount} delivery orders` : showMoney ? fmtSen(totals.doAmountSen) : "") : ""} />
        {showMoney && <>
          <Tile label="Average per order" tone="brass" trend={null} onClick={null}
            value={avgOrder != null ? fmtSen(avgOrder) : "—"} note="service jobs not counted" />
          <Tile label="Average per lorry, per day" tone="brass" trend={null} onClick={() => onDrill("Delivery orders with a lorry recorded", (d) => !!d.lorry)}
            value={totals?.lorry.perLorrySen != null ? fmtSen(totals.lorry.perLorrySen) : "—"}
            note={totals ? `lorry recorded on ${totals.lorry.recordedOrders} of ${totals.lorry.lorryRegionOrders}` : ""} />
        </>}
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[1.3fr_1fr] [&>*]:min-w-0">
        <FigureTable rows={totals?.byCategory ?? []} figures={withMoney(byCategory, showMoney)} rowKey={(c) => c.category} onRow={null} rowAction={null} sort={null} empty="Nothing was delivered in this period." />
        <FigureTable rows={types} figures={byJob} rowKey={(t) => t.type} onRow={null} rowAction={null} sort={null} empty="No job is dated in this period." />
      </div>
    </Panel>
  );
}
