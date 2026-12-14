import { COMPUTE_ROUTE_MATRIX, COMPUTE_ROUTES, DRIVE_NO_TRAFFIC, latLng, postRoutes, seconds } from './google-routes';

const ROUTE_FIELDS = 'routes.optimizedIntermediateWaypointIndex,routes.legs.distanceMeters,routes.legs.duration';
const MATRIX_FIELDS = 'originIndex,destinationIndex,status,condition,distanceMeters,duration';
const MAX_MATRIX_POINTS = 25;
const MAX_INTERMEDIATES = 25;

export interface RouteStop {
  ref: string;
  address: string;
}

export interface OptimizedStop {
  ref: string;
  address: string;
  order: number;
  legDistanceMetres: number;
  legDurationSeconds: number;
  etaSecondsFromDepart: number;
}

export interface RouteResult {
  configured: boolean;
  ok: boolean;
  reason?: string;
  stops: OptimizedStop[];
  totalDistanceMetres: number;
  totalDurationSeconds: number;
}

const NOT_CONFIGURED: RouteResult = {
  configured: false, ok: false, reason: 'GOOGLE_MAPS_API_KEY not set — routing disabled',
  stops: [], totalDistanceMetres: 0, totalDurationSeconds: 0,
};

function optimizeRequest(originAddress: string, stops: RouteStop[], roundTrip: boolean) {
  const destination = roundTrip ? originAddress : (stops[stops.length - 1]?.address ?? originAddress);
  const intermediates = (roundTrip ? stops : stops.slice(0, -1)).map((s) => ({ address: s.address }));
  return {
    origin: { address: originAddress },
    destination: { address: destination },
    ...(intermediates.length ? { intermediates, optimizeWaypointOrder: true } : {}),
    ...DRIVE_NO_TRAFFIC,
  };
}

interface DirectionsBody {
  routes?: Array<{
    optimizedIntermediateWaypointIndex?: number[];
    legs?: Array<{ distanceMeters?: number; duration?: string }>;
  }>;
}

/**
 * Turn a computeRoutes response into the optimised stop order + ETAs. PURE.
 * An empty response means Google found no route.
 *
 * `optimizedIntermediateWaypointIndex` indexes into the ORIGINAL waypoints array (the stops, minus
 * the destination on a one-way trip). `legs` are origin→wp1→…→destination in the
 * OPTIMISED order, so leg i (0-based) arrives at the i-th optimised stop.
 */
export function parseOptimizedRoute(
  body: DirectionsBody,
  stops: RouteStop[],
  roundTrip = true,
): RouteResult {
  if (!body.routes?.length) {
    return { configured: true, ok: false, reason: 'Directions status ZERO_RESULTS',
      stops: [], totalDistanceMetres: 0, totalDurationSeconds: 0 };
  }
  const route = body.routes[0];
  const legs = route.legs ?? [];

  const waypointStops = roundTrip ? stops : stops.slice(0, -1);
  const order = route.optimizedIntermediateWaypointIndex ?? waypointStops.map((_, i) => i);

  const sequenced: RouteStop[] = order.map((i) => waypointStops[i]).filter(Boolean);
  if (!roundTrip && stops.length) sequenced.push(stops[stops.length - 1]);

  const optimized: OptimizedStop[] = [];
  let cumSeconds = 0;
  let totalDistance = 0;
  let totalDuration = 0;
  sequenced.forEach((s, idx) => {
    const leg = legs[idx];
    const dist = leg?.distanceMeters ?? 0;
    const dur = seconds(leg?.duration);
    cumSeconds += dur;
    totalDistance += dist;
    totalDuration += dur;
    optimized.push({
      ref: s.ref, address: s.address, order: idx + 1,
      legDistanceMetres: dist, legDurationSeconds: dur, etaSecondsFromDepart: cumSeconds,
    });
  });
  if (roundTrip && legs.length > sequenced.length) {
    const back = legs[legs.length - 1];
    totalDistance += back?.distanceMeters ?? 0;
    totalDuration += seconds(back?.duration);
  }

  return { configured: true, ok: true, stops: optimized,
    totalDistanceMetres: totalDistance, totalDurationSeconds: totalDuration };
}


export interface LatLngPoint {
  lat: number;
  lng: number;
}

export interface MatrixResult {
  configured: boolean;
  ok: boolean;
  reason?: string;
  durationSeconds: number[][];
  distanceMetres: number[][];
}

const NOT_CONFIGURED_MATRIX: MatrixResult = {
  configured: false, ok: false,
  reason: 'GOOGLE_MAPS_API_KEY not set — travel matrix disabled',
  durationSeconds: [], distanceMetres: [],
};

