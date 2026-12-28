import { rowRefOf } from './row-target';
import type { PlanningOrder, FleetDayTrip, FleetDayDriver } from './types';
import type { JobProgress } from './delivery-job';
import { windowEndMinutes, type StopStatus } from './delivery-stop-status';
import { jobRefOf, LEG_LABEL } from './delivery-job';
import { addressOnce } from './address-once';
import {
  slotKindOf, slotLabelOf, slotSortKey, runStatusOf, rollupRun, isLate, lateReason,
  type RunStatus, type SlotKind, type RunRollup,
} from './fleet-day-cards';

/** The board day plus Malaysia's date and clock, as the Last Mile page reads it. */
export type DayClock = { day: string; today: string; nowMinutes: number };

export type FleetDocRow = {
  key: string;
  order: PlanningOrder;
  rowType: PlanningOrder['row_type'];
  jobLabel: string | null;
  codeLine: string;
  soDocNo: string;
  doNumber: string | null;
  ref: string | null;
  customer: string;
  phone: string | null;
  address: string | null;
  region: string;
  salespersonId: string | null;
  agent: string | null;
  branding: string | null;
  amountSen: number;
  units: number;
  slotKind: SlotKind | null;
  slotLabel: string;
  stopNo: number | null;
  status: StopStatus;
  late: boolean;
  lateReason: string | null;
  hasPod: boolean;
  deliveredAt: string | null;
  departedAt: string | null;
  arrivedAt: string | null;
  latestLiveDoId: string | null;
  draftDo: boolean;
  podPhotoCount: number | null;
};

export type LorryRun = {
  trip: FleetDayTrip | null;
  lorryId: string | null;
  isInternal: boolean;
  plate: string;
  tripNo: string | null;
  color: string;
  driverName: string | null;
  driverIc: string | null;
  driverPhone: string | null;
  driver2Name: string | null;
  /** Drivers named on this lorry's delivery orders who are NOT the header driver:
   *  someone took the lorry over part-way (the first driver went home). In drop
   *  order, each with how many of the day's drops carry their name. */
  reliefDrivers: ReliefDriver[];
  helpers: string[];
  status: RunStatus;
  rollup: RunRollup;
  docs: FleetDocRow[];
};

export type ReliefDriver = { name: string; drops: number };

