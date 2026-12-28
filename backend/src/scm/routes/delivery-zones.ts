
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { paginateAll } from '../lib/paginate-all';
import {
  scopeToCompany,
  scopeToCompanyId,
  scopeToAllowedCompanies,
  requireActiveCompanyId,
  NOT_THIS_COMPANY,
} from '../lib/companyScope';
import {
  ZONE_SET,
  DEFAULT_ZONE_PREFIX_MAP,
  KLANG_VALLEY_ZONES,
  isThreePlOnlyZone,
  zoneForAddress,
  patchedPrefixRange,
  type ZonePrefixRule,
} from '../lib/zone-classify';
import { deriveSetCount, normCategory, type SetLineCategory } from '../lib/set-count';
import { packProposals, type PackOrder, type PackLorry, type CapacityLayer } from '../lib/capacity-pack';
import { composeAddress, geocodeAddressCached } from '../lib/geocode';
import { travelTimeMatrix, type LatLngPoint } from '../lib/maps';
import { buildPlanBody, planWithQuota } from '../lib/geoapify-plan';
import { timeToMinutes, minutesToTime } from '../lib/propose-route';
import { buildSequenceProposal, type SequenceStopInput } from '../lib/sequence-stops';
import { addressKey, mergePackOrders, expandPack, mergeStops, expandSequence, expandRefs } from '../lib/same-address';
import { loadAvailableLorries } from '../lib/fleet-availability';
import { assignFleet, type AssignGroup } from '../lib/fleet-assign';
import { loadDriverLeave } from '../lib/driver-availability';
import { loadDayFleet } from '../lib/day-plan-fleet';
import { estimateMatrix } from '../lib/estimate-matrix';
import { pgrestIn } from '../lib/pgrest-in-list';
import { dayRoomHandler } from './delivery-day-room';

export const deliveryZones = new Hono<{ Bindings: Env; Variables: Variables }>();
deliveryZones.use('*', supabaseAuth);

export const MAP_COLS = 'id, zone, prefix_start, prefix_end, label, is_active, created_at, updated_at';

export type MapRow = {
  id: string;
  zone?: string | null;
  prefix_start?: number | null; prefixStart?: number | null;
  prefix_end?: number | null;   prefixEnd?: number | null;
  label?: string | null;
  is_active?: boolean | null;   isActive?: boolean | null;
  created_at?: string | null;   createdAt?: string | null;
  updated_at?: string | null;   updatedAt?: string | null;
};

function mapOut(r: MapRow) {
  return {
    id:          r.id,
    zone:        String(r.zone ?? ''),
    prefixStart: Number(r.prefixStart ?? r.prefix_start ?? 0),
    prefixEnd:   Number(r.prefixEnd ?? r.prefix_end ?? 0),
    label:       r.label ?? null,
    isActive:    (r.isActive ?? r.is_active ?? true) !== false,
    createdAt:   r.createdAt ?? r.created_at ?? null,
    updatedAt:   r.updatedAt ?? r.updated_at ?? null,
  };
}

/** Company map rows -> ZonePrefixRule[]; the in-code default when there are none.
 *  Exported for the Delivery Planning /geo read (see MAP_COLS above). */
export function toPrefixMap(rows: MapRow[]): { map: ZonePrefixRule[]; usingDefault: boolean } {
  const active = rows.filter((r) => (r.isActive ?? r.is_active ?? true) !== false);
  if (active.length === 0) return { map: [...DEFAULT_ZONE_PREFIX_MAP], usingDefault: true };
  return {
    map: active.map((r) => ({
      zone: String(r.zone ?? ''),
      prefixStart: Number(r.prefixStart ?? r.prefix_start ?? 0),
      prefixEnd: Number(r.prefixEnd ?? r.prefix_end ?? 0),
    })),
    usingDefault: false,
  };
}

deliveryZones.get('/', async (c) => {
  const sb = c.get('supabase');
  const { data, error } = await paginateAll<MapRow>((from, to) =>
    scopeToCompany(sb.from('delivery_zone_postcodes').select(MAP_COLS), c)
      .order('prefix_start', { ascending: true })
      .range(from, to),
  );
  if (error) return c.json({ error: 'fetch_failed', reason: error.message }, 500);
  const rows = (data ?? []);
  const { usingDefault } = toPrefixMap(rows);
  return c.json({
    zones: rows.map(mapOut),
    usingDefault,
    defaultMap: DEFAULT_ZONE_PREFIX_MAP.map((r) => ({ zone: r.zone, prefixStart: r.prefixStart, prefixEnd: r.prefixEnd })),
    knownZones: [...ZONE_SET],
  });
});

const prefixField = z.number().int().min(0).max(99);
const zoneCreateSchema = z.object({
  zone: z.string().trim().min(1).max(40),
  prefixStart: prefixField,
  prefixEnd: prefixField,
  label: z.string().trim().max(120).nullable().optional(),
  isActive: z.boolean().optional(),
}).refine((v) => v.prefixStart <= v.prefixEnd, { message: 'prefixStart must be <= prefixEnd' });

