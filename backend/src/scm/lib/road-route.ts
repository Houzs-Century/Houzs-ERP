// A lorry's day by road (owner 2026-11-08): from its home point, through its stops in
// the order they run, and back home. Google's Routes API gives the distance and driving
// time; the stops are NOT reordered here (the run's order is the office's decision).
// Gated on GOOGLE_MAPS_API_KEY like the rest of maps.ts: no key, no call.

import { COMPUTE_ROUTES, pathRequest, postRoutes, seconds } from './google-routes';

export type Point = { lat: number; lng: number };
export type RoadLeg = { distanceM: number; durationS: number };
/** `legs[i]` is the drive INTO stop i (from home, then from the stop before); the last leg is the drive home. */
export type RoadRoute = { ok: true; distanceM: number; durationS: number; polyline: string | null; legs: RoadLeg[] } | { ok: false; reason: string };

/** computeRoutes takes at most 25 intermediates in one request. */
export const MAX_STOPS = 25;
const FIELDS = 'routes.legs.distanceMeters,routes.legs.duration,routes.polyline.encodedPolyline';

const at = (p: Point) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;

/** The key a stored figure was worked out for: the home point and the stops in order. PURE. */
export const stopKey = (home: Point, stops: readonly Point[]): string => [home, ...stops].map(at).join('|');

/** The edge-cache key of a path: its points rounded to about 1 m. PURE. */
export const pathKey = (points: readonly Point[]): string => points.map((p) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|');

/** A path through `points` in order by road (owner 2026-12-11: every line on the Day map follows the roads). */
export async function roadPath(env: { GOOGLE_MAPS_API_KEY?: string }, points: readonly Point[]): Promise<RoadRoute> {
  if (!env.GOOGLE_MAPS_API_KEY) return { ok: false, reason: 'Google Maps is not set up' };
  if (points.length < 2) return { ok: false, reason: 'fewer than 2 points' };
  if (points.length > MAX_STOPS + 2) return { ok: false, reason: `more than ${MAX_STOPS + 2} points` };
  return drive(env.GOOGLE_MAPS_API_KEY, points);
}

async function drive(apiKey: string, points: readonly Point[]): Promise<RoadRoute> {
  try {
    const res = await postRoutes(COMPUTE_ROUTES, apiKey, FIELDS, pathRequest(points, false));
    if (!res.ok) return { ok: false, reason: `Directions HTTP ${res.status}` };
    return parseRoadRoute((await res.json()) as Body);
  } catch (e) {
    return { ok: false, reason: `routing failed: ${String((e as Error).message).slice(0, 120)}` };
  }
}

type Body = { routes?: Array<{ legs?: Array<{ distanceMeters?: number; duration?: string }>; polyline?: { encodedPolyline?: string } }> };

/** Add up every leg, the drive home included. An empty reply means Google found no route. PURE. */
export function parseRoadRoute(body: Body): RoadRoute {
  const route = body.routes?.[0];
  if (!route) return { ok: false, reason: 'Directions status ZERO_RESULTS' };
  const legs = (route.legs ?? []).map((l) => ({ distanceM: l.distanceMeters ?? 0, durationS: seconds(l.duration) }));
  return {
    ok: true,
    distanceM: legs.reduce((a, l) => a + l.distanceM, 0),
    durationS: legs.reduce((a, l) => a + l.durationS, 0),
    polyline: route.polyline?.encodedPolyline ?? null,
    legs,
  };
}

export async function roadRoute(env: { GOOGLE_MAPS_API_KEY?: string }, home: Point, stops: readonly Point[]): Promise<RoadRoute> {
  if (!env.GOOGLE_MAPS_API_KEY) return { ok: false, reason: 'Google Maps is not set up' };
  if (stops.length === 0) return { ok: false, reason: 'no stops' };
  if (stops.length > MAX_STOPS) return { ok: false, reason: `more than ${MAX_STOPS} stops` };
  return drive(env.GOOGLE_MAPS_API_KEY, [home, ...stops, home]);
}