const nameKey = (n: string | null | undefined): string => (n ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Folds a driver's short and full Fleet name into one key. A name two drivers
 *  share stays itself: it cannot say which of them is meant. PURE. */
export function driverKeyOf(drivers: Iterable<Pick<FleetDayDriver, 'id' | 'name' | 'full_name'>>): (name: string | null | undefined) => string {
  const idByName = new Map<string, string | null>();
  for (const d of drivers) {
    for (const key of new Set([nameKey(d.name), nameKey(d.full_name)])) {
      if (key) idByName.set(key, idByName.has(key) ? null : d.id);
    }
  }
  return (name) => {
    const key = nameKey(name);
    const id = idByName.get(key);
    return id ? `id:${id}` : key;
  };
}

/** Who else drove this lorry today. Crew is kept per delivery order, so a lorry
 *  whose driver was replaced mid-day has two names across its drops while the card
 *  header shows one. Lists every other driver, in drop order. PURE. */
export function reliefDriversOf(headerDriver: string | null, docs: readonly FleetDocRow[], keyOf: (name: string | null | undefined) => string): ReliefDriver[] {
  const header = keyOf(headerDriver);
  const byKey = new Map<string, ReliefDriver>();
  for (const d of docs) {
    const name = (d.order.crew?.driver_1_name ?? d.order.crew?.driver ?? '').trim();
    const key = keyOf(name);
    if (!key || key === header) continue;
    const seen = byKey.get(key);
    if (seen) seen.drops += 1;
    else byKey.set(key, { name, drops: 1 });
  }
  return [...byKey.values()];
}

/** A lorry master row — the subset buildLorryCards needs to pin in-house
 *  lorries and classify in-house vs outsourced. */
export type LorryMaster = { id: string; plate: string; is_internal?: boolean | null; active: boolean };

/** Normalised plate key — spaces removed, upper-cased — so an order's crew
 *  label ("VQE 9058") and the lorry master ("VQE9058") collapse to one lorry. */
export function platekey(plate: string | null | undefined): string {
  return (plate ?? '').replace(/\s+/g, '').toUpperCase();
}

const unitsOf = (o: PlanningOrder): number => o.delivered_qty + o.remaining_qty;

/** One board row -> a doc row, given its already-computed stop status + the clock. */
export function toFleetDocRow(o: PlanningOrder, status: StopStatus, clock: DayClock, progress: JobProgress | null): FleetDocRow {
  const slotEnd = windowEndMinutes(o.time_range);
  const live = o.delivery_orders.filter((d) => {
    const s = d.status.toUpperCase();
    return s !== 'DRAFT' && s !== 'CANCELLED';
  });
  const doNumber = live.length > 0 ? live[live.length - 1]!.do_number : null;
  const jr = jobRefOf(o);
  const jobLabel = jr ? (LEG_LABEL[jr.leg] ?? jr.leg) : null;
  const jobDoc = jr ? (jr.sourceType === 'dp' ? o.dp_no ?? null : o.ref ?? null) : null;
  const codeLine = jr
    ? (jobDoc ?? '')
    : [o.so_doc_no, doNumber, o.so_ref].filter(Boolean).join(' · ');
  const effStatus: StopStatus = o.row_type !== 'so' && o.delivery_state === 'DELIVERED' ? 'done' : status;
  return {
    key: `so:${rowRefOf(o)}`,
    order: o,
    rowType: o.row_type,
    jobLabel,
    codeLine,
    soDocNo: o.so_doc_no,
    doNumber,
    ref: o.so_ref ?? null,
    customer: o.debtor_name ?? '',
    phone: o.phone ?? null,
    address: addressOnce(o.address) || null,
    region: o.region,
    salespersonId: o.salesperson_id ?? null,
    agent: o.agent ?? null,
    branding: o.branding ?? null,
    amountSen: o.local_total_sen,
    units: unitsOf(o),
    slotKind: slotKindOf(o.time_range),
    slotLabel: slotLabelOf(o.time_range),
    stopNo: o.trip_stop_no ?? null,
    status: effStatus,
    late: isLate(effStatus),
    lateReason: lateReason(effStatus, { day: clock.day, today: clock.today, slotEnd }),
    hasPod: !!o.has_pod,
    deliveredAt: o.delivered_at ?? progress?.completed_at ?? o.customer_delivered_date ?? null,
    departedAt: o.departure_at ?? progress?.departed_at ?? null,
    arrivedAt: o.arrival_at ?? progress?.arrived_at ?? null,
    latestLiveDoId: live.length > 0 ? live[live.length - 1]!.id : null,
    draftDo: o.row_type === 'so' && live.length === 0 && o.delivery_orders.some((d) => d.status.toUpperCase() === 'DRAFT'),
    podPhotoCount: jr ? (progress?.pod_photo_keys?.length ?? 0) : null,
  };
}

const NO_TRIP_COLOR = '#b4b9ad';

function makeLorryRun(args: {
  plate: string;
  lorryId: string | null;
  isInternal: boolean;
  trip: FleetDayTrip | null;
  docs: readonly FleetDocRow[];
  color: string;
  driversById: ReadonlyMap<string, FleetDayDriver>;
}): LorryRun {
  const { plate, lorryId, isInternal, trip, color, driversById } = args;
  // Drops ordered by DELIVERY TIME, earliest first (owner 2026-11-02, every lorry):
  // the slot-start minutes, then the run sequence (trip_stop_no), then the SO no.
  // so the order is stable when two drops share a window.
  const BIG = Number.MAX_SAFE_INTEGER;
  const docs = args.docs.slice().sort((a, b) => {
    const ak = slotSortKey(a.order.time_range);
    const bk = slotSortKey(b.order.time_range);
    if (ak !== bk) return ak - bk;
    const as = a.stopNo ?? BIG;
    const bs = b.stopNo ?? BIG;
    if (as !== bs) return as - bs;
    return a.soDocNo.localeCompare(b.soDocNo);
  });
  const master = trip?.driver?.id ? driversById.get(trip.driver.id) : undefined;
  const crew = docs.map((d) => d.order.crew).find((c) => c) ?? null;
  const driver2Name = docs.map((d) => d.order.crew?.driver_2_name).find((n) => n) ?? null;
  const helpers = trip
    ? trip.helpers.map((h) => h.name).filter(Boolean)
    : [...new Set(
      docs.flatMap((d) => [d.order.crew?.helper_1_name, d.order.crew?.helper_2_name])
        .filter((n): n is string => !!n),
    )];
  const statuses = docs.map((d) => d.status);
  const totalSen = [...new Map(docs.map((d) => [d.soDocNo, d.amountSen])).values()].reduce((n, sen) => n + sen, 0);
  const driverName = trip?.driver?.name ?? crew?.driver_1_name ?? crew?.driver ?? null;
  const withPod = docs.filter((d) => d.status === 'done' && d.hasPod).length;
  return {
    trip,
    lorryId,
    isInternal,
    plate,
    tripNo: trip?.trip_no ?? null,
    color,
    driverName,
    driverIc: master?.ic_number ?? crew?.driver_1_ic ?? null,
    driverPhone: master?.phone ?? crew?.driver_1_contact ?? null,
    driver2Name,
    reliefDrivers: reliefDriversOf(driverName, docs, driverKeyOf(driversById.values())),
    helpers,
    status: runStatusOf(statuses),
    rollup: rollupRun(statuses, totalSen, withPod),
    docs,
  };
}

/** Build the day's lorry runs: one per trip, carrying the drops whose server-
 *  stamped trip_id points at it. `colorOf` resolves each trip's route colour. */
export function buildRuns(
  trips: readonly FleetDayTrip[],
  dayDocs: readonly FleetDocRow[],
  driversById: ReadonlyMap<string, FleetDayDriver>,
  colorOf: (tripId: string) => string,
): LorryRun[] {
  const docsByTrip = new Map<string, FleetDocRow[]>();
  for (const d of dayDocs) {
    const tid = d.order.trip_id;
    if (!tid) continue;
    (docsByTrip.get(tid) ?? docsByTrip.set(tid, []).get(tid)!).push(d);
  }
  return trips.map((t) => makeLorryRun({
    plate: t.lorry?.plate ?? '—',
    lorryId: t.lorry?.id ?? null,
    isInternal: false,
    trip: t,
    docs: docsByTrip.get(t.id) ?? [],
    color: colorOf(t.id),
    driversById,
  }));
}

/** The board's lorry cards (owner rule 2026-11-01): every in-house lorry is
 *  PINNED — shown even with no work — and an outsourced lorry appears only on a
 *  day it carries drops. A card is backed by its trip when one exists; otherwise
 *  it is a read-only view of the drops assigned to that plate on the DP board
 *  (no trip was opened). Sorted in-house first, then outsourced, each A->Z by
 *  plate. No lorry has more than one trip a day, so one card per lorry holds. */
export function buildLorryCards(
  trips: readonly FleetDayTrip[],
  dayDocs: readonly FleetDocRow[],
  lorries: readonly LorryMaster[],
  driversById: ReadonlyMap<string, FleetDayDriver>,
  colorOf: (tripId: string) => string,
): LorryRun[] {
  const masterByPlate = new Map(lorries.map((l) => [platekey(l.plate), l]));
  const tripByPlate = new Map<string, FleetDayTrip>();
  for (const t of trips) if (t.lorry?.plate) tripByPlate.set(platekey(t.lorry.plate), t);

  const docsByKey = new Map<string, FleetDocRow[]>();
  for (const d of dayDocs) {
    const viaTrip = d.order.trip_id ? trips.find((t) => t.id === d.order.trip_id) : undefined;
    const key = platekey(viaTrip?.lorry?.plate ?? d.order.crew?.lorry_plate);
    if (!key) continue;
    (docsByKey.get(key) ?? docsByKey.set(key, []).get(key)!).push(d);
  }

  const keys = new Set<string>();
  for (const t of trips) if (t.lorry?.plate) keys.add(platekey(t.lorry.plate));
  for (const l of lorries) if (l.is_internal === true && l.active) keys.add(platekey(l.plate));
  for (const k of docsByKey.keys()) keys.add(k);

  const cards = [...keys].map((key) => {
    const master = masterByPlate.get(key);
    const trip = tripByPlate.get(key) ?? null;
    const docs = docsByKey.get(key) ?? [];
    const plate = trip?.lorry?.plate ?? master?.plate
      ?? docs.find((d) => d.order.crew?.lorry_plate)?.order.crew?.lorry_plate ?? key;
    return makeLorryRun({
      plate,
      lorryId: trip?.lorry?.id ?? master?.id ?? null,
      isInternal: master?.is_internal === true,
      trip,
      docs,
      color: trip ? colorOf(trip.id) : NO_TRIP_COLOR,
      driversById,
    });
  });
  cards.sort((a, b) => (a.isInternal === b.isInternal ? a.plate.localeCompare(b.plate) : a.isInternal ? -1 : 1));
  return cards;
}