deliveryZones.post('/', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = zoneCreateSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const p = parsed.data;
  const zone = p.zone.toUpperCase();
  if (!ZONE_SET.has(zone)) return c.json({ error: 'unknown_zone', reason: `zone must be one of the ${ZONE_SET.size} area zones`, knownZones: [...ZONE_SET] }, 400);
  const user = c.get('user') as { id?: string } | null;

  const sb = c.get('supabase');
  const { data, error } = await sb.from('delivery_zone_postcodes').insert({
    company_id: co.companyId,
    zone,
    prefix_start: p.prefixStart,
    prefix_end: p.prefixEnd,
    label: p.label ?? null,
    is_active: p.isActive ?? true,
    created_by: user?.id ?? null,
    updated_by: user?.id ?? null,
  }).select(MAP_COLS).single();
  if (error) {
    if (error.code === '23505') return c.json({ error: 'duplicate_rule', reason: 'That exact zone + prefix range already exists.' }, 409);
    if (error.code === '42501') return c.json({ error: 'forbidden', reason: error.message }, 403);
    return c.json({ error: 'insert_failed', reason: error.message }, 500);
  }
  return c.json({ zone: mapOut(data as MapRow) }, 201);
});

const zonePatchSchema = z.object({
  zone: z.string().trim().min(1).max(40).optional(),
  prefixStart: prefixField.optional(),
  prefixEnd: prefixField.optional(),
  label: z.string().trim().max(120).nullable().optional(),
  isActive: z.boolean().optional(),
});

deliveryZones.patch('/:id', async (c) => {
  const id = c.req.param('id');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = zonePatchSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const p = parsed.data;
  const user = c.get('user') as { id?: string } | null;

  const updates: Record<string, unknown> = {};
  if (p.zone !== undefined) {
    const zone = p.zone.toUpperCase();
    if (!ZONE_SET.has(zone)) return c.json({ error: 'unknown_zone', reason: `zone must be one of the ${ZONE_SET.size} area zones`, knownZones: [...ZONE_SET] }, 400);
    updates.zone = zone;
  }
  if (p.prefixStart !== undefined) updates.prefix_start = p.prefixStart;
  if (p.prefixEnd !== undefined) updates.prefix_end = p.prefixEnd;
  if (p.label !== undefined) updates.label = p.label;
  if (p.isActive !== undefined) updates.is_active = p.isActive;
  if (Object.keys(updates).length === 0) return c.json({ error: 'no_changes' }, 400);
  updates.updated_by = user?.id ?? null;
  updates.updated_at = new Date().toISOString();

  const sb = c.get('supabase');
  if (p.prefixStart !== undefined || p.prefixEnd !== undefined) {
    let stored = { prefixStart: p.prefixStart ?? 0, prefixEnd: p.prefixEnd ?? 99 };
    if (p.prefixStart === undefined || p.prefixEnd === undefined) {
      const { data: cur, error: curErr } = await scopeToCompanyId(
        sb.from('delivery_zone_postcodes').select('prefix_start, prefix_end').eq('id', id),
        co.companyId,
      ).maybeSingle();
      if (curErr) return c.json({ error: 'fetch_failed', reason: curErr.message }, 500);
      if (!cur) return c.json(NOT_THIS_COMPANY, 404);
      const row = cur as { prefix_start: number; prefix_end: number };
      stored = { prefixStart: Number(row.prefix_start), prefixEnd: Number(row.prefix_end) };
    }
    if (!patchedPrefixRange(stored, p)) {
      return c.json({ error: 'invalid_range', reason: 'prefixStart must be <= prefixEnd' }, 400);
    }
  }
  const { data, error } = await scopeToCompanyId(
    sb.from('delivery_zone_postcodes').update(updates).eq('id', id),
    co.companyId,
  ).select(MAP_COLS).maybeSingle();
  if (error) {
    if (error.code === '23505') return c.json({ error: 'duplicate_rule', reason: 'That exact zone + prefix range already exists.' }, 409);
    if (error.code === '42501') return c.json({ error: 'forbidden', reason: error.message }, 403);
    return c.json({ error: 'update_failed', reason: error.message }, 500);
  }
  if (!data) return c.json(NOT_THIS_COMPANY, 404);
  return c.json({ zone: mapOut(data as MapRow) });
});

deliveryZones.delete('/:id', async (c) => {
  const id = c.req.param('id');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  const { data: deleted, error } = await scopeToCompanyId(
    sb.from('delivery_zone_postcodes').delete().eq('id', id),
    co.companyId,
  ).select('id').maybeSingle();
  if (error) {
    if (error.code === '42501') return c.json({ error: 'forbidden', reason: error.message }, 403);
    return c.json({ error: 'delete_failed', reason: error.message }, 500);
  }
  if (!deleted) return c.json(NOT_THIS_COMPANY, 404);
  return c.json({ ok: true });
});


