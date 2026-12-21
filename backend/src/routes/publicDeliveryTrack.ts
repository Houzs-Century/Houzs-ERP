import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env } from '../types';
import { checkRateLimit, clientIp } from '../middleware/rateLimit';
import { getSupabaseService } from '../db/supabase';
import { scopeToCompanyId } from '../scm/lib/companyScope';
import { TOKEN_RE } from '../services/shareCalendar';
import { composeAddress } from '../scm/lib/geocode';
import { locateStops, soCandidates } from '../scm/lib/stop-geo';
import { todayMyt } from '../scm/lib/my-time';
import {
  TRACK_FIX_FRESH_MS,
  mapAllowed,
  pickTrackFix,
  trackEtaMinutes,
  trackPhase,
  type TrackFix,
} from '../scm/lib/delivery-tracking';

/**
 * A customer's delivery, reachable without a login (owner 2026-12-11, option 1).
 * The token is the credential; the company comes off the token's row, never the
 * request, and every DO / crew / phone-fix read is scoped to it. Lorry tracker
 * fixes are read by lorry id alone: the fleet is shared across companies
 * (docs/modules/delivery-tms.md, Live GPS).
 *
 * GET /:token?open=1 counts one page open (one Google map load); the page's
 * 30-second refreshes omit it and are free. Past TRACK_MAX_MAP_OPENS the answer
 * says `mapAllowed: false` and the page shows text only.
 */
export const publicDeliveryTrack = new Hono<{ Bindings: Env }>();

const READ_MAX = 240;
const WINDOW_SEC = 900;

type Ctx = Context<{ Bindings: Env }>;
type Db = ReturnType<typeof getSupabaseService>;
type Link = { company_id: number; do_id: string; open_count: number };
type Row = Record<string, unknown>;

function unknownLink(c: Ctx) {
  return c.json({ error: 'unknown_link', message: 'This tracking link is not valid. Please ask Houzs for a current link.' }, 404);
}

async function resolveLink(sb: Db, token: string, opening: boolean): Promise<Link | null> {
  if (opening) {
    const { data, error } = await sb.rpc('delivery_tracking_open', { p_token: token });
    if (error) throw new Error(`delivery_tracking_open: ${error.message}`);
    const rows = (data ?? []) as Link[];
    return rows[0] ?? null;
  }
  const { data, error } = await sb
    .from('delivery_tracking_links')
    .select('company_id, do_id, open_count')
    .eq('token', token)
    .is('revoked_at', null)
    .maybeSingle();
  if (error) throw new Error(`delivery_tracking_links: ${error.message}`);
  return (data as Link | null) ?? null;
}

function fixOf(r: Row | null): TrackFix | null {
  if (!r) return null;
  const lat = Number(r.lat);
  const lng = Number(r.lng);
  const recordedAt = String(r.recorded_at ?? '');
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || recordedAt === '') return null;
  const heading = r.heading == null ? null : Number(r.heading);
  return { lat, lng, recordedAt, heading: Number.isFinite(heading) ? heading : null };
}

async function lorryIdOf(sb: Db, crew: Row | null, vehicle: string | null): Promise<string | null> {
  if (crew?.lorry_id) return String(crew.lorry_id);
  const plate = String(crew?.lorry_plate ?? vehicle ?? '').replace(/\s+/g, '').toUpperCase();
  if (plate === '') return null;
  const { data } = await sb.from('lorries').select('id').eq('plate', plate).maybeSingle();
  return data ? String((data as Row).id) : null;
}

async function trackerFix(sb: Db, lorryId: string | null): Promise<TrackFix | null> {
  if (!lorryId) return null;
  const { data } = await sb
    .from('lorry_positions')
    .select('lat, lng, recorded_at, heading')
    .eq('lorry_id', lorryId)
    .order('recorded_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return fixOf(data as Row | null);
}

async function phoneFix(sb: Db, companyId: number, driverId: string | null, now: number): Promise<TrackFix | null> {
  if (!driverId) return null;
  const since = new Date(now - TRACK_FIX_FRESH_MS).toISOString();
  const { data } = await scopeToCompanyId(
    sb.from('trip_locations')
      .select('lat, lng, recorded_at')
      .eq('driver_id', driverId)
      .gte('recorded_at', since)
      .order('recorded_at', { ascending: false })
      .limit(1),
    companyId,
  ).maybeSingle();
  return fixOf(data as Row | null);
}

publicDeliveryTrack.get('/:token', async (c) => {
  const token = (c.req.param('token') ?? '').trim();
  if (!TOKEN_RE.test(token)) return unknownLink(c);
  const limited = await checkRateLimit(c, 'delivery_track_read', clientIp(c), READ_MAX, WINDOW_SEC);
  if (limited) return limited;

  const sb = getSupabaseService(c.env);
  const link = await resolveLink(sb, token, c.req.query('open') === '1');
  if (!link) return unknownLink(c);

  const { data: doRow, error } = await scopeToCompanyId(
    sb.from('delivery_orders')
      .select('id, do_number, status, departure_at, arrival_at, delivered_at, customer_delivery_date, time_range, driver_id, vehicle, address1, address2, postcode, customer_state, customer_country')
      .eq('id', link.do_id),
    link.company_id,
  ).maybeSingle();
  if (error) throw new Error(`delivery_orders: ${error.message}`);
  if (!doRow) return unknownLink(c);
  const d = doRow as Row;

  const phase = trackPhase(
    { status: String(d.status ?? ''), departureAt: (d.departure_at as string | null) ?? null, arrivalAt: (d.arrival_at as string | null) ?? null },
    todayMyt(),
  );
  if (!phase) return unknownLink(c);

  const base = {
    doNumber: String(d.do_number ?? ''),
    phase,
    deliveryDate: (d.customer_delivery_date as string | null) ?? null,
    timeRange: (d.time_range as string | null) ?? null,
    deliveredAt: phase === 'delivered' ? ((d.delivered_at as string | null) ?? null) : null,
    mapAllowed: false,
    lorry: null as TrackFix | null,
    destination: null as { lat: number; lng: number } | null,
    etaMin: null as number | null,
  };
  if (phase !== 'on_the_way') return c.json(base);

  const { data: crew } = await scopeToCompanyId(
    sb.from('delivery_order_crew').select('lorry_id, lorry_plate, driver_1_id').eq('do_id', link.do_id),
    link.company_id,
  ).maybeSingle();
  const crewRow = (crew as Row | null) ?? null;
  const now = Date.now();
  const [tracker, phone] = await Promise.all([
    lorryIdOf(sb, crewRow, (d.vehicle as string | null) ?? null).then((id) => trackerFix(sb, id)),
    phoneFix(sb, link.company_id, String(crewRow?.driver_1_id ?? d.driver_id ?? '') || null, now),
  ]);
  const lorry = pickTrackFix(tracker, phone, now);

  const address = composeAddress({
    address1: d.address1 as string | null,
    address2: d.address2 as string | null,
    postcode: d.postcode as string | null,
    state: d.customer_state as string | null,
    country: d.customer_country as string | null,
  });
  const ref = String(d.id);
  const located = (await locateStops(sb, c.env, new Map([[ref, soCandidates(address, (d.postcode as string | null) ?? null, (d.customer_state as string | null) ?? null, (d.customer_country as string | null) ?? null)]]))).get(ref);
  const destination = located?.ok ? { lat: located.lat, lng: located.lng } : null;

  return c.json({
    ...base,
    mapAllowed: mapAllowed(link.open_count),
    lorry,
    destination,
    etaMin: lorry && destination ? trackEtaMinutes(lorry, destination) : null,
  });
});
