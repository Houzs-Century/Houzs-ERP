import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { scopeToAllowedCompanies } from '../lib/companyScope';
import { resolveDeliveryScope, scopeMatchesAssignment, type CrewAssignment } from '../lib/deliveryScope';
import { lorryPlatesByIds } from '../lib/lorry-plate-lookup';
import { ASSR_LEG_BY_STOP } from '../lib/assr-board-scope';
import { userPhasesOfProject, type ProjectCrewRow } from '../../services/projects';
import { doProblemFlow } from '../lib/delivery-problems';
import { todayMyt } from '../lib/my-time';
import { salesRepDoBlocked } from '../lib/so-self-scope';

const NOT_YOUR_JOB = "You can only update a delivery job assigned to you.";

export async function fetchDoCrewAssignment(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  doId: string,
): Promise<CrewAssignment> {
  const [doRes, crewRes] = await Promise.all([
    sb.from('delivery_orders').select('driver_id').eq('id', doId).maybeSingle(),
    sb.from('delivery_order_crew').select('driver_1_id, driver_2_id, helper_1_id, helper_2_id, lorry_plate').eq('do_id', doId).maybeSingle(),
  ]);
  const d = (doRes?.data ?? {}) as Record<string, unknown>;
  const cr = (crewRes?.data ?? {}) as Record<string, unknown>;
  return {
    driverIds: [
      (d.driverId ?? d.driver_id) as string | null,
      (cr.driver1Id ?? cr.driver_1_id) as string | null,
      (cr.driver2Id ?? cr.driver_2_id) as string | null,
    ],
    helperIds: [
      (cr.helper1Id ?? cr.helper_1_id) as string | null,
      (cr.helper2Id ?? cr.helper_2_id) as string | null,
    ],
    // The DO's lorry plate (delivery_order_crew mirrors the trip's plate), for
    // the lorry-plate scope arm (owner 2026-11-28): a lorry account PODs every stop on its plate.
    lorryPlate: (cr.lorryPlate ?? cr.lorry_plate ?? null) as string | null,
  };
}

export const doPodContextHandler = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  const sb = c.get('supabase');
  const doRef = c.req.param('doRef') ?? '';
  const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(doRef);
  const { data: header, error } = await scopeToAllowedCompanies(
    sb.from('delivery_orders')
      .select('id, do_number, so_doc_no, debtor_name, status, phone, city, state, customer_state, arrival_at, departure_at, pod_r2_key, company_id')
      .eq(byId ? 'id' : 'do_number', doRef),
    c,
  ).maybeSingle();
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  if (!header) return c.json({ error: 'not_found', reason: 'This delivery order could not be found.' }, 404);
  const doId = (header as { id: string }).id;
  const scope = await resolveDeliveryScope(sb, c.get('houzsUser'));
  if (scope.mode !== 'all' && !scopeMatchesAssignment(scope, await fetchDoCrewAssignment(sb, doId)))
    return c.json({ error: 'not_your_job', reason: NOT_YOUR_JOB }, 403);
  const { data: items, error: itemsErr } = await sb.from('delivery_order_items')
    .select('id, so_item_id, description, description2, item_code, qty')
    .eq('delivery_order_id', doId)
    .order('line_no', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: true });
  if (itemsErr) return c.json({ error: 'load_failed', reason: itemsErr.message }, 500);
  const soItemIds = (items ?? []).map((i: { so_item_id: string | null }) => i.so_item_id).filter(Boolean) as string[];
  const cancelledSoItems = new Set<string>();
  if (soItemIds.length) {
    const { data: soItems, error: soErr } = await sb.from('mfg_sales_order_items')
      .select('id').in('id', soItemIds).eq('cancelled', true);
    if (soErr) return c.json({ error: 'load_failed', reason: soErr.message }, 500);
    for (const s of soItems ?? []) cancelledSoItems.add((s as { id: string }).id);
  }
  const flow = await doProblemFlow(sb, (header as { company_id: number | null }).company_id, todayMyt());
  return c.json({
    deliveryOrder: header,
    items: (items ?? []).map((i: { so_item_id: string | null }) => ({ ...i, cancelled: !!i.so_item_id && cancelledSoItems.has(i.so_item_id) })),
    problemFlow: flow.ok ? flow.value : null,
  });
};

