// Delivery Planning board — OPEN-TIME read kick-off.
//
// The board assembles ~1,450 live-delivery SO rows per open (owner 2026-10-20
// "开得慢"). Four of its per-SO reads — live balance, line readiness, deliverable
// sums, and DOs — depend only on docNos and on nothing from one another, yet used
// to run as four SERIAL DB round-trips (over ~1,450 docs + ~7k lines), the bulk of
// the open latency. This kicks all four off together so they run CONCURRENTLY; the
// handler still awaits and processes each at its original site, so the assembled
// board is byte-identical — only the waiting is shared. They also overlap the
// product-catalog sub-reads the handler runs between them.
//
// Lives in its own module so the already-oversized delivery-planning.ts does not
// grow (file-size gate); it is pure (sb + docNos -> four in-flight promises) and
// is exercised end-to-end by delivery-planning.board.test.ts through the handler.
import type { Context } from 'hono';
import { chunkIn, paginateAll } from './paginate-all';
import { boardDeliverableByDoc } from './board-deliverable';
import { companyCodeMap, scopeToAllowedCompanies } from './companyScope';
import { lorryDosOnly } from './delivery-type';
import { assrBoardBandSql, assrBoardUnionSql, type AssrBoardUnionRow } from './assr-board-scope';
import { assrExtraLegsSql, synthExtraLegCase, type AssrExtraLegRow } from './assr-extra-legs';
import { caseIdsOf, ownAssrLegs, ownDpTrips, type OwnJobs } from './delivery-board-own-jobs';
import { fillDpRowsPostcode } from './postcode-from-address';
import { eager } from './concurrency';
import { noteDegradedRead } from './read-failure';
import { attachDeliveryOrders } from '../../services/assr';
import { crewNamesOfUser } from '../../services/crewNames';
import { PROJECT_VENUE_COLS, PROJECT_VENUE_JOIN } from './project-venue-join';
import { bandDateRanges, dpBandFilter, type BandNo } from './delivery-board-window';
import type { ProjectCrewRow } from '../../services/projects';
import type { DeliveryOrderExecRow } from '../routes/delivery-planning-fields';
import type { Env, Variables } from '../env';

export function kickOffBoardReads(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sb is the scm service client, mirrored from boardDeliverableByDoc
  sb: any,
  docNos: string[],
  display: boolean,
) {
  const liveBalanceReadP = chunkIn<{ doc_no: string | null; balance_sen_live: number | null }>(display ? docNos : [], (batch, from, to) =>
    sb.from('mfg_sales_orders_with_payment_totals')
      .select('doc_no, balance_sen_live')
      .in('doc_no', batch).order('doc_no').range(from, to),
  );
  const itemRowsReadP = chunkIn<{
    doc_no: string; item_group: string | null; item_code: string | null;
    stock_status: string | null; cancelled: boolean | null; warehouse_id: string | null;
    branding: string | null; created_at: string | null;
  }>(docNos, (batch, from, to) =>
    sb.from('mfg_sales_order_items')
      .select('doc_no, item_group, item_code, stock_status, cancelled, warehouse_id, branding, created_at')
      .in('doc_no', batch)
      .eq('cancelled', false)
      .order('doc_no')
      .order('line_no', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: true })
      .range(from, to),
  );
  const deliverableReadP = boardDeliverableByDoc(sb, docNos).then(
    (r) => ({ ok: r } as const),
    (e) => ({ err: e } as const),
  );
  const doRowsReadP = chunkIn<DeliveryOrderExecRow>(docNos, (batch, from, to) =>
    lorryDosOnly(sb.from('delivery_orders')
      .select(!display ? 'id, so_doc_no, status, amended_delivery_date' : 'id, do_number, so_doc_no, status, driver_id, driver_name, vehicle, delivery_state, customer_delivery_date, do_date, delivered_at, pod_r2_key, pod_lat, time_range, time_confirmed, arrival_at, departure_at, shipout_date, amended_delivery_date, customer_delivered_date, eta_arriving_port, delivery_substatus, arrives_em_warehouse_date, em_delivery_status, consignment_no, vessel_voyage, etd_port_klang, bs_delivery_date, esb_remarks, bs_remarks, ctn, em_delivered_date')
      .in('so_doc_no', batch)).order('created_at').order('id').range(from, to),
  );
  return { liveBalanceReadP, itemRowsReadP, deliverableReadP, doRowsReadP };
}

