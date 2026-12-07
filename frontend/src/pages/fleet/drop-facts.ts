import { haversineMeters } from "../../vendor/shared/hr-attendance";

type At = { lat: number | null; lng: number | null };
type Fix = { lat: number; lng: number; recorded_at: string };

/** A POD more than this far from the stop's address is flagged. */
export const FAR_FROM_ADDRESS_M = 1000;
/** A fix this close to the drop counts as the lorry being on site. */
export const ON_SITE_RADIUS_M = 300;

/** Metres from the POD to the planned stop's address; null when either has no GPS. PURE. */
export function metresFromAddress(drop: At, stop: At | null): number | null {
  if (drop.lat == null || drop.lng == null || stop?.lat == null || stop.lng == null) return null;
  return Math.round(haversineMeters(drop.lat, drop.lng, stop.lat, stop.lng));
}

/** Minutes the lorry stayed near the drop: the unbroken run of fixes within ON_SITE_RADIUS_M around
 *  the fix nearest in time to the POD. null when no fix is near. 5-min fixes, so it is to about 5 min. PURE. */
export function minutesOnSite(drop: At & { at: string }, fixes: Fix[]): number | null {
  if (drop.lat == null || drop.lng == null) return null;
  const { lat, lng } = drop;
  const near = fixes.map((f) => haversineMeters(lat, lng, f.lat, f.lng) <= ON_SITE_RADIUS_M);
  const t = Date.parse(drop.at);
  let best = -1;
  for (let i = 0; i < fixes.length; i++) {
    if (near[i] && (best < 0 || Math.abs(Date.parse(fixes[i]!.recorded_at) - t) < Math.abs(Date.parse(fixes[best]!.recorded_at) - t))) best = i;
  }
  if (best < 0) return null;
  let a = best;
  let b = best;
  while (a > 0 && near[a - 1]) a--;
  while (b < fixes.length - 1 && near[b + 1]) b++;
  return Math.round((Date.parse(fixes[b]!.recorded_at) - Date.parse(fixes[a]!.recorded_at)) / 60_000);
}

/** A fix this close to where the lorry first stopped is still the same stop (YH, 2026-12-04). */
export const STOP_RADIUS_M = 150;
/** No new fix for longer than this while parked = the tracker went quiet, not a drive (YH, 2026-12-04). */
export const QUIET_GAP_MS = 10 * 60_000;

type StopFix = Fix & { ignition: boolean | null; street: string | null };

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

/** A day's stops from its tracker fixes in time order: 2+ fixes in a row within STOP_RADIUS_M of the first,
 *  or 1+ followed by a gap over QUIET_GAP_MS. Engine-off time sums the intervals that start on an ignition-off fix. PURE. */
export function stopsFromFixes(fixes: StopFix[]): LorryStop[] {
  const t = (k: number) => Date.parse(fixes[k]!.recorded_at);
  const stops: LorryStop[] = [];
  for (let i = 0; i < fixes.length;) {
    const a = fixes[i]!;
    let j = i;
    while (j + 1 < fixes.length && haversineMeters(a.lat, a.lng, fixes[j + 1]!.lat, fixes[j + 1]!.lng) <= STOP_RADIUS_M) j++;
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
