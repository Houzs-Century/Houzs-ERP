import { lorryDosOnly } from '../lib/delivery-type';
import { Hono, type Context } from 'hono';
import type { Env, Variables } from '../env';
import { supabaseAuth } from '../middleware/auth';
import { scopeToCompany } from '../lib/companyScope';
import { soDocOutOfScope } from '../lib/salesScope';
import { canViewAllSalesOrders } from '../lib/houzs-perms';
import { chunkIn, paginateAll } from '../lib/paginate-all';
import { myDayWindow, oneTracker, type Fix } from '../lib/lorry-km';
import { roadTrack } from '../lib/gps-road-track';
import { edgeChunkCache } from '../lib/gps-road-cache';
import { readSoParcels } from '../lib/so-parcels';
import { postageIsOn } from '../lib/postage-switch';
import { composeAddress, geocodeAddressCached } from '../lib/geocode';
import {
  doTrackState, earlierStops, lorryStartedAt, unloadLeftMin, unloadRuleMin,
  type DoTrackState, type Point, type TrackDo,
} from '../lib/so-live-lorries';

export const soLiveLorries = new Hono<{ Bindings: Env; Variables: Variables }>();
soLiveLorries.use('*', supabaseAuth);

const DO_COLS = 'id, do_number, so_doc_no, status, customer_delivery_date, do_date, time_range, departure_at, arrival_at, delivered_at, building_type, company_id, address1, address2, postcode, state, customer_state, customer_country';
type DoRow = {
  id: string; do_number: string | null; so_doc_no: string; status: string | null;
  customer_delivery_date: string | null; do_date: string | null; time_range: string | null;
  departure_at: string | null; arrival_at: string | null; delivered_at: string | null;
  building_type: string | null; company_id: number | null;
  address1: string | null; address2: string | null; postcode: string | null;
  state: string | null; customer_state: string | null; customer_country: string | null;
};
type CrewRow = { do_id: string; lorry_id: string | null; lorry_plate: string | null; driver_1_name: string | null };
type FixRow = Fix & { device_id: string | null; heading: number | null; ignition: boolean | null };

const toTrack = (d: DoRow): TrackDo => ({
  id: d.id, soDocNo: d.so_doc_no, status: d.status,
  date: (d.customer_delivery_date ?? d.do_date ?? '').slice(0, 10) || null,
  departedAt: d.departure_at, arrivedAt: d.arrival_at, deliveredAt: d.delivered_at,
  buildingType: d.building_type, companyId: d.company_id,
});
const addressOf = (d: DoRow) => composeAddress({
  address1: d.address1, address2: d.address2, postcode: d.postcode,
  state: d.customer_state ?? d.state, country: d.customer_country,
});
const todayMyt = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);

type LiveOut = {
  headingHere: boolean;
  position: { lat: number; lng: number; heading: number | null; ignition: boolean | null; recordedAt: string } | null;
  driven: Point[];
  customer: Point | null;
  earlier: Array<{ point: Point | null; unloadMin: number }>;
};
type DoOut = {
  doId: string; doNumber: string | null; state: DoTrackState; date: string | null; timeRange: string | null;
  departedAt: string | null; arrivedAt: string | null; deliveredAt: string | null;
  lorry: { id: string; plate: string | null; driver: string | null; startedAt: string | null } | null;
  live: LiveOut | null;
};

async function visibleSo(c: Context<{ Bindings: Env; Variables: Variables }>, docNo: string): Promise<{ companyId: number } | { refused: Response }> {
  const sb = c.get('supabase');
  const so = await scopeToCompany(sb.from('mfg_sales_orders').select('doc_no, company_id, salesperson_id, access_staff_ids, open_to_all').eq('doc_no', docNo), c).maybeSingle();
  if (so.error) return { refused: c.json({ error: 'load_failed', reason: so.error.message }, 500) };
  if (!so.data) return { refused: c.json({ error: 'not_found' }, 404) };
  const head = so.data as { company_id: number; salesperson_id: number | string | null; access_staff_ids: string[] | null; open_to_all: boolean | null };
  const hidden = await soDocOutOfScope(sb, c.env, c.get('houzsUser')?.id, canViewAllSalesOrders(c), { salespersonId: head.salesperson_id, accessStaffIds: head.access_staff_ids, openToAll: head.open_to_all });
  return hidden ? { refused: c.json({ error: 'not_found' }, 404) } : { companyId: head.company_id };
}