type CrewPersonJson = { name?: unknown; phone?: unknown };
export function flattenProjectCrew(json: string | null): {
  drivers: Array<{ name: string; phone: string | null }>;
  helpers: string[];
  plates: string[];
} {
  const empty = { drivers: [] as Array<{ name: string; phone: string | null }>, helpers: [] as string[], plates: [] as string[] };
  if (!json) return empty;
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { return empty; }
  if (!parsed || typeof parsed !== 'object') return empty;
  const obj = parsed as Record<string, unknown>;
  const nameOf = (p: CrewPersonJson): string => (typeof p.name === 'string' ? p.name.trim() : '');
  const phoneOf = (p: CrewPersonJson): string | null => (typeof p.phone === 'string' && p.phone.trim() ? p.phone.trim() : null);
  const drivers: Array<{ name: string; phone: string | null }> = [];
  const helpers: string[] = [];
  const plates: string[] = [];
  const lorryCrew = Array.isArray(obj.lorry_crew) ? (obj.lorry_crew as Array<Record<string, unknown>>) : [];
  if (lorryCrew.length) {
    for (const l of lorryCrew) {
      const plate = typeof l.plate === 'string' ? l.plate.trim() : '';
      if (plate) plates.push(plate);
      for (const d of (Array.isArray(l.drivers) ? (l.drivers as CrewPersonJson[]) : [])) { const n = nameOf(d); if (n) drivers.push({ name: n, phone: phoneOf(d) }); }
      for (const h of (Array.isArray(l.helpers) ? (l.helpers as CrewPersonJson[]) : [])) { const n = nameOf(h); if (n) helpers.push(n); }
    }
  } else {
    for (const d of (Array.isArray(obj.drivers) ? (obj.drivers as CrewPersonJson[]) : [])) { const n = nameOf(d); if (n) drivers.push({ name: n, phone: phoneOf(d) }); }
    for (const h of (Array.isArray(obj.helpers) ? (obj.helpers as CrewPersonJson[]) : [])) { const n = nameOf(h); if (n) helpers.push(n); }
    for (const pl of (Array.isArray(obj.lorries) ? (obj.lorries as unknown[]) : [])) { if (typeof pl === 'string' && pl.trim()) plates.push(pl.trim()); }
  }
  return { drivers, helpers, plates };
}

const PROJECT_ON_BOARD_WHERE =
  `WHERE p.archived_at IS NULL
          AND p.status = 'confirmed'
          AND (p.setup_start_at IS NOT NULL OR p.dismantle_start_at IS NOT NULL)`;

const PROJECT_UNION_SQL =
  `SELECT p.id AS id, p.code AS code, p.name AS name, p.brand AS brand, p.company_id AS company_id,
              p.venue AS venue, p.venue_address AS venue_address, p.state AS state,
              p.setup_start_at     AS setup_start_at,
              p.dismantle_start_at AS dismantle_start_at,
              p.setup_crew     AS setup_crew,
              p.dismantle_crew AS dismantle_crew,
              p.delivery_remark AS delivery_remark,
              p.setup_driver_user_id AS setup_driver_user_id, p.setup_helper_1_id AS setup_helper_1_id, p.setup_helper_2_id AS setup_helper_2_id,
              p.dismantle_driver_user_id AS dismantle_driver_user_id, p.dismantle_helper_1_id AS dismantle_helper_1_id, p.dismantle_helper_2_id AS dismantle_helper_2_id,
              ${PROJECT_VENUE_COLS},
              sd.name  AS setup_driver_name,     sl.plate AS setup_lorry_plate,
              dd.name  AS dismantle_driver_name, dl.plate AS dismantle_lorry_plate
         FROM projects p
         ${PROJECT_VENUE_JOIN}
         LEFT JOIN users   sd ON sd.id = p.setup_driver_user_id
         LEFT JOIN lorries sl ON sl.id = p.setup_lorry_id
         LEFT JOIN users   dd ON dd.id = p.dismantle_driver_user_id
         LEFT JOIN lorries dl ON dl.id = p.dismantle_lorry_id
        ${PROJECT_ON_BOARD_WHERE}`;

const PROJECT_COUNT_SQL =
  `SELECT p.id AS id, COALESCE(p.state, pv.state) AS state, p.setup_start_at AS setup_start_at, p.dismantle_start_at AS dismantle_start_at
         FROM projects p
         ${PROJECT_VENUE_JOIN}
        ${PROJECT_ON_BOARD_WHERE}`;

