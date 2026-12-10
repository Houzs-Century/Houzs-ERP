import type { MapLatLng, MapRoute } from './delivery-map-model';
import type { StopStatus } from './delivery-stop-status';
import { mytClock, windowEndMinutes } from './delivery-stop-status';
import { routeOfVehicle } from './last-mile-map-model';
import { TRACKER_FRESH_MS, type VehiclePosition } from './vehicle-positions';

/** Live ETA tuning, no paid map call: straight line x road factor at an average town speed, a flat stay per stop. */
export const LIVE_ETA = { roadFactor: 1.3, avgKmh: 35, siteMin: 30, movingKmh: 5 } as const;

export type StopEta = { at: Date; lateMin: number | null };

export type LiveCounts = { moving: number; onTime: number; atRisk: number };

/** Straight-line km between two points (haversine). PURE. */
export function km(a: MapLatLng, b: MapLatLng): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2
    + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lng - a.lng) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

const driveMs = (a: MapLatLng, b: MapLatLng) => ((km(a, b) * LIVE_ETA.roadFactor) / LIVE_ETA.avgKmh) * 3_600_000;

/** Fewest finished stops an on-site average needs, and the longest stay that counts (longer = a forgotten Completed tap). */
const SITE_AVG = { minStops: 3, maxMin: 240 } as const;

/** Average minutes on site (crew "arrived" to "completed") over the day's finished stops; the flat stay until
 *  enough stops have both taps. A 0-minute stay (both taps at once) tells nothing and is left out. PURE. */
export function avgSiteMin(siteMins: ReadonlyArray<number | null>): number {
  const ok = siteMins.filter((m): m is number => m != null && m > 0 && m <= SITE_AVG.maxMin);
  return ok.length >= SITE_AVG.minStops ? Math.round(ok.reduce((a, m) => a + m, 0) / ok.length) : LIVE_ETA.siteMin;
}

/** Each open stop's arrival time, chained from the lorry's fresh fix through its remaining stops in run order.
 *  Leg after the first: Google's planned drive time when the day's road figures have it, else the straight-line guess.
 *  siteMin = the stay at each stop before the next leg (`avgSiteMin`).
 *  lateMin = minutes past the promised window's end (0 or less = on time); null when the window has no readable end. */
export function liveEtaByRef(
  routes: readonly MapRoute[],
  vehicles: readonly VehiclePosition[],
  statusByRef: ReadonlyMap<string, StopStatus>,
  timeRangeByRef: ReadonlyMap<string, string | null>,
  legSecondsByRef: ReadonlyMap<string, number>,
  siteMin: number,
  now: Date,
): Map<string, StopEta> {
  const out = new Map<string, StopEta>();
  const dayStartMs = now.getTime() - mytClock(now).nowMinutes * 60_000;
  for (const v of vehicles) {
    if (now.getTime() - Date.parse(v.recordedAt) > TRACKER_FRESH_MS) continue;
    const route = routeOfVehicle(routes, v);
    if (!route) continue;
    const open = [...route.stops].sort((a, b) => a.order - b.order).filter((s) => statusByRef.get(s.ref) !== 'done');
    let t = now.getTime();
    let from: MapLatLng = v;
    open.forEach((s, i) => {
      const leg = i > 0 ? legSecondsByRef.get(s.ref) : undefined;
      t += leg != null ? leg * 1000 : driveMs(from, s);
      const end = windowEndMinutes(timeRangeByRef.get(s.ref));
      out.set(s.ref, { at: new Date(t), lateMin: end == null ? null : Math.round((t - dayStartMs) / 60_000 - end) });
      t += siteMin * 60_000;
      from = s;
    });
  }
  return out;
}

/** The map's top counts. Moving: fresh fix at walking pace or faster. On time / at risk: open stops with a live ETA,
 *  split on whether it lands after the promised window; a stop already past its window counts in Late, not here. */
export function liveCounts(
  vehicles: readonly VehiclePosition[],
  etas: ReadonlyMap<string, StopEta>,
  statusByRef: ReadonlyMap<string, StopStatus>,
  now: Date,
): LiveCounts {
  const moving = vehicles.filter((v) => now.getTime() - Date.parse(v.recordedAt) <= TRACKER_FRESH_MS && (v.speedKmh ?? 0) >= LIVE_ETA.movingKmh).length;
  let onTime = 0;
  let atRisk = 0;
  for (const [ref, e] of etas) {
    if (e.lateMin == null || statusByRef.get(ref) === 'overdue') continue;
    if (e.lateMin > 0) atRisk++;
    else onTime++;
  }
  return { moving, onTime, atRisk };
}