soLiveLorries.get('/:docNo/parcels', async (c) => {
  const docNo = c.req.param('docNo');
  const so = await visibleSo(c, docNo);
  if ('refused' in so) return so.refused;
  try {
    const shown = await postageIsOn(c.get('supabase'));
    return c.json({ parcels: shown ? await readSoParcels(c.get('supabase'), c.env, so.companyId, docNo) : [] });
  } catch (e) {
    return c.json({ error: 'load_failed', reason: (e as Error).message }, 500);
  }
});

soLiveLorries.get('/:docNo/live-lorries', async (c) => {
  // company-scope: the SO is read through scopeToCompany and its DOs by its company_id; the lorry, its other stops and its GPS are the UNIFIED FLEET (lorries.ts:132), and only their points leave this handler.
  const sb = c.get('supabase');
  const docNo = c.req.param('docNo');
  const so = await visibleSo(c, docNo);
  if ('refused' in so) return so.refused;
  const head = { company_id: so.companyId };

  try {
    const today = todayMyt();
    const day = myDayWindow(today)!;
    const nowMs = Date.now();
    const { data: doData, error: doErr } = await lorryDosOnly(sb.from('delivery_orders').select(DO_COLS)
      .eq('so_doc_no', docNo).eq('company_id', head.company_id).neq('status', 'CANCELLED')).order('created_at');
    if (doErr) throw new Error(`dos: ${doErr.message}`);
    const dos = doData as DoRow[];
    const crewOf = await loadCrew(sb, dos.map((d) => d.id));

    const lorryIds = [...new Set(dos.map((d) => crewOf.get(d.id)?.lorry_id).filter((x): x is string => !!x))];
    const fleet = await loadFleetToday(sb, lorryIds, today, day);

    const out: DoOut[] = [];
    for (const d of dos) {
      const crew = crewOf.get(d.id) ?? null;
      const lorryId = crew?.lorry_id ?? null;
      const mine = lorryId ? fleet.dosByLorry.get(lorryId) ?? [] : [];
      const startedAt = lorryStartedAt(mine, day.from, day.to);
      const t = toTrack(d);
      const state = doTrackState(t, lorryId, today, startedAt);
      out.push({
        doId: d.id, doNumber: d.do_number, state, date: t.date, timeRange: d.time_range,
        departedAt: d.departure_at, arrivedAt: d.arrival_at, deliveredAt: d.delivered_at,
        lorry: lorryId ? { id: lorryId, plate: crew?.lorry_plate ?? null, driver: crew?.driver_1_name ?? null, startedAt } : null,
        live: state === 'live' && lorryId ? await liveFor(c, sb, lorryId, d, t, mine, fleet, today, day, nowMs) : null,
      });
    }
    return c.json({ now: new Date(nowMs).toISOString(), dos: out });
  } catch (e) {
    return c.json({ error: 'load_failed', reason: (e as Error).message }, 500);
  }
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- scm-scoped supabase-js client, same as the other route modules
type Sb = any;
type Fleet = { dosByLorry: Map<string, TrackDo[]>; rowById: Map<string, DoRow>; rulesByCompany: Map<number, Map<string, number>> };

async function loadCrew(sb: Sb, doIds: readonly string[]): Promise<Map<string, CrewRow>> {
  const r = await chunkIn<CrewRow>([...doIds], (b, lo, hi) =>
    sb.from('delivery_order_crew').select('do_id, lorry_id, lorry_plate, driver_1_name').in('do_id', b).order('do_id').range(lo, hi));
  if (r.error) throw new Error(`crew: ${r.error.message}`);
  return new Map(r.data.map((x) => [x.do_id, x]));
}

async function loadFleetToday(sb: Sb, lorryIds: readonly string[], today: string, day: { from: string; to: string }): Promise<Fleet> {
  const dosByLorry = new Map<string, TrackDo[]>();
  const rowById = new Map<string, DoRow>();
  const rulesByCompany = new Map<number, Map<string, number>>();
  if (!lorryIds.length) return { dosByLorry, rowById, rulesByCompany };
  const r = await paginateAll<DoRow>((lo, hi) => lorryDosOnly<Sb>(sb.from('delivery_orders').select(DO_COLS)
    .neq('status', 'CANCELLED'))
    .or(`customer_delivery_date.eq.${today},do_date.eq.${today},departure_at.gte.${day.from},arrival_at.gte.${day.from}`)
    .order('id').range(lo, hi));
  if (r.error) throw new Error(`fleet dos: ${r.error.message}`);
  const rows = r.data ?? [];
  const crew = await loadCrew(sb, rows.map((d) => d.id));
  const wanted = new Set(lorryIds);
  for (const d of rows) {
    const lid = crew.get(d.id)?.lorry_id;
    if (!lid || !wanted.has(lid)) continue;
    rowById.set(d.id, d);
    (dosByLorry.get(lid) ?? dosByLorry.set(lid, []).get(lid)!).push(toTrack(d));
  }
  const companies = [...new Set([...rowById.values()].map((d) => d.company_id).filter((x): x is number => x != null))];
  if (companies.length) {
    const { data, error } = await sb.from('delivery_residence_rules').select('company_id, building_type, service_duration_minutes, is_active').in('company_id', companies);
    if (error) throw new Error(`rules: ${error.message}`);
    for (const x of (data ?? []) as Array<{ company_id: number; building_type: string | null; service_duration_minutes: number | null; is_active: boolean | null }>) {
      if (x.is_active === false || !x.building_type || x.service_duration_minutes == null) continue;
      const m = rulesByCompany.get(x.company_id) ?? rulesByCompany.set(x.company_id, new Map()).get(x.company_id)!;
      m.set(x.building_type.trim().toLowerCase(), Number(x.service_duration_minutes));
    }
  }
  return { dosByLorry, rowById, rulesByCompany };
}

async function liveFor(
  c: { env: Env; req: { url: string } }, sb: Sb, lorryId: string, row: DoRow, self: TrackDo,
  lorryDos: readonly TrackDo[], fleet: Fleet, today: string, day: { from: string; to: string }, nowMs: number,
): Promise<LiveOut> {
  const fixes = await paginateAll<FixRow>((lo, hi) => sb.from('lorry_positions')
    .select('device_id, lat, lng, recorded_at, heading, ignition')
    .eq('lorry_id', lorryId).gte('recorded_at', day.from).lt('recorded_at', day.to)
    .order('recorded_at').order('id').range(lo, hi));
  if (fixes.error) throw new Error(`fixes: ${fixes.error.message}`);
  const one = oneTracker(fixes.data ?? []);
  const last = one.length ? one[one.length - 1] : null;
  const track = one.length && new URL(c.req.url).searchParams.get('track') === '1' ? await roadTrack(c.env, one, edgeChunkCache(new URL(c.req.url).origin)) : { path: [] as Point[] };

  const { data: run, error: runErr } = await sb.from('lorry_day_routes').select('legs').eq('lorry_id', lorryId).eq('route_date', today)
    .order('computed_at', { ascending: false }).limit(1).maybeSingle();
  if (runErr) throw new Error(`run: ${runErr.message}`);
  const runOrder = (((run as { legs: Array<{ ref: string | null }> | null } | null)?.legs) ?? []).map((l) => l.ref).filter((x): x is string => !!x);

  const ahead = earlierStops(self, runOrder, lorryDos);
  const earlier = await Promise.all(ahead.map(async (d) => {
    const src = fleet.rowById.get(d.id);
    const hit = src ? await geocodeAddressCached(sb, c.env, addressOf(src)) : null;
    const rule = unloadRuleMin(fleet.rulesByCompany.get(d.companyId ?? -1) ?? new Map(), d.buildingType);
    return { point: hit ? { lat: hit.lat, lng: hit.lng } : null, unloadMin: unloadLeftMin(rule, d.arrivedAt, nowMs) };
  }));
  const home = await geocodeAddressCached(sb, c.env, addressOf(row));
  return {
    headingHere: !!self.departedAt && ahead.length === 0,
    position: last ? { lat: last.lat, lng: last.lng, heading: last.heading, ignition: last.ignition, recordedAt: last.recorded_at } : null,
    driven: track.path,
    customer: home ? { lat: home.lat, lng: home.lng } : null,
    earlier,
  };
}