const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const proposeSchema = z.object({
  soDocNos: z.array(z.string().trim().min(1)).min(1).max(2000),
  depotWarehouseId: z.guid().nullable().optional(),
  startDate: z.string().regex(ISO_DATE).optional(),
  defaultMaxSets: z.number().int().min(1).max(1000).optional(),
  defaultMaxRevenueSen: z.number().int().min(1).optional(),
});

function todayMY(): string {
  return new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const CAP_LAYERS: ReadonlySet<string> = new Set(['SETS', 'REVENUE', 'BOTH']);

const SO_PACK_COLS = 'doc_no, debtor_name, address1, address2, postcode, customer_state, customer_country, building_type, local_total_sen';

interface PackContext {
  startDate: string;
  usingDefault: boolean;
  lorries: PackLorry[];
  result: ReturnType<typeof packProposals>;
  enrich: Map<string, { debtorName: string | null; sets: number; revenueSen: number; zone: string }>;
  unzoned: Array<{ ref: string; debtorName: string | null; reason: string }>;
  soByDoc: Map<string, Record<string, unknown>>;
}

const soAddressParts = (row: Record<string, unknown>) => ({
  address1: (row.address1 ?? null) as string | null,
  address2: (row.address2 ?? null) as string | null,
  postcode: (row.postcode ?? null) as string | null,
  state: (row.customerState ?? row.customer_state ?? null) as string | null,
  country: (row.customerCountry ?? row.customer_country ?? null) as string | null,
});

async function loadAndPack(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  c: any,
  params: { soDocNos: string[]; depotWarehouseId: string | null; startDate: string; defaultMaxSets: number; defaultMaxRevenueSen: number; onlyLorryIds: ReadonlySet<string> | null },
): Promise<{ ok: true; ctx: PackContext } | { ok: false; status: 500; error: string; reason: string }> {
  const sb = c.get('supabase');
  const { soDocNos, depotWarehouseId, startDate, defaultMaxSets, defaultMaxRevenueSen, onlyLorryIds } = params;

  const { data: mapRows } = await paginateAll<MapRow>((from, to) =>
    scopeToCompany(sb.from('delivery_zone_postcodes').select(MAP_COLS), c).order('id').range(from, to),
  );
  const { map: zoneMap, usingDefault } = toPrefixMap(mapRows ?? []);

  const { data: soRows, error: soErr } = await scopeToAllowedCompanies(
    sb.from('mfg_sales_orders').select(SO_PACK_COLS).in('doc_no', soDocNos),
    c,
  );
  if (soErr) return { ok: false, status: 500, error: 'load_failed', reason: soErr.message };
  const soByDoc = new Map<string, Record<string, unknown>>();
  for (const r of (soRows ?? []) as Array<Record<string, unknown>>) {
    soByDoc.set(String((r.docNo ?? r.doc_no) as string), r);
  }

  const { data: itemRows } = await paginateAll<{
    doc_no: string; item_group: string | null; item_code: string | null;
    qty: number | null; cancelled: boolean | null; warehouse_id: string | null;
  }>((from, to) =>
    scopeToAllowedCompanies(
      sb.from('mfg_sales_order_items')
        .select('doc_no, item_group, item_code, qty, cancelled, warehouse_id')
        .in('doc_no', soDocNos),
      c,
    ).range(from, to),
  );
  const codes = new Set<string>();
  for (const it of (itemRows ?? [])) if (it.item_code) codes.add(it.item_code);
  const productCategory = new Map<string, SetLineCategory>();
  {
    const codeList = [...codes];
    for (let i = 0; i < codeList.length; i += 300) {
      const chunk = codeList.slice(i, i + 300);
      if (chunk.length === 0) continue;
      const { data: prodRows, error: prodErr } = await paginateAll<{ code: string; category: string | null }>((from, to) =>
        scopeToCompany(pgrestIn(sb.from('mfg_products').select('code, category'), 'code', chunk), c).range(from, to),
      );
      if (prodErr) {
        // eslint-disable-next-line no-console
        console.error('[delivery-zones] mfg_products category read failed:', (prodErr as { message?: unknown }).message ?? prodErr);
      }
      for (const p of (prodRows ?? [])) if (p.category) productCategory.set(p.code, normCategory(p.category));
    }
  }
  type Line = { category: SetLineCategory; qty: number | null; cancelled: boolean | null };
  const linesByDoc = new Map<string, Line[]>();
  for (const it of (itemRows ?? [])) {
    const dn = String(it.doc_no);
    const cat = (it.item_code ? productCategory.get(it.item_code) : undefined) ?? normCategory(it.item_group ?? '');
    const arr = linesByDoc.get(dn) ?? [];
    arr.push({ category: cat, qty: it.qty, cancelled: it.cancelled });
    linesByDoc.set(dn, arr);
  }

  let lq = sb.from('lorries')
    .select('id, plate, active, is_internal, warehouse_id, max_sets, max_revenue_sen, capacity_layer')
    .eq('active', true)
    .eq('is_internal', true)
    .order('plate');
  if (depotWarehouseId && !onlyLorryIds) lq = lq.or(`warehouse_ids.eq.{},warehouse_ids.cs.{${depotWarehouseId}}`);
  const { data: lorryRows, error: lorryErr } = await lq;
  if (lorryErr) return { ok: false, status: 500, error: 'load_failed', reason: lorryErr.message };
  const lorries: PackLorry[] = ((lorryRows ?? []) as Array<Record<string, unknown>>).filter((l) => !onlyLorryIds || onlyLorryIds.has(String(l.id))).map((l) => {
    const row = l;
    const layerRaw = String((row.capacityLayer ?? row.capacity_layer ?? 'SETS')).toUpperCase();
    const layer: CapacityLayer = (CAP_LAYERS.has(layerRaw) ? layerRaw : 'SETS') as CapacityLayer;
    const ms = row.maxSets ?? row.max_sets;
    const mr = row.maxRevenueSen ?? row.max_revenue_sen;
    return {
      id: String(row.id),
      plate: String(row.plate ?? ''),
      maxSets: ms == null ? null : Number(ms),
      maxRevenueSen: mr == null ? null : Number(mr),
      layer,
    };
  });

  const orders: PackOrder[] = [];
  const unzoned: Array<{ ref: string; debtorName: string | null; reason: string }> = [];
  const enrich = new Map<string, { debtorName: string | null; sets: number; revenueSen: number; zone: string }>();
  for (const docNo of soDocNos) {
    const row = soByDoc.get(docNo);
    if (!row) { unzoned.push({ ref: docNo, debtorName: null, reason: 'order not found or not in your company' }); continue; }
    const debtorName = ((row.debtorName ?? row.debtor_name) ?? null) as string | null;
    const zr = zoneForAddress({
      postcode: ((row.postcode ?? null) as string | null),
      address1: ((row.address1 ?? null) as string | null),
      address2: ((row.address2 ?? null) as string | null),
    }, zoneMap);
    const sc = deriveSetCount(linesByDoc.get(docNo) ?? []);
    const revenueSen = Number((row.localTotalSen ?? row.local_total_sen) ?? 0) || 0;
    if (!zr.zone) {
      unzoned.push({ ref: docNo, debtorName, reason: zr.method === 'none' ? 'no postcode on the address' : `postcode ${zr.postcode} maps to no zone` });
      continue;
    }
    /* East Malaysia has zones for the 3PL rate cards only (owner 2026-11-11);
       the own lorries are never planned there, as before it had a zone. */
    if (isThreePlOnlyZone(zr.zone)) {
      unzoned.push({ ref: docNo, debtorName, reason: `${zr.zone}: carried by a 3PL, not planned on own lorries` });
      continue;
    }
    orders.push({ ref: docNo, zone: zr.zone, sets: sc.sets, revenueSen, hasFurniture: sc.hasFurniture });
    enrich.set(docNo, { debtorName, sets: sc.sets, revenueSen, zone: zr.zone });
  }

  const { orders: packOrders, members } = mergePackOrders(orders, (o) => addressKey(o.zone, soAddressParts(soByDoc.get(o.ref)!)));
  packOrders.sort((a, b) => (b.sets - a.sets) || (b.revenueSen - a.revenueSen) || a.ref.localeCompare(b.ref));

  const packed = packProposals({
    orders: packOrders,
    lorries,
    config: { startDate, klangValleyZones: KLANG_VALLEY_ZONES, defaultMaxSets, defaultMaxRevenueSen },
  });
  const result = expandPack(packed, members, enrich);

  return { ok: true, ctx: { startDate, usingDefault, lorries, result, enrich, unzoned, soByDoc } };
}

deliveryZones.post('/propose', async (c) => {
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = proposeSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const { soDocNos, depotWarehouseId } = parsed.data;
  const startDate = parsed.data.startDate ?? todayMY();
  const defaultMaxSets = parsed.data.defaultMaxSets ?? 10;
  const defaultMaxRevenueSen = parsed.data.defaultMaxRevenueSen ?? 3_000_000;

  const packed = await loadAndPack(c, { soDocNos, depotWarehouseId: depotWarehouseId ?? null, startDate, defaultMaxSets, defaultMaxRevenueSen, onlyLorryIds: null });
  if (!packed.ok) return c.json({ error: packed.error, reason: packed.reason }, packed.status);
  const { ctx } = packed;

  const proposals = ctx.result.proposals.map((p) => ({
    ...p,
    debtorName: ctx.enrich.get(p.ref)?.debtorName ?? null,
  }));

  return c.json({
    startDate,
    usingDefaultZoneMap: ctx.usingDefault,
    depotWarehouseId: depotWarehouseId ?? null,
    lorryCount: ctx.lorries.length,
    capacityDefaults: { maxSets: defaultMaxSets, maxRevenueSen: defaultMaxRevenueSen },
    proposals,
    days: ctx.result.days,
    unassigned: [
      ...ctx.unzoned.map((u) => ({ ref: u.ref, zone: null as string | null, reason: u.reason })),
      ...ctx.result.unassigned,
    ],
  });
});

deliveryZones.post('/day-room', dayRoomHandler);

const sequenceAssignSchema = z.object({
  soDocNos: z.array(z.string().trim().min(1)).min(1).max(2000),
  depotWarehouseId: z.guid().nullable().optional(),
  startDate: z.string().regex(ISO_DATE).optional(),
  departTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'departTime must be HH:MM').optional(),
  defaultMaxSets: z.number().int().min(1).max(1000).optional(),
  defaultMaxRevenueSen: z.number().int().min(1).optional(),
  maxTripsPerLorryPerDay: z.number().int().min(1).max(20).optional(),
  dayPlan: z.boolean().default(false),
});

