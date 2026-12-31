import type { Sql } from 'postgres';
import type { Context } from 'hono';
import { getSql, resolveDatabaseUrl } from '../../db/pg';
import { paginateAll } from './paginate-all';
import { scopeToAllowedCompanies } from './companyScope';
import { bandFilter, bandOf, type BandParams } from './delivery-board-window';
import { orDocs, ownDatesByDoc, soDocsByDoOwnDate } from './do-own-date';
import { onlyDocsFilter } from './delivery-board-slice';
import { loadRegionConfig, type RegionConfig } from './delivery-board-regions';
import { loadBoardHeadSql, loadSoBoardMapsSql } from './delivery-board-sql';
import { loadSoBoardMapsRest, type SoBoardMaps, type SoBoardHeader } from './delivery-board-maps';
import { assembleSoOrders, type SoHeaderRow, type SoRowCtx } from './delivery-board-so-rows';
import { kickOffBoardReads } from './delivery-planning-board-reads';
import { sosGoneByPost } from './so-gone-by-post';
import { planningPoNosByDoc } from './planning-po-nos';
import type { Env, Variables } from '../env';

export type BoardSource = 'rest' | 'shadow' | 'sql';
type BoardCtx = Context<{ Bindings: Env; Variables: Variables }>;

/** The switch. Anything but 'shadow' or 'sql' is the old path. */
export function parseBoardSource(raw: string | null): BoardSource {
  const v = (raw ?? '').trim().toLowerCase();
  return v === 'shadow' || v === 'sql' ? v : 'rest';
}

/** The switch as this request's env sets it (a harness with no env is the old path). */
export function boardSourceOf(c: BoardCtx): BoardSource {
  const env: unknown = c.env;
  const raw = env && typeof env === 'object' ? (env as { DP_BOARD_SOURCE?: unknown }).DP_BOARD_SOURCE : undefined;
  return parseBoardSource(typeof raw === 'string' ? raw : null);
}

