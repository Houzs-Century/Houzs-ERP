/* Where a lorry stood still, from its tracker fixes. Shared so the lorry page
   (browser, one lorry's day) and /lorries/positions/latest (server, every lorry
   today) find the same stops. */

/** A fix this close to where the lorry first stopped is still the same stop (YH, 2026-12-04). */
export const STOP_RADIUS_M = 150;
/** No new fix for longer than this while parked = the tracker went quiet, not a drive (YH, 2026-12-04). */
export const QUIET_GAP_MS = 10 * 60_000;

export type StopFix = { lat: number; lng: number; recorded_at: string; ignition: boolean | null; street: string | null };

/** Where the lorry stayed. `approx`: the tracker went quiet there, so `end` is the next fix's time. `engineOffMin`: null when no fix there carried ignition. */
export type LorryStop = {
  lat: number;
  lng: number;
  street: string | null;
  start: string;
  end: string;
  minutes: number;
  approx: boolean;
  engineOffMin: number | null;
};

export function metresBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2
    + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** A day's stops from its tracker fixes in time order: 2+ fixes in a row within STOP_RADIUS_M of the first,
 *  or 1+ followed by a gap over QUIET_GAP_MS. Engine-off time sums the intervals that start on an ignition-off fix. PURE. */
export function stopsFromFixes(fixes: StopFix[]): LorryStop[] {
  const t = (k: number) => Date.parse(fixes[k]!.recorded_at);
  const stops: LorryStop[] = [];
  for (let i = 0; i < fixes.length;) {
    const a = fixes[i]!;
    let j = i;
    while (j + 1 < fixes.length && metresBetween(a, fixes[j + 1]!) <= STOP_RADIUS_M) j++;
    const quiet = j + 1 < fixes.length && t(j + 1) - t(j) > QUIET_GAP_MS;
    if (j > i || quiet) {
      const last = quiet ? j + 1 : j;
      let off = 0;
      let known = false;
      for (let k = i; k <= j; k++) {
        if (fixes[k]!.ignition != null) known = true;
        if (k < last && fixes[k]!.ignition === false) off += t(k + 1) - t(k);
      }
      stops.push({
        lat: a.lat,
        lng: a.lng,
        street: fixes.slice(i, j + 1).find((f) => f.street)?.street ?? null,
        start: a.recorded_at,
        end: fixes[last]!.recorded_at,
        minutes: Math.round((t(last) - t(i)) / 60_000),
        approx: quiet,
        engineOffMin: known ? Math.round(off / 60_000) : null,
      });
    }
    i = j + 1;
  }
  return stops;
}