const DEFAULT_SERVICE_MIN = 90;

type Sb = Parameters<typeof geocodeAddressCached>[0];
type Depot = { warehouseId: string | null; address: string; lat: number; lng: number };

async function geocodeDepot(sb: Sb, env: Env, depotWarehouseId: string): Promise<Depot | null> {
  const { data: wh } = await sb.from('warehouses').select('name, location, city, state, postcode').eq('id', depotWarehouseId).maybeSingle();
  if (!wh) return null;
  const w = wh as Record<string, unknown>;
  const depotAddress = composeAddress({
    address1: (w.location ?? null) as string | null,
    address2: (w.city ?? null) as string | null,
    postcode: (w.postcode ?? null) as string | null,
    state: (w.state ?? null) as string | null,
  }) || String((w.name ?? '') as string).trim();
  const hit = depotAddress ? await geocodeAddressCached(sb, env, depotAddress) : null;
  return hit ? { warehouseId: depotWarehouseId, address: depotAddress, lat: hit.lat, lng: hit.lng } : null;
}

async function geocodeStops(sb: Sb, env: Env, stops: ReadonlyArray<{ ref: string; address: string }>) {
  const found = new Map<string, { lat: number; lng: number }>();
  const ungeocoded: string[] = [];
  for (const s of stops) {
    const hit = s.address.trim() ? await geocodeAddressCached(sb, env, s.address) : null;
    if (hit) found.set(s.ref, { lat: hit.lat, lng: hit.lng });
    else ungeocoded.push(s.ref);
  }
  return { found, ungeocoded };
}

