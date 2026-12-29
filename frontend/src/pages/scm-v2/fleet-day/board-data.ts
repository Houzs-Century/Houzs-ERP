import type { PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';
import { windowEndMinutes } from '../../../vendor/scm/lib/delivery-stop-status';
import { routeColorAt } from '../../../vendor/scm/lib/fleet-colors';
import { mergeSameSpotStops, type MapRoute, type MapRouteStop, type MapLatLng } from '../../../vendor/scm/lib/delivery-map-model';
import { condenseWindow } from '../../../vendor/scm/lib/fleet-day-cards';
import { platekey, type FleetDocRow, type LorryRun } from '../../../../../shared/src/lib/fleet-day/lorry-cards';

export {
  platekey, toFleetDocRow, buildRuns, buildLorryCards,
} from '../../../../../shared/src/lib/fleet-day/lorry-cards';
export { latestLiveDoId } from '../../../../../shared/src/lib/fleet-day/row-target';
export type { DayClock, FleetDocRow, LorryRun, LorryMaster } from '../../../../../shared/src/lib/fleet-day/lorry-cards';

/** An ISO instant as a Malaysian-time clock "8:42 AM" (null-safe). Time only —
 *  the board is always one known day. */
export function clockMY(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  const d = new Date(t + 8 * 3600_000);
  let h = d.getUTCHours();
  const m = d.getUTCMinutes();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = ((h + 11) % 12) + 1;
  return `${h}:${String(m).padStart(2, '0')} ${ap}`;
}

/** "HH:MM" (Malaysian clock) for an ISO instant — for a <input type="time">.
 *  "" when absent/unparseable. */
export function isoToMytTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const d = new Date(t + 8 * 3600_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** Combine the board day (YYYY-MM-DD) + a "HH:MM" into an ISO instant at
 *  Malaysian time (UTC+8). "" time clears the stamp (null). */
export function mytTimeToIso(day: string, time: string): string | null {
  if (!time) return null;
  return `${day}T${time}:00+08:00`;
}

/** The earliest moment any drop on a run went "on the way" (the DO departure
 *  stamp) — the actual-departure fallback when the trip has no clock-in yet.
 *  null when nothing has departed. */
export function actualDepartOf(docs: ReadonlyArray<{ order: PlanningOrder }>): string | null {
  let best: number | null = null;
  for (const d of docs) {
    const iso = d.order.departure_at;
    if (!iso) continue;
    const t = Date.parse(iso);
    if (Number.isNaN(t)) continue;
    if (best == null || t < best) best = t;
  }
  return best == null ? null : new Date(best).toISOString();
}

const minutesBetween = (from: string | null, to: string | null): number | null => {
  if (!from || !to) return null;
  const m = Math.round((Date.parse(to) - Date.parse(from)) / 60_000);
  return Number.isFinite(m) && m >= 0 ? m : null;
};

/** Each finished stop on one run: time on the road to it (from the stop before it was
 *  completed, or from setting off for the first) and time on site (arrived to completed).
 *  Owner 2026-11-07: "on the way to arrived, and arrived to complete". */
export function stopTimes(docs: readonly FleetDocRow[]): Map<string, { roadMin: number | null; siteMin: number | null }> {
  const done = docs.filter((d) => d.deliveredAt).sort((a, b) => (a.arrivedAt ?? a.deliveredAt ?? '').localeCompare(b.arrivedAt ?? b.deliveredAt ?? ''));
  const out = new Map<string, { roadMin: number | null; siteMin: number | null }>();
  let prevDone: string | null = null;
  for (const d of done) {
    const start = prevDone && (!d.departedAt || prevDone > d.departedAt) ? prevDone : d.departedAt;
    out.set(d.key, { roadMin: minutesBetween(start, d.arrivedAt), siteMin: minutesBetween(d.arrivedAt, d.deliveredAt) });
    prevDone = d.deliveredAt;
  }
  return out;
}

/** "1 h 05 min" / "25 min". */
export const fmtMinutes = (m: number): string => (m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`);

export type StopArrival = { estimate: string | null; actual: string | null; late: boolean };

/** Estimated vs actual arrival per stop for the map's hover card. Open stop: its live ETA. Reached stop: when it got there
 *  (arrival, else delivery) against the end of its promised slot. A delivered stop's old estimate is not kept. PURE. */
export function stopArrivals(
  etas: ReadonlyMap<string, { at: Date; lateMin: number | null }>,
  docs: ReadonlyArray<Pick<FleetDocRow, 'soDocNo' | 'arrivedAt' | 'deliveredAt'>>,
  windows: ReadonlyMap<string, string | null>,
): Map<string, StopArrival> {
  const out = new Map<string, StopArrival>();
  for (const [ref, e] of etas) {
    const late = e.lateMin != null && e.lateMin > 0;
    out.set(ref, { estimate: `${clockMY(e.at.toISOString())}${late ? ` · ${fmtMinutes(e.lateMin!)} after slot` : ''}`, actual: null, late });
  }
  for (const d of docs) {
    const at = d.arrivedAt ?? d.deliveredAt;
    if (!at) continue;
    const end = windowEndMinutes(windows.get(d.soDocNo));
    const myt = new Date(Date.parse(at) + 8 * 3600_000);
    const lateMin = end == null ? null : myt.getUTCHours() * 60 + myt.getUTCMinutes() - end;
    const verdict = lateMin == null ? '' : lateMin > 0 ? ` · ${fmtMinutes(lateMin)} after slot` : ' · on time';
    out.set(d.soDocNo, { estimate: null, actual: `${d.arrivedAt ? 'Arrived' : 'Delivered'} ${clockMY(at)}${verdict}`, late: lateMin != null && lateMin > 0 });
  }
  return out;
}

/** Map colours for the lorries with no trip that day. They start after the day's
 *  trip colours, so a trip-less lorry never wears a trip's colour (HC-0050, owner
 *  2026-12-08: VNB9058 and VRH9058 were both purple). PURE. */
export function noTripLorryColors(runs: readonly Pick<LorryRun, 'plate' | 'trip'>[], tripCount: number): Map<string, string> {
  return new Map(runs.filter((r) => !r.trip).map((r, i) => [platekey(r.plate), routeColorAt(tripCount + i)]));
}

/** A drop the board could not put on the map: its code line + why, so the panel
 *  shows "N of M stops couldn't be located" instead of silently dropping it. */
export type UnlocatedStop = { ref: string; label: string; reason: string };

/** The lorry cards -> per-lorry map routes (one coloured, numbered polyline per
 *  lorry), in the SAME delivery-time order the cards show (run.docs is already
 *  sorted). EVERY stop of every job type — SO drop, service-case leg, setup /
 *  dismantle, supplier pickup, transfer, lorry service — is numbered by its
 *  place in the run (owner 2026-11-18), so the card and the pin carry the same
 *  number; `noByRef` holds it for the card. A stop with a point becomes a pin
 *  (`approxRefs` = pinned at its postcode area); one without joins `unlocated`
 *  with the server's reason (surfaced, never dropped) and keeps its number. A
 *  lorry with no drops has no route. `allRefs` keeps EVERY drop so the by-lorry
 *  focus still filters the board to the whole run. PURE. */
export function buildLorryRoutes(
  runs: readonly LorryRun[],
  pointByRef: ReadonlyMap<string, MapLatLng>,
  approxRefs: ReadonlySet<string>,
  reasonByRef: ReadonlyMap<string, string>,
  depot: MapLatLng | null,
  homeOf: (plateKey: string) => MapLatLng | null,
  colorForPlate: (plateKey: string) => string,
): { routes: MapRoute[]; unlocated: UnlocatedStop[]; noByRef: Map<string, number> } {
  const routes: MapRoute[] = [];
  const unlocated: UnlocatedStop[] = [];
  const noByRef = new Map<string, number>();
  for (const run of runs) {
    if (run.docs.length === 0) continue;
    const key = platekey(run.plate);
    const stops: MapRouteStop[] = [];
    run.docs.forEach((d, idx) => {
      const order = idx + 1;
      noByRef.set(d.soDocNo, order);
      const pt = pointByRef.get(d.soDocNo);
      const label = d.customer || d.codeLine || d.soDocNo;
      if (!pt) {
        unlocated.push({
          ref: d.soDocNo,
          label: d.codeLine || d.soDocNo,
          reason: reasonByRef.get(d.soDocNo) ?? 'Address could not be located',
        });
        return;
      }
      stops.push({
        ref: d.soDocNo,
        lat: pt.lat,
        lng: pt.lng,
        order,
        label,
        windowLabel: condenseWindow(d.slotLabel) || null,
        approximate: approxRefs.has(d.soDocNo),
      });
    });
    routes.push({
      id: key,
      color: colorForPlate(key),
      title: run.plate,
      crewLabel: run.driverName,
      depot: homeOf(key) ?? depot,
      stops: mergeSameSpotStops(stops),
      allRefs: run.docs.map((d) => d.soDocNo),
      delivered: run.rollup.delivered,
      total: run.rollup.drops,
    });
  }
  return { routes, unlocated, noByRef };
}

export type StatusFilter = 'ALL' | 'scheduled' | 'active' | 'done' | 'overdue';
export type SlotFilter = 'ALL' | 'AM' | 'PM';

export type FleetFilters = {
  region: string;
  status: StatusFilter;
  salespersonId: string;
  slot: SlotFilter;
  lateOnly: boolean;
  query: string;
};

export const EMPTY_FILTERS: FleetFilters = {
  region: 'ALL', status: 'ALL', salespersonId: 'ALL', slot: 'ALL', lateOnly: false, query: '',
};

export function filtersActive(f: FleetFilters): boolean {
  return f.region !== 'ALL' || f.status !== 'ALL' || f.salespersonId !== 'ALL'
    || f.slot !== 'ALL' || f.lateOnly || f.query.trim() !== '';
}

/** Does a query hit this drop? name / SO / DO / Ref (substring, case-insensitive)
 *  or a run of >=3 phone digits. A query under 2 chars matches everything. */
export function searchMatch(d: FleetDocRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return true;
  const digits = q.replace(/\D/g, '');
  const phoneDigits = (d.phone ?? '').replace(/\D/g, '');
  if (digits.length >= 3 && phoneDigits.includes(digits)) return true;
  return [d.customer, d.soDocNo, d.doNumber, d.ref, d.codeLine].some(
    (v) => (v ?? '').toLowerCase().includes(q),
  );
}

/** Apply the filter row to a set of drops. `region` matches the order's primary
 *  or leg buckets. */
export function applyFilters(docs: readonly FleetDocRow[], f: FleetFilters): FleetDocRow[] {
  return docs.filter((d) => {
    if (f.region !== 'ALL' && !d.order.regions.includes(f.region)) return false;
    if (f.status !== 'ALL' && d.status !== f.status) return false;
    if (f.lateOnly && !d.late) return false;
    if (f.salespersonId !== 'ALL' && d.salespersonId !== f.salespersonId) return false;
    if (f.slot !== 'ALL' && d.slotKind !== f.slot) return false;
    if (!searchMatch(d, f.query)) return false;
    return true;
  });
}
