// Each lorry's day by road (owner 2026-11-08): home -> stops in order -> home, distance
// and driving time from Google. The SERVER works the runs out (scm/lib/lorry-day-runs.ts,
// nightly and when Last Mile opens a day); every page only reads its figures.
import { useQueries, useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { authedFetch } from './authed-fetch';
import type { MapLatLng } from './delivery-map-model';
import type { LegKm } from './route-suggest';

/** One stop's drive from the stop before (the first from home); `ref` null is the drive home. */
export type RoadLeg = { ref: string | null; distanceM: number; durationS: number };
export type RoadFigure = { lorryId: string; date: string; distanceM: number; durationS: number; stopCount: number; polyline: string | null; legs: RoadLeg[] | null };

/** "86.4 km" — one decimal under 100 km, whole above. PURE. */
export const fmtKm = (m: number): string => { const km = m / 1000; return `${km < 100 ? km.toFixed(1) : Math.round(km).toLocaleString()} km`; };
/** "3 h 10 min" / "45 min". PURE. */
export const fmtDrive = (s: number): string => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min` : `${m} min`; };
/** Last Mile: the server works the day's runs out now (Google only for a run that
 *  changed) and returns every lorry's figure, by lorry id. */
export function useRoadDay(date: string) {
  return useQuery({
    queryKey: ['lorry-route', 'day', date],
    queryFn: () => authedFetch<{ routes: RoadFigure[] }>('/lorry-routes/day', { method: 'POST', body: JSON.stringify({ date }) })
      .then((x) => new Map(x.routes.map((r) => [r.lorryId, r]))),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** The kept figures for a period (Lorry Capacity, Fleet Health). */
export function useRoadFigures(from: string, to: string, lorryId: string | null) {
  return useQuery({
    queryKey: ['lorry-route', 'range', from, to, lorryId],
    queryFn: () => authedFetch<{ routes: RoadFigure[] }>(`/lorry-routes?from=${from}&to=${to}${lorryId ? `&lorryId=${lorryId}` : ''}`).then((x) => x.routes),
    staleTime: 60_000,
  });
}

/** Per-lorry totals over the figures. PURE. */
export function roadTotalsByLorry(rows: readonly RoadFigure[]): Map<string, { distanceM: number; durationS: number; days: number }> {
  const out = new Map<string, { distanceM: number; durationS: number; days: number }>();
  for (const r of rows) {
    const t = out.get(r.lorryId) ?? { distanceM: 0, durationS: 0, days: 0 };
    t.distanceM += r.distanceM; t.durationS += r.durationS; t.days += 1;
    out.set(r.lorryId, t);
  }
  return out;
}

/** "12.0 km · 18 min" for each order on the day's runs, by sales order number. PURE. */
export function legLabelsByRef(figs: Iterable<RoadFigure>): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of figs) for (const l of f.legs ?? []) if (l.ref) out.set(l.ref, `${fmtKm(l.distanceM)} · ${fmtDrive(l.durationS)}`);
  return out;
}

/** Google's encoded polyline (the kept run's road) -> points; same decoder as the server's
 *  `scm/lib/gps-road-track.ts`. PURE. */
export function decodePolyline(encoded: string): Array<{ lat: number; lng: number }> {
  const out: Array<{ lat: number; lng: number }> = [];
  let i = 0, lat = 0, lng = 0;
  const next = () => {
    let shift = 0, result = 0, b: number;
    do {
      b = encoded.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && i < encoded.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < encoded.length) {
    lat += next();
    lng += next();
    out.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return out;
}

/** One lorry-day, Google against what really happened (server: scm/lib/lorry-day-stats.ts).
 *  `driveS` and `googleTimedS` cover the same timed stops, so they compare like for like. */
export type RoadDayStat = {
  date: string; lorryId: string;
  googleM: number; googleS: number; gpsKm: number | null;
  stops: number; timedStops: number; driveS: number; googleTimedS: number;
  onSiteS: number; onSiteStops: number;
};
export type OnSiteRow = { buildingType: string; lorryId: string; stops: number; onSiteS: number };

export function useRoadDaily(from: string, to: string) {
  return useQuery({
    queryKey: ['lorry-route', 'daily', from, to],
    queryFn: () => authedFetch<{ days: RoadDayStat[]; onSite: OnSiteRow[] }>(`/lorry-routes/daily?from=${from}&to=${to}`),
    staleTime: 60_000,
  });
}

/** One stop of a lorry-day in run order: Google's leg into it, its delivery window and the crew's taps. */
export type DayStop = { ref: string; googleS: number; timeRange: string | null; departedAt: string | null; arrivedAt: string | null; deliveredAt: string | null };

/** Read only while the Plan vs actual card is mounted: no polling, egress stays flat. */
export function useDayStops(date: string, lorryId: string) {
  return useQuery({
    queryKey: ['lorry-route', 'day-stops', date, lorryId],
    queryFn: () => authedFetch<{ stops: DayStop[] }>(`/lorry-routes/day-stops?date=${date}&lorryId=${lorryId}`),
    staleTime: 60_000,
  });
}

/** "+12%" / "-8%" against the Google figure; null when there is nothing to compare. PURE. */
export function diffPct(actual: number | null, google: number): string | null {
  if (actual == null || google <= 0) return null;
  const p = Math.round(((actual - google) / google) * 100);
  return `${p > 0 ? '+' : ''}${p}%`;
}

/** Per-lorry totals of the daily figures. GPS km stays null for a lorry with no GPS day. PURE. */
export function dailyTotalsByLorry(days: readonly RoadDayStat[]): Map<string, { gpsKm: number | null; driveS: number; googleTimedS: number; timedStops: number }> {
  const out = new Map<string, { gpsKm: number | null; driveS: number; googleTimedS: number; timedStops: number }>();
  for (const d of days) {
    const t = out.get(d.lorryId) ?? { gpsKm: null, driveS: 0, googleTimedS: 0, timedStops: 0 };
    if (d.gpsKm != null) t.gpsKm = (t.gpsKm ?? 0) + d.gpsKm;
    t.driveS += d.driveS; t.googleTimedS += d.googleTimedS; t.timedStops += d.timedStops;
    out.set(d.lorryId, t);
  }
  return out;
}

/** Each path by road (owner 2026-12-11), by its pathKey; null = Google could not route it.
 *  The server keeps every path in the edge cache, so an unchanged line costs nothing. */
export function useRoadPaths(paths: ReadonlyArray<{ key: string; points: ReadonlyArray<{ lat: number; lng: number }> }>): ReadonlyMap<string, Array<{ lat: number; lng: number }> | null> {
  const results = useQueries({
    queries: paths.map((p) => ({
      queryKey: ['lorry-route', 'path', p.key],
      queryFn: () => authedFetch<{ polyline: string | null }>('/lorry-routes/path', { method: 'POST', body: JSON.stringify({ points: p.points.map(({ lat, lng }) => ({ lat, lng })) }) })
        .then((x) => (x.polyline ? decodePolyline(x.polyline) : null)),
      staleTime: Infinity,
      gcTime: 60 * 60_000,
      retry: 1,
    })),
  });
  const sig = results.map((r) => (r.isSuccess ? 1 : 0)).join('');
  // eslint-disable-next-line react-hooks/exhaustive-deps -- results is a new array every render; sig changes when any path arrives
  return useMemo(() => new Map(paths.flatMap((p, i) => (results[i]?.isSuccess ? [[p.key, results[i]!.data ?? null] as const] : []))), [paths, sig]);
}

const placeOf = (p: MapLatLng) => `${p.lat},${p.lng}`;

const MAX_LEG_POINTS = 10;

/** The different places among the points, in one fixed order, so the same stops in a new run order are the same ask. PURE. */
export const legPlaces = (points: readonly MapLatLng[]): MapLatLng[] =>
  [...new Map(points.map((p) => [placeOf(p), { lat: p.lat, lng: p.lng }] as const))].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, p]) => p);

type RoadLegsReply = { metres: number[][] | null; reason: string | null };

function legKmFrom(places: readonly MapLatLng[], metres: ReadonlyArray<readonly number[]>): LegKm {
  const at = new Map(places.map((p, i) => [placeOf(p), i] as const));
  return (a, b) => metres[at.get(placeOf(a))!]![at.get(placeOf(b))!]! / 1000;
}

/** Road km between the places of each set, by its key: a string = why there is no road figure (too many places,
 *  free Google limit reached, or an error);
 *  no entry = still asking. The server keeps every pair, so stops it has seen cost nothing. */
export function useRoadLegs(sets: ReadonlyArray<{ key: string; places: readonly MapLatLng[] }>): ReadonlyMap<string, LegKm | string> {
  const results = useQueries({
    queries: sets.map((s) => ({
      queryKey: ['lorry-route', 'legs', s.places.map(placeOf).join('|')],
      queryFn: () => (s.places.length > MAX_LEG_POINTS
        ? Promise.resolve({ metres: null, reason: `more than ${MAX_LEG_POINTS} places on this run` })
        : authedFetch<RoadLegsReply>('/lorry-routes/legs', { method: 'POST', body: JSON.stringify({ points: s.places }) })),
      staleTime: (q: { state: { data?: RoadLegsReply } }) => (q.state.data?.metres ? Infinity : 5 * 60_000),
      gcTime: 60 * 60_000,
      retry: 1,
    })),
  });
  const sig = results.map((r) => (r.isPending ? 0 : r.data?.metres ? 1 : r.data?.reason ?? 2)).join('|');
  return useMemo(
    () => new Map(sets.flatMap((s, i) => { const r = results[i]; return r.isPending ? [] : [[s.key, r.data?.metres ? legKmFrom(s.places, r.data.metres) : r.data?.reason ?? 'the road distance could not be read'] as const]; })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- results is a new array every render; sig changes when any table arrives
    [sets, sig],
  );
}