async function loadRuleFor(c: Context<{ Bindings: Env; Variables: Variables }>) {
  const sb = c.get('supabase');
  const { data: ruleRows } = await scopeToAllowedCompanies(
    sb.from('delivery_residence_rules')
      .select('building_type, service_duration_minutes, earliest_delivery_time, latest_delivery_time, is_active'),
    c,
  );
  const ruleByType = new Map<string, { service: number; earliest: number | null; latest: number | null }>();
  for (const r of (ruleRows ?? []) as Array<Record<string, unknown>>) {
    const type = String((r.buildingType ?? r.building_type ?? '') as string).trim().toLowerCase();
    if (type === '') continue;
    if (((r.isActive ?? r.is_active) as boolean | null) === false) continue;
    ruleByType.set(type, {
      service: Number((r.serviceDurationMinutes ?? r.service_duration_minutes) ?? DEFAULT_SERVICE_MIN),
      earliest: timeToMinutes((r.earliestDeliveryTime ?? r.earliest_delivery_time) as string | null),
      latest: timeToMinutes((r.latestDeliveryTime ?? r.latest_delivery_time) as string | null),
    });
  }
  return (buildingType: string | null) =>
    ruleByType.get((buildingType ?? '').trim().toLowerCase()) ?? { service: DEFAULT_SERVICE_MIN, earliest: null, latest: null };
}

