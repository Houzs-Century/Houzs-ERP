import type { MapLatLng } from './delivery-map-model';
import { windowEndMinutes } from './delivery-stop-status';
import { slotSortKey, slotStartMinutes } from './fleet-day-cards';
import { km, LIVE_ETA } from './live-eta';

/** One stop of a lorry's run, in today's run order. `movable`: an open SO stop on the trip with its own stop number. */
export type PlanStop = MapLatLng & { ref: string; timeRange: string | null; stopNo: number | null; movable: boolean };

/** Km to drive from one point to another. */
export type LegKm = (a: MapLatLng, b: MapLatLng) => number;

/** The estimate where there is no road distance: straight line x road factor. */
export const straightLineKm: LegKm = (a, b) => km(a, b) * LIVE_ETA.roadFactor;

/** A run worked out over the given leg distances: the live-ETA town speed, a flat stay per stop,
 *  the lorry waits for a window to open. `arriveMin` = when the lorry gets to the stop; `etaMin` = when the crew can start
 *  there (the slot's start if the lorry is early); `legKmTo` = km driven into the stop; `late` = stops started after their window's end. */
export type RunPlan = { order: string[]; km: number; driveMin: number; late: number; lateRefs: Set<string>; arriveMin: Map<string, number>; etaMin: Map<string, number>; legKmTo: Map<string, number>; backMin: number };

/** The run order a suggestion would write: each moved stop's new stop number. */
export type StopNoChange = { ref: string; stopNo: number };

export type RouteSuggestion = { current: RunPlan; suggested: RunPlan; changes: StopNoChange[] };

/** A suggestion has to save at least this much to be shown: below it the guess is noise. */
export const MIN_SAVING_KM = 1;

/** Planned departure when the trip has none: 08:30. */
export const DEFAULT_DEPART_MIN = 8 * 60 + 30;

const slotOf = (t: string | null): string => `${slotSortKey(t)}|${windowEndMinutes(t) ?? ''}`;

/** Home -> stops in this order -> home. PURE. */
export function planRun(home: MapLatLng, stops: readonly PlanStop[], departMin: number, legKm: LegKm): RunPlan {
  return planFrom(home, home, stops, departMin, legKm);
}

/** Start (the lorry now, or home) at startMin -> stops in this order -> home. PURE. */
export function planFrom(start: MapLatLng, home: MapLatLng, stops: readonly PlanStop[], startMin: number, legKm: LegKm): RunPlan {
  let clock = startMin;
  let from: MapLatLng = start;
  let dist = 0;
  const lateRefs = new Set<string>();
  const arriveMin = new Map<string, number>();
  const etaMin = new Map<string, number>();
  const legKmTo = new Map<string, number>();
  for (const s of stops) {
    const leg = legKm(from, s);
    dist += leg;
    legKmTo.set(s.ref, leg);
    const arrive = clock + (leg / LIVE_ETA.avgKmh) * 60;
    const start = Math.max(arrive, slotStartMinutes(s.timeRange) ?? arrive);
    arriveMin.set(s.ref, Math.round(arrive));
    etaMin.set(s.ref, Math.round(start));
    const end = windowEndMinutes(s.timeRange);
    if (end != null && start > end) lateRefs.add(s.ref);
    clock = start + LIVE_ETA.siteMin;
    from = s;
  }
  const back = legKm(from, home);
  dist += back;
  clock += (back / LIVE_ETA.avgKmh) * 60;
  return { order: stops.map((s) => s.ref), km: dist, driveMin: Math.round((dist / LIVE_ETA.avgKmh) * 60), late: lateRefs.size, lateRefs, arriveMin, etaMin, legKmTo, backMin: Math.round(clock) };
}

function mayMove(stops: readonly PlanStop[]): boolean[] {
  const nos = stops.map((s) => s.stopNo);
  const dup = new Set(nos.filter((n, i) => n != null && nos.indexOf(n) !== i));
  return stops.map((s) => s.movable && s.stopNo != null && !dup.has(s.stopNo));
}

