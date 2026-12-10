import { metresBetween, STOP_RADIUS_M, type LorryStop } from '../../../../../shared/src/vendor/scm/lib/gps-stops';
import type { MapRoute } from './delivery-map-model';
import { routeOfVehicle } from './last-mile-map-model';

/** The lorry must stay this long near a drop before the board suggests it arrived (5-min fixes: 3 in a row, or a quiet tracker). */
export const ARRIVAL_HINT_MIN = 10;

export type GpsArrival = { from: string; to: string; minutes: number };

/** Each drop the crew never tapped Arrived on, with the lorry's first stay today within STOP_RADIUS_M of its pin,
 *  ARRIVAL_HINT_MIN or longer, that began before the drop was completed. A hint for the office only: the crew's
 *  taps are the record and nothing here is saved. Approximate pins (postcode area) are skipped. PURE. */
export function gpsArrivalByRef(
  routes: readonly MapRoute[],
  trackers: ReadonlyArray<{ plate: string; stops: readonly LorryStop[] }>,
  taps: ReadonlyMap<string, { arrivedAt: string | null; deliveredAt: string | null }>,
): Map<string, GpsArrival> {
  const out = new Map<string, GpsArrival>();
  for (const t of trackers) {
    const route = routeOfVehicle(routes, { label: t.plate });
    if (!route) continue;
    for (const drop of route.stops) {
      const tap = taps.get(drop.ref);
      if (!tap || tap.arrivedAt || drop.approximate) continue;
      const doneAt = tap.deliveredAt ? Date.parse(tap.deliveredAt) : Infinity;
      const stay = t.stops.find((s) => s.minutes >= ARRIVAL_HINT_MIN && Date.parse(s.start) <= doneAt && metresBetween(s, drop) <= STOP_RADIUS_M);
      if (stay) out.set(drop.ref, { from: stay.start, to: stay.end, minutes: stay.minutes });
    }
  }
  return out;
}