deliveryZones.post('/sequence-assign', async (c) => {
  const sb = c.get('supabase');
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = sequenceAssignSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const { soDocNos, depotWarehouseId, dayPlan } = parsed.data;
  const startDate = parsed.data.startDate ?? todayMY();
  const departTime = parsed.data.departTime ?? '09:00';
  const departMin = timeToMinutes(departTime) ?? 9 * 60;
  const defaultMaxSets = parsed.data.defaultMaxSets ?? 10;
  const defaultMaxRevenueSen = parsed.data.defaultMaxRevenueSen ?? 3_000_000;

  const dayFleetRead = dayPlan ? await loadDayFleet(sb, { date: startDate, depotWarehouseId: depotWarehouseId ?? null }) : null;
  if (dayFleetRead && !dayFleetRead.ok) return c.json({ error: 'load_failed', reason: dayFleetRead.reason }, 500);
  const dayFleet = dayFleetRead?.fleet ?? null;
  const onlyLorryIds = dayFleet ? new Set(dayFleet.lorries.filter((l) => l.dispatchable).map((l) => l.id)) : null;

  const packed = await loadAndPack(c, { soDocNos, depotWarehouseId: depotWarehouseId ?? null, startDate, defaultMaxSets, defaultMaxRevenueSen, onlyLorryIds });
  if (!packed.ok) return c.json({ error: packed.error, reason: packed.reason }, packed.status);
  const { ctx } = packed;

  const groups: AssignGroup[] = [];
  for (const day of ctx.result.days) {
    day.lorries.forEach((l, idx) => {
      groups.push({
        key: `${day.date}|${day.group}|${idx}`,
        date: day.date,
        group: day.group,
        orders: l.orders,
        sets: l.sets,
        revenueSen: l.revenueSen,
        preferredLorryId: l.lorryId,
      });
    });
  }
  groups.sort((a, b) => (b.sets - a.sets) || (b.revenueSen - a.revenueSen) || a.key.localeCompare(b.key));
  const pastDay = dayPlan ? groups.filter((g) => g.date !== startDate) : [];

  const today = todayMY();
  const fleetLorries = dayFleet?.lorries ?? (await loadAvailableLorries(sb, { depotWarehouseId: depotWarehouseId ?? null, today })).map((l) => ({
    id: l.id, plate: l.plate, dispatchable: l.dispatchable, status: l.statusLabel,
    maxSets: l.maxSets, maxRevenueSen: l.maxRevenueSen, layer: l.layer,
    driverId: l.driverId, driverName: l.driverName, usualHelper: null,
  }));
  const { data: driverRows } = await sb.from('drivers').select('id, name, vehicle').eq('active', true);
  const { data: helperRows } = await sb.from('helpers').select('id, name').eq('active', true);
  const drivers = ((driverRows ?? []) as Array<Record<string, unknown>>).map((d) => ({
    id: String(d.id), name: String(d.name ?? ''), vehiclePlate: (d.vehicle ?? null) as string | null,
  }));
  const helpers = ((helperRows ?? []) as Array<Record<string, unknown>>).map((h) => ({
    id: String(h.id), name: String(h.name ?? ''),
  }));

  const groupDates = groups.map((g) => g.date).filter((d) => ISO_DATE.test(d));
  const leaveFrom = groupDates.length ? groupDates.reduce((m, d) => (d < m ? d : m), groupDates[0]) : startDate;
  const leaveTo = groupDates.length ? groupDates.reduce((m, d) => (d > m ? d : m), groupDates[0]) : startDate;
  const { ranges: driverLeave, excludedDrivers, helperRanges: helperLeave, excludedHelpers } = await loadDriverLeave(sb, { from: leaveFrom, to: leaveTo });

  const { data: carrierRows } = await sb.from('lorries')
    .select('id, plate, warehouse_id, type')
    .eq('active', true).eq('is_internal', false).order('plate');
  const carriers = ((carrierRows ?? []) as Array<Record<string, unknown>>)
    .map((l) => ({
      id: String(l.id),
      plate: String(l.plate ?? ''),
      warehouseId: (l.warehouseId ?? l.warehouse_id ?? null) as string | null,
    }))
    .filter((l) => !depotWarehouseId || l.warehouseId == null || l.warehouseId === depotWarehouseId);

  const assigned = assignFleet({
    groups: groups.filter((g) => !pastDay.includes(g)),
    lorries: fleetLorries,
    drivers: dayPlan ? [] : drivers,
    helpers: dayPlan ? [] : helpers,
    config: { defaultMaxSets, defaultMaxRevenueSen, maxTripsPerLorryPerDay: parsed.data.maxTripsPerLorryPerDay },
    driverLeave,
    helperLeave,
  });

  const ruleFor = await loadRuleFor(c);

  const configured = !!c.env.GOOGLE_MAPS_API_KEY;
  const canRoute = configured || !!dayPlan;
  const startWarehouseId = dayFleet?.depotId ?? depotWarehouseId;
  const depotOut = canRoute && startWarehouseId ? await geocodeDepot(sb, c.env, startWarehouseId) : null;

  const stopInfo = (docNo: string) => {
    const row = ctx.soByDoc.get(docNo);
    const debtorName = ((row?.debtorName ?? row?.debtor_name) ?? null) as string | null;
    const buildingType = ((row?.buildingType ?? row?.building_type) ?? null) as string | null;
    const rule = ruleFor(buildingType);
    const address = row ? composeAddress(soAddressParts(row)) : '';
    return { debtorName, buildingType, address, rule };
  };

  const trips = [];
  for (const a of assigned.assignments) {
    const stops = a.orders.map((ref) => {
      const info = stopInfo(ref);
      return {
        ref,
        debtorName: info.debtorName,
        buildingType: info.buildingType,
        address: info.address,
        serviceMinutes: info.rule.service,
        earliestTime: minutesToTime(info.rule.earliest),
        latestTime: minutesToTime(info.rule.latest),
      };
    });

    let sequence: ReturnType<typeof buildSequenceProposal> | null = null;
    let routeReason: string | null = null;
    const ungeocoded: string[] = [];

    if (!canRoute) {
      routeReason = 'GOOGLE_MAPS_API_KEY not set — trip is crewed and grouped, no computed route';
    } else if (!depotOut) {
      routeReason = 'The warehouse address was not found on the map, so these stops are not in driving order. Check the address in Warehouses.';
    } else {
      const hits = await geocodeStops(sb, c.env, stops);
      ungeocoded.push(...hits.ungeocoded);
      const geocoded: Array<SequenceStopInput & { lat: number; lng: number }> = stops.flatMap((s) => {
        const hit = hits.found.get(s.ref);
        return hit ? [{ ref: s.ref, lat: hit.lat, lng: hit.lng, serviceMinutes: s.serviceMinutes, earliestMin: timeToMinutes(s.earliestTime), latestMin: timeToMinutes(s.latestTime) }] : [];
      });
      if (geocoded.length === 0) {
        routeReason = 'No address on this run was found on the map, so these stops are not in driving order.';
      } else {
        const merged = mergeStops(geocoded, (g) => addressKey(ctx.enrich.get(g.ref)!.zone, soAddressParts(ctx.soByDoc.get(g.ref)!)));
        const points: LatLngPoint[] = [{ lat: depotOut.lat, lng: depotOut.lng }, ...merged.stops.map((g) => ({ lat: g.lat, lng: g.lng }))];
        const matrix = dayPlan ? estimateMatrix(points) : await travelTimeMatrix(c.env, points, sb);
        if (!matrix.ok) {
          routeReason = matrix.reason ?? 'travel matrix unavailable';
        } else {
          const perStop = buildSequenceProposal({ departMin, stops: merged.stops, travelSeconds: matrix.durationSeconds, distanceMetres: matrix.distanceMetres });
          sequence = expandSequence(perStop, merged.members, geocoded);
        }
      }
    }

    trips.push({
      key: a.key,
      date: a.date,
      group: a.group,
      lorryId: a.lorryId,
      plate: a.plate,
      driverId: a.driverId,
      driverName: a.driverName,
      driverNote: dayFleet && !a.driverId ? dayFleet.noDriver.get(a.lorryId) ?? 'the usual driver is already on another lorry' : null,
      helperId: a.helperId,
      helperName: a.helperName,
      sets: a.sets,
      revenueSen: a.revenueSen,
      ceilingSets: a.ceilingSets,
      ceilingRevenueSen: a.ceilingRevenueSen,
      overCeiling: a.overCeiling,
      departTime,
      stops,
      sequence,
      routeReason,
      ungeocoded,
    });
  }

  return c.json({
    startDate,
    departTime,
    configured,
    usingDefaultZoneMap: ctx.usingDefault,
    depotWarehouseId: depotWarehouseId ?? null,
    depot: depotOut,
    lorryCount: fleetLorries.length,
    dispatchableCount: fleetLorries.filter((l) => l.dispatchable).length,
    trips,
    excludedLorries: assigned.excludedLorries,
    excludedDrivers,
    excludedHelpers,
    overflow: [
      ...assigned.overflow,
      ...pastDay.map((g) => ({ key: g.key, date: startDate, group: g.group, orders: g.orders, sets: g.sets, revenueSen: g.revenueSen, reason: 'own lorries are full on this day' })),
    ],
    carriers,
    unassigned: [
      ...ctx.unzoned.map((u) => ({ key: null as string | null, date: null as string | null, group: null as string | null, orders: [u.ref], reason: u.reason })),
      ...ctx.result.unassigned.map((u) => ({ key: null, date: null, group: null, orders: [u.ref], reason: u.reason })),
      ...assigned.unassigned,
    ],
  });
});