/**
 * Whether a project leg is on the board yet: from the Monday of the week before
 * the leg's own week (Monday to Sunday), and for good once it is past. A setup
 * on Friday 18 Dec is listed from Monday 7 Dec.
 */
export function projectLegOnBoard(legDate: string, today: string): boolean {
  const t = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(t)) return true;
  const daysToSunday = (7 - new Date(t).getUTCDay()) % 7;
  const endOfNextWeek = new Date(t + (daysToSunday + 7) * 86_400_000).toISOString().slice(0, 10);
  return legDate <= endOfNextWeek;
}

/**
 * The board's project read, narrowed for bands 1-4 to projects with a leg date
 * (the text's first 10 characters, as the board slices it) inside the band's
 * ranges. A superset of what bandRows keeps: a leg string that is no valid date
 * still lands in band 5 there, so band 5 and the whole board read every project.
 */
export function projectUnionSql(band: BandNo | null, today: string, display: boolean): { sql: string; binds: string[] } {
  const ranges = band == null ? null : bandDateRanges(band, today).inside;
  if (!ranges) return { sql: display ? PROJECT_UNION_SQL : PROJECT_COUNT_SQL, binds: [] };
  const legIn = ranges.flatMap(() => ['substr(p.setup_start_at, 1, 10) BETWEEN ? AND ?', 'substr(p.dismantle_start_at, 1, 10) BETWEEN ? AND ?']);
  return {
    sql: `${PROJECT_UNION_SQL}\n          AND (${legIn.join(' OR ')})`,
    binds: ranges.flatMap(([lo, hi]) => [lo, hi, lo, hi]),
  };
}

export type ProjectBoardRow = ProjectCrewRow & {
  id: number | null; code: string | null; name: string | null; brand: string | null; company_id: number | null;
  venue: string | null; venue_address: string | null; state: string | null;
  setup_start_at: string | null; dismantle_start_at: string | null;
  delivery_remark: string | null;
  venue_postcode: string | null; venue_city: string | null; venue_state: string | null;
  setup_driver_name: string | null; setup_lorry_plate: string | null;
  dismantle_driver_name: string | null; dismantle_lorry_plate: string | null;
};

const ASSR_COUNT_COLS = ['assr_no', 'status', 'stage', 'sub_status', 'closed_at', 'archived_at',
  'pickup_by', 'pickup_pic', 'customer_pickup_at', 'sched_pickup_date', 'actual_pickup_at', 'pickup_cancelled_at',
  'inspection_by', 'inspection_visit_at', 'sched_inspection_date', 'actual_inspection_at', 'inspection_cancelled_at',
  'delivery_by', 'do_date', 'sched_delivery_date', 'actual_delivery_at', 'delivery_cancelled_at',
  'addr4', 'case_state', 'so_state', 'so_country'].join(', ');

/** The sub-boards were deliberately not read (row refresh); not a failure to log. */
export const SUB_BOARD_SKIPPED = new Error('sub-board skipped for a row refresh');

