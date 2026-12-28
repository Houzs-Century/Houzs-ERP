import { routeLegsReserve, type RpcClient } from './api-quota';
import { GOOGLE_CACHE_DAYS } from './google-cache-expiry';
import { callRoutes, COMPUTE_ROUTE_MATRIX, DRIVE_NO_TRAFFIC, latLng } from './google-routes';
import { pathKey } from './road-route';

type Point = { lat: number; lng: number };

/** Kept legs by pair key: metres, null = no road between them, undefined = not kept. */
export type LegStore = { get: (key: string) => Promise<number | null | undefined>; put: (key: string, metres: number | null) => Promise<void> };

/** The pairs kept in KV for as long as Google's terms allow, so a pair is not billed twice in that window.
 *  A failed read or write is a miss, never an error. */
export const keptLegs = (kv: KVNamespace | undefined): LegStore => {
  const keyOf = (key: string) => `road-leg:v1:${key}`;
  return {
    get: async (key) => {
      try {
        return (await kv?.get<{ metres: number | null }>(keyOf(key), 'json'))?.metres;
      } catch { return undefined; }
    },
    put: async (key, metres) => {
      try {
        await kv?.put(keyOf(key), JSON.stringify({ metres }), { expirationTtl: GOOGLE_CACHE_DAYS * 86_400 });
      } catch { }
    },
  };
};

type RoadLegs = { ok: true; metres: number[][] } | { ok: false; reason: string };

const unanswered = (detail: string): RoadLegs => {
  console.warn(`[road-legs] ${detail}`);
  return { ok: false, reason: 'Google Maps did not answer' };
};

type Element = { originIndex?: number; destinationIndex?: number; status?: { code?: number }; condition?: string; distanceMeters?: number };

/** Road metres from every point to every other. Google is asked only for pairs the store does not have, after the
 *  free allowance has room for them. Never throws; anything short of a full set is ok:false, with a reason fit for
 *  the screen (Google's own error text goes to the log). */
export async function roadLegs(env: { GOOGLE_MAPS_API_KEY?: string }, points: readonly Point[], sb: RpcClient, store: LegStore): Promise<RoadLegs> {
  const apiKey = env.GOOGLE_MAPS_API_KEY;
  if (!apiKey) return { ok: false, reason: 'Google Maps is not set up' };
  const keys = points.map((p) => pathKey([p]));
  const pointOf = new Map(points.map((p, i) => [keys[i]!, p] as const));
  const places = [...pointOf.keys()];
  const legKey = (from: string, to: string) => `${from}|${to}`;

  const legs = new Map<string, number | null>();
  await Promise.all(places.flatMap((from) => places.map(async (to) => {
    const kept = await store.get(legKey(from, to));
    if (kept !== undefined) legs.set(legKey(from, to), kept);
  })));

  const asks = new Map<string, { from: string[]; to: string[] }>();
  for (const from of places) {
    const to = places.filter((p) => !legs.has(legKey(from, p)));
    if (to.length === 0) continue;
    const ask = asks.get(to.join());
    if (ask) ask.from.push(from);
    else asks.set(to.join(), { from: [from], to });
  }

  if (asks.size > 0) {
    const elements = [...asks.values()].reduce((n, a) => n + a.from.length * a.to.length, 0);
    if (!(await routeLegsReserve(sb, elements, new Date()))) return { ok: false, reason: 'road data paused: free Google limit reached' };
    const waypoints = (ps: string[]) => ps.map((p) => ({ waypoint: latLng(pointOf.get(p)!) }));
    const failed = await Promise.all([...asks.values()].map(async ({ from, to }) => {
      const reply = await callRoutes(COMPUTE_ROUTE_MATRIX, apiKey, 'originIndex,destinationIndex,status,condition,distanceMeters',
        { origins: waypoints(from), destinations: waypoints(to), ...DRIVE_NO_TRAFFIC });
      if (!reply.ok) return reply.reason;
      if (!Array.isArray(reply.body)) return 'Routes API: unreadable matrix reply';
      await Promise.all((reply.body as Element[]).map(async (el) => {
        const a = from[el.originIndex ?? 0]!, b = to[el.destinationIndex ?? 0]!;
        const key = legKey(a, b);
        const metres = el.status?.code ? undefined
          : el.condition === 'ROUTE_EXISTS' ? el.distanceMeters ?? (a === b ? 0 : undefined) : el.condition === 'ROUTE_NOT_FOUND' ? null : undefined;
        if (metres === undefined) return;
        legs.set(key, metres);
        await store.put(key, metres);
      }));
      return null;
    }));
    const reason = failed.find((r) => r != null);
    if (reason) return unanswered(reason);
  }

  const metres = keys.map((from) => keys.map((to) => legs.get(legKey(from, to))));
  if (metres.some((row) => row.includes(undefined))) return unanswered('Routes API: a pair is missing from the reply');
  if (metres.some((row) => row.includes(null))) return { ok: false, reason: 'no road between two of the stops' };
  return { ok: true, metres: metres as number[][] };
}