function matrixRequest(points: LatLngPoint[]) {
  const waypoints = points.map((p) => ({ waypoint: latLng(p) }));
  return { origins: waypoints, destinations: waypoints, ...DRIVE_NO_TRAFFIC };
}

interface MatrixElement {
  originIndex?: number;
  destinationIndex?: number;
  status?: { code?: number };
  condition?: string;
  distanceMeters?: number;
  duration?: string;
}

/**
 * Parse a computeRouteMatrix response (a list of elements, any order) into
 * duration/distance matrices. PURE. An element with no route or an error status
 * becomes a 0 rather than a throw — the sequencer treats a 0 leg as "unknown,
 * effectively adjacent", which degrades that leg's ETA but never crashes the
 * proposal. The diagonal is 0.
 */
export function parseDistanceMatrix(body: unknown, n: number): MatrixResult {
  if (!Array.isArray(body)) {
    return { configured: true, ok: false, reason: 'Distance Matrix status unknown',
      durationSeconds: [], distanceMetres: [] };
  }
  const durationSeconds = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const distanceMetres = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const elements: MatrixElement[] = body;
  for (const el of elements) {
    const i = el.originIndex ?? 0;
    const j = el.destinationIndex ?? 0;
    if (i === j || i >= n || j >= n || el.condition !== 'ROUTE_EXISTS' || el.status?.code) continue;
    durationSeconds[i]![j] = seconds(el.duration);
    distanceMetres[i]![j] = el.distanceMeters ?? 0;
  }
  return { configured: true, ok: true, durationSeconds, distanceMetres };
}

/**
 * Fetch the travel matrix for a set of points. The fetch wrapper: gated off
 * without a key, and never throws — a failure returns ok:false and the caller
 * falls back to the input order with no ETAs.
 */
export async function travelTimeMatrix(
  env: { GOOGLE_MAPS_API_KEY?: string },
  points: LatLngPoint[],
): Promise<MatrixResult> {
  const apiKey = env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) return NOT_CONFIGURED_MATRIX;
  if (points.length < 2) {
    return { configured: true, ok: false, reason: 'need at least a depot + one stop',
      durationSeconds: [], distanceMetres: [] };
  }
  if (points.length > MAX_MATRIX_POINTS) {
    return { configured: true, ok: false, reason: `more than ${MAX_MATRIX_POINTS} points for one travel matrix`,
      durationSeconds: [], distanceMetres: [] };
  }
  try {
    const resp = await postRoutes(COMPUTE_ROUTE_MATRIX, apiKey, MATRIX_FIELDS, matrixRequest(points));
    if (!resp.ok) {
      return { configured: true, ok: false, reason: `Distance Matrix HTTP ${resp.status}`,
        durationSeconds: [], distanceMetres: [] };
    }
    return parseDistanceMatrix(await resp.json(), points.length);
  } catch (e) {
    return { configured: true, ok: false, reason: `matrix failed: ${String((e as Error)?.message ?? e).slice(0, 120)}`,
      durationSeconds: [], distanceMetres: [] };
  }
}

/**
 * Optimise a trip's stops. The fetch wrapper: gated off without a key, and never
 * throws — a routing failure falls back to the manual order at the caller.
 */
export async function optimizeRoute(
  env: { GOOGLE_MAPS_API_KEY?: string },
  input: { originAddress: string; stops: RouteStop[]; roundTrip?: boolean },
): Promise<RouteResult> {
  const apiKey = env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) return NOT_CONFIGURED;
  const stops = input.stops.filter((s) => (s.address ?? '').trim() !== '');
  if (stops.length === 0) {
    return { configured: true, ok: false, reason: 'no stops with an address',
      stops: [], totalDistanceMetres: 0, totalDurationSeconds: 0 };
  }
  const roundTrip = input.roundTrip ?? true;
  if ((roundTrip ? stops.length : stops.length - 1) > MAX_INTERMEDIATES) {
    return { configured: true, ok: false, reason: `more than ${MAX_INTERMEDIATES} stops to optimise`,
      stops: [], totalDistanceMetres: 0, totalDurationSeconds: 0 };
  }
  try {
    const resp = await postRoutes(COMPUTE_ROUTES, apiKey, ROUTE_FIELDS, optimizeRequest(input.originAddress, stops, roundTrip));
    if (!resp.ok) {
      return { configured: true, ok: false, reason: `Directions HTTP ${resp.status}`,
        stops: [], totalDistanceMetres: 0, totalDurationSeconds: 0 };
    }
    return parseOptimizedRoute((await resp.json()) as DirectionsBody, stops, roundTrip);
  } catch (e) {
    return { configured: true, ok: false, reason: `routing failed: ${String((e as Error)?.message ?? e).slice(0, 120)}`,
      stops: [], totalDistanceMetres: 0, totalDurationSeconds: 0 };
  }
}
