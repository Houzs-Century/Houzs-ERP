import type { PlanningOrder, FleetDayTrip, FleetDayDriver } from './types';
import { rowRefOf } from './row-target';
import { progressOfRow, type JobProgress } from './delivery-job';
import { stopStatusByRef, mytClock, type StopStatus } from './delivery-stop-status';
import {
  lastMileSideOf, lastMileListSideOf, isAssignedNoTripRow, isLastMileJobRow, isJobToArrangeRow, isEastMalaysiaOrSingaporeStop,
} from './last-mile';
import { dayStatsFrom, RUN_STATUS_LABEL, type DayStats } from './fleet-day-cards';
import { toFleetDocRow, buildLorryCards, type DayClock, type FleetDocRow, type LorryMaster, type LorryRun } from './lorry-cards';

/** The board rows the Last Mile page works from: every row except East Malaysia and Singapore stops. */
export function lastMileBoardOrders(orders: readonly PlanningOrder[]): PlanningOrder[] {
  return orders.filter(
    (o) => !isEastMalaysiaOrSingaporeStop({ region: o.region, state: o.customer_state, country: o.customer_country }),
  );
}

/** The rows under the day's lorry cards, in the page's order: SO drops on a trip that day, SO drops
 *  assigned to a lorry with no trip yet, then the non-SO jobs a lorry carries that day. */
export function lorryRowsOf(boardOrders: readonly PlanningOrder[], date: string): PlanningOrder[] {
  const dayRows = boardOrders.filter((o) => lastMileSideOf(o, date) != null);
  const assignedRows = boardOrders.filter((o) => isAssignedNoTripRow(o, date));
  const jobRows = boardOrders.filter((o) => isLastMileJobRow(o, date) && !isJobToArrangeRow(o, date));
  return [...dayRows, ...assignedRows, ...jobRows];
}

/** Each lorry row's stop status, keyed by row (rowRefOf). */
export function lorryRowStatuses(
  lorryRows: readonly PlanningOrder[],
  progress: ReadonlyMap<string, JobProgress>,
  date: string,
  now: Date,
): Map<string, StopStatus> {
  const out = stopStatusByRef([...lorryRows], (o) => progressOfRow(progress, o), date, now);
  for (const o of lorryRows) if (o.row_type !== 'so' && o.delivery_state === 'DELIVERED') out.set(rowRefOf(o), 'done');
  return out;
}

/** The board day and Malaysia's clock at `now`. */
export function dayClockOf(date: string, now: Date): DayClock {
  return { day: date, ...mytClock(now) };
}

/** The lorry rows as doc rows, each with its stop status (a row with none counts as scheduled). */
export function dayDocsOf(
  lorryRows: readonly PlanningOrder[],
  statusByRef: ReadonlyMap<string, StopStatus>,
  clock: DayClock,
  progress: ReadonlyMap<string, JobProgress>,
): FleetDocRow[] {
  return lorryRows.map((o) => toFleetDocRow(o, statusByRef.get(rowRefOf(o)) ?? 'scheduled', clock, progressOfRow(progress, o)));
}

/** The To-arrange tab: SOs due that day on no lorry, and non-SO jobs of the day no lorry carries. */
export function toArrangeOrdersOf(boardOrders: readonly PlanningOrder[], date: string): PlanningOrder[] {
  return boardOrders.filter((o) => (
    (lastMileListSideOf(o, date) === 'TO_ARRANGE' && !isAssignedNoTripRow(o, date)) || isJobToArrangeRow(o, date)
  ));
}

/** The day stat strip: only lorries with at least one drop count. */
export function dayStatsOfRuns(runs: readonly LorryRun[]): DayStats {
  return dayStatsFrom(runs.filter((r) => r.rollup.drops > 0).map((r) => r.rollup));
}

/** The late pill's count: drops whose stop status is overdue. */
export function lateCountOf(dayDocs: readonly FleetDocRow[]): number {
  return dayDocs.filter((d) => d.late).length;
}