deliveryZones.post('/geoapify-plan', async (c) => {
  const sb = c.get('supabase');
  const apiKey = c.env.GEOAPIFY_KEY;
  if (!apiKey) return c.json({ configured: false, ok: false });
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = sequenceAssignSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const { soDocNos, depotWarehouseId } = parsed.data;
  const startDate = parsed.data.startDate ?? todayMY();
  const refuse = (reason: string) => c.json({ configured: true, ok: false, reason });

  const packed = await loadAndPack(c, { soDocNos, depotWarehouseId: depotWarehouseId ?? null, startDate, defaultMaxSets: parsed.data.defaultMaxSets ?? 10, defaultMaxRevenueSen: parsed.data.defaultMaxRevenueSen ?? 3_000_000, onlyLorryIds: null });
  if (!packed.ok) return c.json({ error: packed.error, reason: packed.reason }, packed.status);
  const { ctx } = packed;
  if (!depotWarehouseId) return refuse('pick a depot warehouse to plan from');
  const depot = await geocodeDepot(sb, c.env, depotWarehouseId);
  if (!depot) return refuse('depot could not be geocoded');

  const dayLorries = ctx.result.days.filter((d) => d.date === startDate).flatMap((d) => d.lorries);
  const ruleFor = await loadRuleFor(c);
  const stops = dayLorries.flatMap((l) => l.orders).map((ref) => {
    const row = ctx.soByDoc.get(ref)!;
    return { ref, address: composeAddress(soAddressParts(row)), serviceMinutes: ruleFor((row.buildingType ?? row.building_type ?? null) as string | null).service };
  });
  const hits = await geocodeStops(sb, c.env, stops);
  const located = stops.flatMap((s) => {
    const hit = hits.found.get(s.ref);
    return hit ? [{ ref: s.ref, lat: hit.lat, lng: hit.lng, serviceMinutes: s.serviceMinutes, earliestMin: null, latestMin: null }] : [];
  });
  if (located.length === 0) return refuse('no stop could be geocoded');
  const merged = mergeStops(located, (g) => addressKey(ctx.enrich.get(g.ref)!.zone, soAddressParts(ctx.soByDoc.get(g.ref)!)));
  const lorryIds = [...new Set(dayLorries.map((l) => l.lorryId))];

  const outcome = await planWithQuota(sb, apiKey, buildPlanBody({ warehouse: depot, lorryIds, stops: merged.stops }), new Date());
  if (!outcome.ok) return refuse(outcome.reason);
  return c.json({
    configured: true,
    ok: true,
    lorries: outcome.routes.map((r) => ({ lorryId: lorryIds[r.agentIndex], refs: expandRefs(r.stopIds, merged.members) })),
    unrouted: expandRefs(outcome.unrouted, merged.members),
    notPlanned: [
      ...ctx.result.days.filter((d) => d.date !== startDate).flatMap((d) => d.lorries.flatMap((l) => l.orders)),
      ...ctx.result.unassigned.map((u) => u.ref),
    ],
    ungeocoded: hits.ungeocoded,
  });
});