/** postgres.js over Hyperdrive, one per request (db/pg.ts rules: no .end()). */
export function boardSql(env: Env): Sql {
  return getSql(resolveDatabaseUrl(env));
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const warnSql = (stage: string, e: unknown) =>
  console.warn(`[delivery-planning] SQL ${stage} failed, served from PostgREST: ${errText(e).slice(0, 160)}`);

export type BoardHeadOut = { regionCfg: RegionConfig; whRows: Array<{ id: string; code: string | null; name: string | null }>; soRowsRaw: SoHeaderRow[]; deliveredDoDates: Map<string, Array<string | null>> };

export async function loadBoardHead(
  c: BoardCtx,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm service client
  sb: any,
  source: BoardSource,
  input: { onlyDocs: string[] | null; ownDocs: ReadonlySet<string> | null; band: BandParams; today: string; countDeliveredOnly: boolean; countsOnly: boolean; lap: (name: string) => void },
): Promise<{ ok: BoardHeadOut } | { stage: string; err: unknown }> {
  const { onlyDocs, ownDocs, band, today, countDeliveredOnly, countsOnly, lap } = input;
  if (source === 'sql') {
    try {
      const docs = ownDocs ? (onlyDocs ?? [...ownDocs]).filter((d) => ownDocs.has(d)) : onlyDocs;
      const h = await loadBoardHeadSql(boardSql(c.env), c, { onlyDocs: docs, band, today, countDeliveredOnly, countsOnly }); lap('dp-head-sql');
      return { ok: { regionCfg: h.regionCfg, whRows: h.warehouses, soRowsRaw: h.soRows, deliveredDoDates: h.deliveredDoDates } };
    } catch (e) { warnSql('head', e); }
  }
  const regionCfg = await loadRegionConfig(sb); lap('dp-region');
  const { data: whRows, error: whErr } = await sb.from('warehouses').select('id, code, name'); lap('dp-warehouses');
  if (whErr) return { stage: 'warehouses', err: whErr };
  const own = band && band !== 'invalid' ? await soDocsByDoOwnDate(c, sb, (q) => q, (d) => bandOf(d, today) === band.band) : { docs: [], error: null };
  if (own.error) return { stage: 'delivery_orders', err: own.error };
  const { data: soRowsRead, error: soErr } = await paginateAll<SoHeaderRow>((from, to) => bandFilter(onlyDocsFilter(
    scopeToAllowedCompanies(
      sb.from('mfg_sales_orders')
        .select('doc_no, company_id, debtor_code, debtor_name, phone, status, delivery_state, agent, salesperson_id, venue, customer_state, customer_country, customer_delivery_date, sales_exemption_expiry, amend_date_from_customer, amended_delivery_date, amend_reason, amend_reason_from_customer, processing_date, so_date, address1, address2, city, postcode, building_type, local_total_sen, balance_sen, possession_date, house_type, replacement_disposal, referral, ref, customer_so_no, delivery_message_status, disposal_request, dp_remark, linked_ac_docno, customer_deliver_by_date, note, postage_converted_at')
        .neq('status', 'DRAFT')
        .neq('status', 'CANCELLED')
        .order('customer_delivery_date', { ascending: true, nullsFirst: false })
        .order('doc_no'),
      c,
    ).range(from, to), onlyDocs), band, today, orDocs(own.docs)),
  ); lap('dp-so-headers');
  if (soErr) return { stage: 'sales_orders', err: soErr };
  let soRowsRaw = soRowsRead ?? [];
  try {
    const byPost = await sosGoneByPost(c, sb, soRowsRaw.map((r) => String(r.doc_no ?? '')).filter(Boolean)); lap('dp-by-post');
    soRowsRaw = soRowsRaw.filter((r) => !byPost.has(String(r.doc_no ?? '')));
  } catch (err) { return { stage: 'postage_orders', err }; }
  const deliveredDocs = countDeliveredOnly ? soRowsRaw.filter((r) => String(r.status ?? '').toUpperCase() === 'DELIVERED').map((r) => String(r.doc_no ?? '')) : [];
  const doDates = await ownDatesByDoc(c, sb, deliveredDocs);
  if (doDates.error) return { stage: 'delivery_orders', err: doDates.error };
  return { ok: { regionCfg, whRows: whRows ?? [], soRowsRaw, deliveredDoDates: doDates.dates } };
}

export function kickOffRestBoardReads(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm service client
  sb: any,
  source: BoardSource,
  docNos: string[],
  soRows: SoBoardHeader[],
  display: boolean,
) {
  if (source === 'sql') return null;
  return {
    reads: kickOffBoardReads(sb, docNos, display),
    poNosByDocP: planningPoNosByDoc(sb, display ? soRows : []).then((r) => ({ ok: r } as const), (e) => ({ err: e } as const)),
  };
}

export async function loadBoardMaps(
  c: BoardCtx,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm service client
  sb: any,
  source: BoardSource,
  input: { docNos: string[]; soRows: SoBoardHeader[]; display: boolean; rest: ReturnType<typeof kickOffRestBoardReads>; lap: (name: string) => void },
): Promise<{ ok: SoBoardMaps } | { stage: string; err: unknown }> {
  const { docNos, soRows, display, lap } = input;
  let rest = input.rest;
  if (source === 'sql' && docNos.length > 0) {
    try {
      const maps = await loadSoBoardMapsSql(boardSql(c.env), c, { docNos, soRows, display }); lap('dp-data-sql');
      return { ok: maps };
    } catch (e) { warnSql('data', e); }
  }
  rest ??= kickOffRestBoardReads(sb, 'rest', docNos, soRows, display)!;
  return loadSoBoardMapsRest(sb, c, { docNos, soRows, display, reads: rest.reads, poNosByDocP: rest.poNosByDocP, lap });
}


const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (isPlainObject(v)) return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

export type RowDiff = { doc_no: string; fields: string[] };

const keyOfRow = (r: Record<string, unknown>): string => String(r.row_key ?? r.so_doc_no);

/** Per board row (row_key, else so_doc_no): which fields differ. Nested objects report `parent.key`. */
export function diffBoardRows(oldRows: Array<Record<string, unknown>>, newRows: Array<Record<string, unknown>>): RowDiff[] {
  const newByDoc = new Map(newRows.map((r) => [keyOfRow(r), r]));
  const seen = new Set<string>();
  const out: RowDiff[] = [];
  for (const o of oldRows) {
    const doc = keyOfRow(o);
    seen.add(doc);
    const n = newByDoc.get(doc);
    if (!n) { out.push({ doc_no: doc, fields: ['(missing in sql)'] }); continue; }
    const fields: string[] = [];
    for (const k of [...new Set([...Object.keys(o), ...Object.keys(n)])].sort()) {
      if (canon(o[k]) === canon(n[k])) continue;
      const a = o[k]; const b = n[k];
      if (isPlainObject(a) && isPlainObject(b)) {
        for (const sk of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) if (canon(a[sk]) !== canon(b[sk])) fields.push(`${k}.${sk}`);
      } else fields.push(k);
    }
    if (fields.length) out.push({ doc_no: doc, fields });
  }
  for (const n of newRows) if (!seen.has(keyOfRow(n))) out.push({ doc_no: keyOfRow(n), fields: ['(extra in sql)'] });
  return out;
}

export type ShadowInput = {
  query: string;
  served: Array<Record<string, unknown>>;
  docNos: string[];
  onlyDocs: string[] | null;
  band: BandParams;
  restMs: number;
  ctx: Omit<SoRowCtx, 'regionCfg' | 'whCode' | 'whName'>;
};

const MAX_DIFFS = 200;

export async function runBoardShadow(sql: Sql, c: BoardCtx, s: ShadowInput): Promise<{ compared: number; diffs: RowDiff[]; error: string | null }> {
  const t0 = Date.now();
  let diffs: RowDiff[] = [];
  let error: string | null = null;
  try {
    const head = await loadBoardHeadSql(sql, c, { onlyDocs: s.onlyDocs, band: s.band, today: s.ctx.today, countDeliveredOnly: false, countsOnly: false });
    const byDoc = new Map(head.soRows.map((r) => [String(r.doc_no ?? ''), r]));
    const rows = s.docNos.map((d) => byDoc.get(d)).filter((r): r is SoHeaderRow => !!r);
    const maps = await loadSoBoardMapsSql(sql, c, { docNos: s.docNos, soRows: rows, display: true });
    const whCode = new Map<string, string>(); const whName = new Map<string, string>();
    for (const w of head.warehouses) { const code = (w.code ?? '').trim(); whCode.set(w.id, code); whName.set(w.id, w.name ?? code); }
    const rebuilt = assembleSoOrders(rows, maps, { ...s.ctx, regionCfg: head.regionCfg, whCode, whName })
      .map((o) => ({ ...o, ac_sales_exemption_expiry: maps.acExpiryByDoc.get(o.so_doc_no) ?? null, po_nos: maps.poNosByDoc.get(o.so_doc_no) ?? [] }));
    diffs = diffBoardRows(s.served, rebuilt as unknown as Array<Record<string, unknown>>);
  } catch (e) {
    error = errText(e).slice(0, 300);
  }
  const sqlMs = Date.now() - t0;
  try {
    await sql.unsafe(
      'INSERT INTO scm.delivery_board_shadow_runs (query, compared, differing, rest_ms, sql_ms, error, diffs) VALUES ($1, $2, $3, $4, $5, $6, $7::text::jsonb)',
      [s.query, s.served.length, diffs.length, s.restMs, sqlMs, error, JSON.stringify(diffs.slice(0, MAX_DIFFS))] as never[],
    );
  } catch (e) {
    console.warn(`[delivery-planning] shadow result not recorded: ${errText(e).slice(0, 160)}`);
  }
  return { compared: s.served.length, diffs, error };
}

/** After the response: waitUntil in a Worker, a floating (caught) promise elsewhere. */
export function scheduleBoardShadow(c: BoardCtx, s: ShadowInput): void {
  const run = (async () => {
    try { await runBoardShadow(boardSql(c.env), c, s); } catch (e) {
      console.warn(`[delivery-planning] shadow skipped: ${errText(e).slice(0, 160)}`);
    }
  })();
  try { c.executionCtx.waitUntil(run); } catch { }
}
