/* /api/scm/lorry-routes: each lorry's day by road (owner 2026-11-08), worked out ONCE on
   the server (scm/lib/lorry-day-runs.ts) and read by every page.
   POST /day   works out the day's runs now and returns them (Last Mile opens a day with it;
               the nightly cron does the same for the days just gone, today and tomorrow). Google is asked
               only for a run that changed.
   GET  /      the kept figures for a date range, for Lorry Capacity, Fleet Health and the
               lorry record.
   POST /path  one path through given points by road, for the Day map's driven / to-go /
               back lines (owner 2026-12-11); kept in the edge cache by its points, so
               Google is asked once per new path.
   POST /legs  road metres between every two of the given points, for the shorter-route
               suggestion; each pair is kept in the edge cache, and Google is asked only
               for a new pair, inside the free matrix allowance.
   GET  /daily each lorry-day, Google against GPS and the crew's taps, and On-site time
               per building type (scm/lib/lorry-day-stats.ts), for Lorry Capacity.
   GET  /day-stops one lorry-day's stops in run order with Google's leg into each, the
               delivery window and the crew's taps, read when Lorry Capacity's Plan vs
               actual card opens.
   company-scope: the lorry fleet is one shared master across companies and a lorry's day
   is one physical run (see lorry-day-runs.ts), so the figures are the fleet's, read whole
   like GET /lorries. */
import { Hono } from 'hono';
import { z } from 'zod';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { computeDayRoutes } from '../lib/lorry-day-runs';
import { loadDayStats, loadDayStops } from '../lib/lorry-day-stats';
import { MAX_MATRIX_POINTS } from '../lib/maps';
import { roadLegs, type LegStore } from '../lib/road-legs';
import { MAX_STOPS, pathKey, roadPath } from '../lib/road-route';

export const lorryRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();
lorryRoutes.use('*', supabaseAuth);

const ISO = /^\d{4}-\d{2}-\d{2}$/;

const out = (r: Record<string, unknown>) => ({
  lorryId: String(r.lorry_id), date: String(r.route_date).slice(0, 10), distanceM: Number(r.distance_m), durationS: Number(r.duration_s),
  stopCount: Number(r.stop_count), polyline: (r.polyline as string | null) ?? null, computedAt: String(r.computed_at),
  legs: Array.isArray(r.legs) ? (r.legs as Array<{ ref: string | null; distanceM: number; durationS: number }>) : null,
});
const COLS = 'lorry_id, route_date, distance_m, duration_s, stop_count, polyline, legs, computed_at';

lorryRoutes.post('/day', async (c) => { // company-scope: the shared fleet's runs, see the header
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = z.object({ date: z.string().regex(ISO) }).safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const { date } = parsed.data;
  const sb = c.get('supabase');
  let outcomes;
  try { outcomes = await computeDayRoutes(sb, c.env, date); } catch (e) {
    return c.json({ error: 'route_failed', reason: String((e as Error).message) }, 500);
  }
  const { data, error } = await sb.from('lorry_day_routes').select(COLS).eq('route_date', date);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  return c.json({ date, routes: (data as Array<Record<string, unknown>>).map(out), outcomes });
});

lorryRoutes.get('/', async (c) => { // company-scope: the shared fleet's runs, see the header
  const from = c.req.query('from') ?? '';
  const to = c.req.query('to') ?? '';
  if (!ISO.test(from) || !ISO.test(to)) return c.json({ error: 'invalid_range', reason: 'from and to must be YYYY-MM-DD' }, 400);
  const lorryId = c.req.query('lorryId');
  const sb = c.get('supabase');
  let q = sb.from('lorry_day_routes').select(COLS).gte('route_date', from).lte('route_date', to).order('route_date', { ascending: true });
  if (lorryId) q = q.eq('lorry_id', lorryId);
  const { data, error } = await q;
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  return c.json({ routes: (data as Array<Record<string, unknown>>).map(out) });
});

const PATH_CACHE_DAYS = 30;
const LatLng = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });

lorryRoutes.post('/path', async (c) => { // company-scope: no company data, only the given points by road
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = z.object({ points: z.array(LatLng).min(2).max(MAX_STOPS + 2) }).safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const { points } = parsed.data;
  const cacheUrl = `${new URL(c.req.url).origin}/__road-path-cache/v1?${encodeURIComponent(pathKey(points))}`;
  try {
    const hit = await caches.default.match(cacheUrl);
    if (hit) return c.json(await hit.json());
  } catch { }
  const road = await roadPath(c.env, points);
  const outBody = road.ok ? { polyline: road.polyline, reason: null } : { polyline: null, reason: road.reason };
  if (road.ok) {
    try {
      await caches.default.put(cacheUrl, new Response(JSON.stringify(outBody), {
        headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${PATH_CACHE_DAYS * 86_400}` },
      }));
    } catch { }
  }
  return c.json(outBody);
});

const edgeLegs = (origin: string): LegStore => {
  const urlOf = (key: string) => `${origin}/__road-leg-cache/v1?${encodeURIComponent(key)}`;
  return {
    get: async (key) => {
      try {
        const hit = await caches.default.match(urlOf(key));
        return hit ? (await hit.json<{ metres: number | null }>()).metres : undefined;
      } catch { return undefined; }
    },
    put: async (key, metres) => {
      try {
        await caches.default.put(urlOf(key), new Response(JSON.stringify({ metres }), {
          headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${PATH_CACHE_DAYS * 86_400}` },
        }));
      } catch { }
    },
  };
};

lorryRoutes.post('/legs', async (c) => { // company-scope: no company data, only the given points by road
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = z.object({ points: z.array(LatLng).min(2).max(MAX_MATRIX_POINTS) }).safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const legs = await roadLegs(c.env, parsed.data.points, c.get('supabase'), edgeLegs(new URL(c.req.url).origin));
  return c.json(legs.ok ? { metres: legs.metres, reason: null } : { metres: null, reason: legs.reason });
});

lorryRoutes.get('/daily', async (c) => { // company-scope: the shared fleet's runs, see the header
  const from = c.req.query('from') ?? '';
  const to = c.req.query('to') ?? '';
  if (!ISO.test(from) || !ISO.test(to)) return c.json({ error: 'invalid_range', reason: 'from and to must be YYYY-MM-DD' }, 400);
  if (Date.parse(to) - Date.parse(from) > 92 * 86_400_000) return c.json({ error: 'invalid_range', reason: 'at most 92 days at a time' }, 400);
  try {
    return c.json(await loadDayStats(c.get('supabase'), from, to));
  } catch (e) {
    return c.json({ error: 'load_failed', reason: String((e as Error).message) }, 500);
  }
});

lorryRoutes.get('/day-stops', async (c) => { // company-scope: the shared fleet's runs, see the header
  const parsed = z.object({ date: z.string().regex(ISO), lorryId: z.string().uuid() }).safeParse({ date: c.req.query('date'), lorryId: c.req.query('lorryId') });
  if (!parsed.success) return c.json({ error: 'invalid_query', issues: parsed.error.issues }, 400);
  try {
    return c.json({ stops: await loadDayStops(c.get('supabase'), parsed.data.lorryId, parsed.data.date) });
  } catch (e) {
    return c.json({ error: 'load_failed', reason: String((e as Error).message) }, 500);
  }
});
