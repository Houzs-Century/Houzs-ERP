import { lorryDosOnly } from '../lib/delivery-type';
import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { scopeToAllowedCompanies } from '../lib/companyScope';
import { assrLegGuardSql } from '../lib/assr-board-scope';
import { todayMyt } from '../lib/my-time';
import { CREW_CHECK_MAX, firstSettled, onTheRoad, parseBoardRowRef, parseCrewCheckRows, shapeCrewHistory, stopTypesForJob, type BoardRowRef, type CrewLogRow } from '../lib/crew-history';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every other route helper
type Sb = any;

type Resolved = { logFilter: (q: Sb) => Sb; tripIds: string[] };

async function resolveRow(c: Ctx, sb: Sb, ref: BoardRowRef): Promise<Resolved | null> {
  if (ref.type === 'so') {
    const { data, error } = await scopeToAllowedCompanies(
      lorryDosOnly<Sb>(sb.from('delivery_orders').select('id').eq('so_doc_no', ref.docNo)), c);
    if (error) throw new Error(error.message);
    const doIds = ((data ?? []) as Array<{ id: string }>).map((d) => String(d.id)).filter((id) => !ref.doId || id === ref.doId);
    if (!doIds.length) return { logFilter: (q) => q.eq('do_id', '00000000-0000-0000-0000-000000000000'), tripIds: [] };
    const { data: stops, error: sErr } = await sb.from('trip_stops').select('trip_id').in('do_id', doIds);
    if (sErr) throw new Error(sErr.message);
    return { logFilter: (q) => q.in('do_id', doIds), tripIds: ((stops ?? []) as Array<{ trip_id: string }>).map((s) => String(s.trip_id)) };
  }
  if (ref.type === 'assr') {
    const legCase = await c.env.DB.prepare(assrLegGuardSql(c)).bind(ref.caseId).first();
    if (!legCase) return null;
    let legId: number | null = null;
    if (ref.seq > 1) {
      // company-scope: the case id was company-checked by assrLegGuardSql above.
      const leg = (await c.env.DB.prepare(
        `SELECT id FROM assr_case_legs WHERE assr_id = ? AND leg_type = ? AND seq = ?`,
      ).bind(ref.caseId, ref.jobKind, ref.seq).first()) as { id: number } | null;
      if (!leg) return null;
      legId = Number(leg.id);
    }
    const types = stopTypesForJob(ref.jobKind);
    const byLeg = (q: Sb) => (legId == null ? q.is('assr_leg_id', null) : q.eq('assr_leg_id', legId));
    let stopsQ = sb.from('trip_stops').select('trip_id').eq('assr_case_id', ref.caseId).in('stop_type', types);
    stopsQ = byLeg(stopsQ);
    const { data: stops, error } = await stopsQ;
    if (error) throw new Error(error.message);
    return {
      logFilter: (q) => byLeg(q.eq('assr_case_id', ref.caseId).in('stop_type', types)),
      tripIds: ((stops ?? []) as Array<{ trip_id: string }>).map((s) => String(s.trip_id)),
    };
  }
  const { data, error } = await scopeToAllowedCompanies(
    sb.from('dp_orders').select('id, trip_id').eq('id', ref.dpId), c).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const tripId = (data as { trip_id: string | null }).trip_id;
  return { logFilter: (q) => q.eq('dp_order_id', ref.dpId), tripIds: tripId ? [String(tripId)] : [] };
}

type CrewState = { onTheRoad: boolean; settledPeriod: string | null };

async function crewStateOf(c: Ctx, sb: Sb, runIds: string[]): Promise<CrewState> {
  const tripIds = [...new Set(runIds)];
  if (!tripIds.length) return { onTheRoad: false, settledPeriod: null };
  // company-scope: run ids come from the company-checked row's own stops.
  const { data, error } = await sb.from('trips').select('status, trip_date').in('id', tripIds);
  if (error) throw new Error(error.message);
  // company-scope: same run ids; the function only reads hr_payslips.
  const res = await c.env.DB.prepare(
    `SELECT scm.fn_trip_pay_settled(t.company_id, t.trip_date) AS per FROM scm.trips t
      WHERE t.id::text IN (${tripIds.map(() => '?').join(', ')}) AND t.status::text <> 'CANCELLED'`,
  ).bind(...tripIds).all();
  return {
    onTheRoad: onTheRoad(data as Array<{ status: string | null; trip_date: string | null }>, todayMyt()),
    settledPeriod: firstSettled(res.results as Array<{ per: string | null }>),
  };
}

/** POST /delivery-planning/crew-check { rows: [{ type, id, jobKind?, seq? }] } (at most
 *  CREW_CHECK_MAX) — per row, in order: whether its driver set off today and its
 *  approved trip-pay month, or null when the row is unknown or unreadable. The board
 *  asks this before a crew change; it reads no history. */
export async function crewCheckHandler(c: Ctx) {
  let body: { rows?: unknown } | null;
  try { body = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const refs = parseCrewCheckRows(body?.rows);
  if (!refs) return c.json({ error: 'bad_rows', reason: `rows: 1 to ${CREW_CHECK_MAX} board rows` }, 400);
  const sb = c.get('supabase');
  const results: Array<CrewState | null> = [];
  for (let i = 0; i < refs.length; i += 10) {
    results.push(...await Promise.all(refs.slice(i, i + 10).map(async (ref) => {
      if (!ref) return null;
      try {
        const row = await resolveRow(c, sb, ref);
        return row ? await crewStateOf(c, sb, row.tripIds) : null;
      } catch { return null; }
    })));
  }
  return c.json({ results });
}

/** GET /delivery-planning/crew-history?type=so|assr|dp&id=…[&jobKind=&seq=] — who
 *  changed this board row's driver / helper / lorry and when (scm.crew_change_log),
 *  plus whether its driver has already set off today (the board warns before a change). */
export async function crewHistoryHandler(c: Ctx) {
  const ref = parseBoardRowRef(c.req.query());
  if (!ref) return c.json({ error: 'bad_row', reason: 'type (so | assr | dp) and id are required' }, 400);
  const sb = c.get('supabase');
  let row: Resolved | null;
  try { row = await resolveRow(c, sb, ref); } catch (e) {
    return c.json({ error: 'read_failed', reason: String((e as Error).message).slice(0, 200) }, 500);
  }
  if (!row) return c.json({ error: 'not_found' }, 404);

  // company-scope: the row (SO's DOs, service case, DP job) was company-checked in resolveRow; the log is filtered to that row.
  const { data: logRows, error: logErr } = await row.logFilter(
    sb.from('crew_change_log').select('id, changed_at, actor_user_id, seat, from_name, to_name'),
  ).order('id', { ascending: false }).limit(200);
  if (logErr) return c.json({ error: 'read_failed', reason: logErr.message }, 500);


  const rows = (logRows ?? []) as CrewLogRow[];
  const actorIds = [...new Set(rows.map((r) => r.actor_user_id).filter((x): x is number => x != null).map(Number))];
  const names = new Map<number, string>();
  if (actorIds.length) {
    const res = await c.env.DB.prepare(`SELECT id, name FROM users WHERE id IN (${actorIds.map(() => '?').join(', ')})`)
      .bind(...actorIds).all();
    for (const u of res.results as Array<{ id: number; name: string | null }>) if (u.name) names.set(Number(u.id), u.name);
  }
  let state: CrewState;
  try { state = await crewStateOf(c, sb, row.tripIds); } catch (e) {
    return c.json({ error: 'read_failed', reason: String((e as Error).message).slice(0, 200) }, 500);
  }
  return c.json({ entries: shapeCrewHistory(rows, names), ...state });
}