export { ASSR_LEG_BY_STOP };
export async function ownServiceAndProjectRowKeys(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any,
  projectCrewById: ReadonlyMap<number, ProjectCrewRow>,
  scope: { driverIds: ReadonlySet<string>; helperIds: ReadonlySet<string>; lorryPlates?: ReadonlySet<string> },
  userId: number,
  crewNames: readonly string[],
  rows: Array<{ row_type: string; so_doc_no: string; assr_id?: number | null; job_kind?: string | null; dp_job_type?: string | null }>,
): Promise<Set<string>> {
  const own = new Set<string>();
  const assrRows = rows.filter((r) => r.row_type === 'assr' && r.assr_id != null);
  if (assrRows.length) {
    const ids = [...new Set(assrRows.map((r) => Number(r.assr_id)))];
    const { data: stops, error } = await sb.from('trip_stops').select('assr_case_id, stop_type, trip_id').in('assr_case_id', ids);
    if (error) throw new Error(error.message);
    const tripIds = [...new Set(((stops ?? []) as Array<{ trip_id: string | null }>).map((s) => s.trip_id).filter(Boolean))];
    const { data: trips, error: tErr } = tripIds.length
      ? await sb.from('trips').select('id, driver_id, helper_1_id, helper_2_id, lorry_id').in('id', tripIds)
      : { data: [], error: null };
    if (tErr) throw new Error(tErr.message);
    // A lorry account sees its own ASSR legs by PLATE too, trip.lorry_id → plate (owner 2026-11-28).
    const selfScope = { mode: 'self' as const, driverIds: scope.driverIds, helperIds: scope.helperIds, lorryPlates: scope.lorryPlates ?? new Set<string>() };
    const plateByTrip = selfScope.lorryPlates.size
      ? await lorryPlatesByIds(sb, ((trips ?? []) as Array<{ lorry_id?: string | null }>).map((t) => t.lorry_id ?? null))
      : new Map<string, string>();
    const mine = new Set(((trips ?? []) as Array<Record<string, string | null>>)
      .filter((t) => scopeMatchesAssignment(selfScope, {
        driverIds: [t.driver_id ?? null], helperIds: [t.helper_1_id ?? null, t.helper_2_id ?? null],
        lorryPlate: t.lorry_id ? plateByTrip.get(String(t.lorry_id)) ?? null : null,
      })).map((t) => t.id));
    const ownLegs = new Set(((stops ?? []) as Array<{ assr_case_id: number; stop_type: string; trip_id: string | null }>)
      .filter((s) => s.trip_id && mine.has(s.trip_id))
      .map((s) => `${s.assr_case_id}#${ASSR_LEG_BY_STOP[s.stop_type] ?? ''}`));
    for (const r of assrRows) if (ownLegs.has(`${r.assr_id}#${r.job_kind}`)) own.add(r.so_doc_no);
  }
  const projectRows = rows.filter((r) => r.row_type === 'project' && r.so_doc_no.startsWith('PRJ:'));
  if (projectRows.length && Number.isFinite(userId)) {
    const ids = [...new Set(projectRows.map((r) => Number(r.so_doc_no.slice(4).split('#')[0])))].filter(Number.isFinite);
    /* Crew membership = the project module's canonical rule (scalar user id OR a
       name in the setup/dismantle crew JSON the per-lorry editor writes). The old
       id-only match here dropped every driver crewed by name — they never saw
       their own Setup/Dismantle on the run-sheet. company-scope: project ids are
       already on the caller's board, read across companies on purpose (fleet is
       shared). */
    const phasesById = new Map<number, ReadonlyArray<'setup' | 'dismantle'>>();
    for (const id of ids) {
      const crew = projectCrewById.get(id);
      phasesById.set(id, crew ? userPhasesOfProject(crew, userId, crewNames) : []);
    }
    for (const r of projectRows) {
      const [id, leg] = r.so_doc_no.slice(4).split('#');
      const phase = leg === 'SETUP' ? 'setup' : 'dismantle';
      if (phasesById.get(Number(id))?.includes(phase)) own.add(r.so_doc_no);
    }
  }
  return own;
}

export const doPodPhotoHandler = async (c: Context<{ Bindings: Env; Variables: Variables }>) => {
  const sb = c.get('supabase');
  if (await salesRepDoBlocked(c, c.req.param('id') ?? '')) return c.json({ error: 'not_found' }, 404);
  const { data, error } = await scopeToAllowedCompanies(
    sb.from('delivery_orders').select('pod_r2_key, pod_photo_keys').eq('id', c.req.param('id') ?? ''), c,
  ).maybeSingle();
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const row = data as { pod_r2_key: string | null; pod_photo_keys: string[] | null } | null;
  const keys = row?.pod_photo_keys?.length ? row.pod_photo_keys : row?.pod_r2_key ? [row.pod_r2_key] : [];
  const key = keys[Number(c.req.param('n') ?? 0)];
  if (!key) return c.json({ error: 'not_found', reason: 'This delivery order has no POD photo.' }, 404);
  const obj = await c.env.POD_BUCKET.get(key);
  if (!obj) return c.json({ error: 'not_found', reason: 'The POD photo file is missing from storage.' }, 404);
  return podPhotoResponse(obj);
};

export function podPhotoResponse(obj: R2ObjectBody): Response {
  const headers: Record<string, string> = {
    'content-type': obj.httpMetadata?.contentType ?? 'image/jpeg',
    'cache-control': 'private, max-age=300',
  };
  if (obj.uploaded instanceof Date) headers['last-modified'] = obj.uploaded.toUTCString();
  return new Response(obj.body, { headers });
}