const LOCK_COLS = 'id, warehouse_id, delivery_date, notes, locked_by, locked_at';
function lockOut(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    warehouseId: (r.warehouseId ?? r.warehouse_id ?? null) as string | null,
    deliveryDate: String((r.deliveryDate ?? r.delivery_date) ?? '').slice(0, 10),
    notes: (r.notes ?? null) as string | null,
    lockedBy: (r.lockedBy ?? r.locked_by ?? null) as string | null,
    lockedAt: (r.lockedAt ?? r.locked_at ?? null) as string | null,
  };
}

deliveryZones.get('/locks', async (c) => {
  const sb = c.get('supabase');
  const warehouseId = c.req.query('warehouseId');
  const from = c.req.query('from');
  const to = c.req.query('to');
  let q = scopeToCompany(sb.from('delivery_day_locks').select(LOCK_COLS), c).order('delivery_date', { ascending: true });
  if (warehouseId) q = q.eq('warehouse_id', warehouseId);
  if (from && ISO_DATE.test(from)) q = q.gte('delivery_date', from);
  if (to && ISO_DATE.test(to)) q = q.lte('delivery_date', to);
  const { data, error } = await q;
  if (error) return c.json({ error: 'fetch_failed', reason: error.message }, 500);
  return c.json({ locks: ((data ?? []) as Array<Record<string, unknown>>).map(lockOut) });
});

const lockSchema = z.object({
  deliveryDate: z.string().regex(ISO_DATE),
  warehouseId: z.guid().nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
});

deliveryZones.post('/locks', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const parsed = lockSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'invalid_body', issues: parsed.error.issues }, 400);
  const p = parsed.data;
  const user = c.get('user') as { id?: string } | null;

  const sb = c.get('supabase');
  const row = { company_id: co.companyId, warehouse_id: p.warehouseId ?? null, delivery_date: p.deliveryDate, notes: p.notes ?? null, locked_by: user?.id ?? null };
  let existingId: string | null = null;
  if (row.warehouse_id == null) {
    const { data: found, error: findErr } = await scopeToCompany(sb.from('delivery_day_locks').select('id'), c)
      .is('warehouse_id', null).eq('delivery_date', p.deliveryDate).maybeSingle();
    if (findErr) return c.json({ error: 'lock_failed', reason: findErr.message }, 500);
    existingId = (found?.id as string | undefined) ?? null;
  }
  const { data, error } = existingId
    ? await scopeToCompany(sb.from('delivery_day_locks').update({ notes: row.notes, locked_by: row.locked_by }), c).eq('id', existingId).select(LOCK_COLS).single()
    : await sb.from('delivery_day_locks').upsert(row, { onConflict: 'company_id,warehouse_id,delivery_date' }).select(LOCK_COLS).single();
  if (error) {
    if (error.code === '42501') return c.json({ error: 'forbidden', reason: error.message }, 403);
    return c.json({ error: 'lock_failed', reason: error.message }, 500);
  }
  return c.json({ lock: lockOut(data as Record<string, unknown>) }, 201);
});

deliveryZones.delete('/locks/:id', async (c) => {
  const id = c.req.param('id');
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const sb = c.get('supabase');
  const { data: deleted, error } = await scopeToCompanyId(
    sb.from('delivery_day_locks').delete().eq('id', id),
    co.companyId,
  ).select('id').maybeSingle();
  if (error) {
    if (error.code === '42501') return c.json({ error: 'forbidden', reason: error.message }, 403);
    return c.json({ error: 'unlock_failed', reason: error.message }, 500);
  }
  if (!deleted) return c.json(NOT_THIS_COMPANY, 404);
  return c.json({ ok: true });
});

export default deliveryZones;