/** What the Last Mile page reads to draw one day. `board` is the whole Delivery Planning board
 *  (every band, merged), `trips` is GET /trips/day, `lorries` and `drivers` the active masters. */
export type FleetDayInputs = {
  date: string;
  now: Date;
  board: readonly PlanningOrder[];
  trips: readonly FleetDayTrip[];
  lorries: readonly LorryMaster[];
  drivers: readonly FleetDayDriver[];
  progress: ReadonlyMap<string, JobProgress>;
};

/** One doc under a lorry in the summary. */
export type FleetDaySummaryDoc = {
  ref: string;
  rowType: FleetDocRow['rowType'];
  jobLabel: string | null;
  doNumber: string | null;
  customer: string;
  status: StopStatus;
  late: boolean;
  lateReason: string | null;
  stopNo: number | null;
  slot: string;
  amountSen: number;
};

/** One lorry card in the summary, numbers as the card shows them. */
export type FleetDaySummaryLorry = {
  plate: string;
  lorryId: string | null;
  isInternal: boolean;
  tripId: string | null;
  tripNo: string | null;
  tripStatus: string | null;
  driver: string | null;
  helpers: string[];
  status: LorryRun['status'];
  statusLabel: string;
  progress: string;
  drops: number;
  delivered: number;
  onTheWay: number;
  late: number;
  totalSen: number;
  withPod: number;
  docs: FleetDaySummaryDoc[];
};

/** GET /api/scm/fleet-day/summary: the Last Mile page's numbers for one day. */
export type FleetDaySummary = {
  date: string;
  today: string;
  stats: DayStats;
  lateCount: number;
  toArrangeCount: number;
  lorries: FleetDaySummaryLorry[];
};

/** The page's pipeline end to end, for a caller with no page (the summary endpoint). */
export function fleetDayModel(inputs: FleetDayInputs, colorOf: (tripId: string) => string) {
  const boardOrders = lastMileBoardOrders(inputs.board);
  const clock = dayClockOf(inputs.date, inputs.now);
  const lorryRows = lorryRowsOf(boardOrders, inputs.date);
  const statusByRef = lorryRowStatuses(lorryRows, inputs.progress, inputs.date, inputs.now);
  const dayDocs = dayDocsOf(lorryRows, statusByRef, clock, inputs.progress);
  const driversById = new Map(inputs.drivers.map((d) => [d.id, d]));
  const runs = buildLorryCards(inputs.trips, dayDocs, inputs.lorries, driversById, colorOf);
  const toArrangeOrders = toArrangeOrdersOf(boardOrders, inputs.date);
  return {
    boardOrders, clock, lorryRows, statusByRef, dayDocs, runs, toArrangeOrders,
    stats: dayStatsOfRuns(runs), lateCount: lateCountOf(dayDocs),
  };
}

/** The summary the endpoint returns, built from fleetDayModel. */
export function fleetDaySummaryOf(inputs: FleetDayInputs): FleetDaySummary {
  const m = fleetDayModel(inputs, () => '');
  return {
    date: inputs.date,
    today: m.clock.today,
    stats: m.stats,
    lateCount: m.lateCount,
    toArrangeCount: m.toArrangeOrders.length,
    lorries: m.runs.map((r) => ({
      plate: r.plate,
      lorryId: r.lorryId,
      isInternal: r.isInternal,
      tripId: r.trip?.id ?? null,
      tripNo: r.tripNo,
      tripStatus: r.trip?.status ?? null,
      driver: r.driverName,
      helpers: r.helpers,
      status: r.status,
      statusLabel: RUN_STATUS_LABEL[r.status],
      progress: `${r.rollup.delivered}/${r.rollup.drops}`,
      ...r.rollup,
      docs: r.docs.map((d) => ({
        ref: d.soDocNo,
        rowType: d.rowType,
        jobLabel: d.jobLabel,
        doNumber: d.doNumber,
        customer: d.customer,
        status: d.status,
        late: d.late,
        lateReason: d.lateReason,
        stopNo: d.stopNo,
        slot: d.slotLabel,
        amountSen: d.amountSen,
      })),
    })),
  };
}