export function kickOffSubBoardReads(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- sb is the scm service client, as in kickOffBoardReads
  sb: any,
  recentClosedSince: string,
  skip: boolean,
  band: BandNo | null,
  today: string,
  display: boolean,
  own: OwnJobs | null,
) {
  const nobody: ReadonlySet<string> = new Set();
  if (skip) {
    const none = Promise.resolve({ err: SUB_BOARD_SKIPPED } as const);
    return { assrCasesP: none, dpRowsP: none, projRowsP: none, mineP: eager(Promise.resolve({ assrLegs: nobody, dpTripIds: nobody, crewNames: [] as string[] })) };
  }
  const knownCases = own?.known ? [...caseIdsOf(own.assrLegs)] : null;
  const onlyKnown = knownCases ? `\n          AND assr_cases.id IN (${knownCases.map(Number).join(', ')})` : '';
  const noAssr = knownCases?.length === 0;
  const assrRowsP = (async () => {
    try {
      if (noAssr) return { ok: [] as AssrBoardUnionRow[] } as const;
      const { sql, binds } = assrBoardBandSql(`${assrBoardUnionSql(c, recentClosedSince)}${onlyKnown}`, band, today);
      const text = display ? `${sql} ORDER BY assr_cases.id` : `SELECT ${ASSR_COUNT_COLS} FROM (${sql}) cases`;
      const stmt = c.env.DB.prepare(text);
      return { ok: (await (binds.length ? stmt.bind(...binds) : stmt).all<AssrBoardUnionRow>()).results } as const;
    } catch (e) { return { err: e } as const; }
  })();

  const assrExtraP = (async () => {
    try {
      if (noAssr) return [];
      return (await c.env.DB.prepare(`${assrExtraLegsSql(c, recentClosedSince)}${onlyKnown} ORDER BY l.id`).all<AssrExtraLegRow>()).results;
    } catch (e) { noteDegradedRead('assr_extra_legs', e); return []; }
  })();

  const assrLegsP = eager(assrRowsP.then(async (r) =>
    (!own || 'err' in r ? nobody : ownAssrLegs(sb, own, [...r.ok, ...await assrExtraP].flatMap((a) => (a.id == null ? [] : [Number(a.id)]))))));

  const assrCasesP = (async () => {
    try {
      const rows = await assrRowsP;
      if ('err' in rows) return { err: rows.err } as const;
      const extra = await assrExtraP;
      const mine = own ? caseIdsOf((await assrLegsP)()) : null;
      const shown = <T extends { id: number | null }>(all: T[]) => (mine ? all.filter((a) => mine.has(Number(a.id))) : all);
      const columnRows = shown(rows.ok);
      const extraRaw = shown(extra);
      const extraRows = extraRaw.map(synthExtraLegCase);
      const codeMap = companyCodeMap(c);
      const cases = [...columnRows, ...extraRows];
      for (const a of cases) a.company_code = codeMap.get(Number(a.company_id)) ?? null;
      if (display) await attachDeliveryOrders(c.env, cases);
      return { ok: { columnRows, extraRows, extraRaw } } as const;
    } catch (e) { return { err: e } as const; }
  })();

  const dpReadP = (async () => {
    try {
      if (own?.known && own.dpTripIds.size === 0) return { ok: [] as Array<Record<string, unknown>> } as const;
      const dpRes = await paginateAll<Record<string, unknown>>((from, to) => scopeToAllowedCompanies(
        dpBandFilter(sb.from('dp_orders')
          .select('id, dp_no, job_type, party_name, contact_name, contact_phone, address1, address2, address3, address4, city, postcode, state, requested_date, status, trip_id, delivery_message_status, time_range, remark, from_name')
          .is('so_doc_no', null).is('assr_case_id', null).is('do_id', null)
          // Keep CANCELLED off the board, but KEEP DELIVERED (owner 2026-10-21: a
          // finished DP job belongs on the Delivered tab, not hidden).
          .neq('status', 'CANCELLED'), band, today)
          .order('id'),
        c,
      ).range(from, to));
      if (dpRes.error) throw dpRes.error;
      return { ok: dpRes.data ?? [] } as const;
    } catch (e) { return { err: e } as const; }
  })();

  const dpTripsP = eager(dpReadP.then((r) =>
    (!own || 'err' in r ? nobody : ownDpTrips(sb, own, r.ok.flatMap((d) => (d.trip_id ? [String(d.trip_id)] : []))))));

  const dpRowsP = (async () => {
    try {
      const read = await dpReadP;
      if ('err' in read) return { err: read.err } as const;
      const mine = own ? (await dpTripsP)() : null;
      const rows = mine ? read.ok.filter((d) => mine.has(String(d.trip_id ?? ''))) : read.ok;
      await fillDpRowsPostcode(sb, rows);
      return { ok: rows } as const;
    } catch (e) { return { err: e } as const; }
  })();

  const projRowsP = (async () => {
    try {
      const { sql, binds } = projectUnionSql(band, today, display);
      const stmt = c.env.DB.prepare(display ? `${sql} ORDER BY p.id` : sql);
      return { ok: await (binds.length ? stmt.bind(...binds) : stmt).all<ProjectBoardRow>() } as const;
    } catch (e) { return { err: e } as const; }
  })();

  const crewNamesP = eager(projRowsP.then((r) => {
    const user = c.get('houzsUser');
    return !own || 'err' in r || !r.ok.results.length ? [] : crewNamesOfUser(c.env, Number(user?.id), user?.name ?? null);
  }));
  const mineP = eager((async () => ({ assrLegs: (await assrLegsP)(), dpTripIds: (await dpTripsP)(), crewNames: (await crewNamesP)() }))());

  return { assrCasesP, dpRowsP, projRowsP, mineP };
}