/** Two stops of the run could change places: without this no distance can give a suggestion. PURE. */
export function canReorder(stops: readonly PlanStop[]): boolean {
  const can = mayMove(stops);
  const slots = stops.filter((_, i) => can[i]).map((s) => slotOf(s.timeRange));
  return new Set(slots).size < slots.length;
}

/** A shorter order for the run, or null. Only movable stops move, and only among each other's places inside the same
 *  delivery slot (same start and end), so the slot order (the office's promise to the customer) and every fixed stop stay where they are.
 *  A swap is kept only when it cuts distance and makes no stop late that was on time. Each moved stop takes the stop number
 *  of the place it moves into. PURE. */
export function suggestRun(home: MapLatLng, stops: readonly PlanStop[], departMin: number, legKm: LegKm): RouteSuggestion | null {
  const can = mayMove(stops);
  const order = [...stops];
  const current = planRun(home, stops, departMin, legKm);
  let best = current;
  for (let improved = true; improved;) {
    improved = false;
    for (let i = 0; i < order.length && !improved; i++) {
      for (let j = i + 1; j < order.length && !improved; j++) {
        if (!can[i] || !can[j] || slotOf(order[i]!.timeRange) !== slotOf(order[j]!.timeRange)) continue;
        [order[i], order[j]] = [order[j]!, order[i]!];
        const next = planRun(home, order, departMin, legKm);
        if (next.km < best.km - 0.01 && [...next.lateRefs].every((r) => current.lateRefs.has(r))) { best = next; improved = true; }
        else [order[i], order[j]] = [order[j]!, order[i]!];
      }
    }
  }
  if (current.km - best.km < MIN_SAVING_KM) return null;
  const changes = order.flatMap((s, i) => (s.ref !== stops[i]!.ref ? [{ ref: s.ref, stopNo: stops[i]!.stopNo! }] : []));
  return { current, suggested: best, changes };
}

/** Fuel for a compare, not a bill: a 3-tonne lorry's diesel use and price per litre. */
export const FUEL = { litresPerKm: 0.15, rmPerLitre: 3.35 } as const;

/** Litres and ringgit for a distance. PURE. */
export const fuelOf = (km: number): { litres: number; rm: number } => {
  const litres = km * FUEL.litresPerKm;
  return { litres, rm: litres * FUEL.rmPerLitre };
};

/** What the lorry really did so far: the stops it reached, in the order it reached them, the time it got to each
 *  (Malaysia minutes after midnight), stops reached after their slot's end, and km over the same leg
 *  distances as the other columns over that real order (home -> each reached stop; no drive home yet). */
export type DrivenRun = { order: string[]; km: number; atMin: Map<string, number>; lateRefs: Set<string> };

/** The driven run from each stop's arrival time (`at`, ISO; null = not reached yet). Null when no stop is reached. PURE. */
export function drivenRun(home: MapLatLng, stops: ReadonlyArray<MapLatLng & { ref: string; timeRange: string | null; at: string | null }>, legKm: LegKm): DrivenRun | null {
  const reached = stops.filter((s) => s.at && !Number.isNaN(Date.parse(s.at))).sort((a, b) => Date.parse(a.at!) - Date.parse(b.at!));
  if (reached.length === 0) return null;
  const atMin = new Map<string, number>();
  const lateRefs = new Set<string>();
  let from: MapLatLng = home;
  let dist = 0;
  for (const s of reached) {
    dist += legKm(from, s);
    const t = new Date(Date.parse(s.at!) + 8 * 3_600_000);
    const min = t.getUTCHours() * 60 + t.getUTCMinutes();
    atMin.set(s.ref, min);
    const end = windowEndMinutes(s.timeRange);
    if (end != null && min > end) lateRefs.add(s.ref);
    from = s;
  }
  return { order: reached.map((s) => s.ref), km: dist, atMin, lateRefs };
}
