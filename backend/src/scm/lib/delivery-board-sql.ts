import type { Sql } from 'postgres';
import type { Context } from 'hono';
import { activeCompanyId, allowedCompanyIds } from './companyScope';
import { isPackingOn, packedRows } from '../../db/packed';
import { fromArrays } from './list-sql';
import { chunkSizeForUrl } from './paginate-all';
import { bandDateRanges, type BandParams } from './delivery-board-window';
import { regionConfigFromRows, type RegionConfig, type RegionRow, type StateRegionRow } from './delivery-board-regions';
import {
  foldItems, foldDos, foldStops, foldCrew,
  type BoardItemRow, type BoardProductRow, type BoardStopRow, type BoardTripRow, type BoardCrewRow, type SoBoardMaps, type SoBoardHeader,
} from './delivery-board-maps';
import { attributeUnlinkedDoLines, type UnlinkedDoLine } from './do-unlinked-coverage';
import { acExemptionExpiryByDoc, linkedAcDocByDoc } from './ac-exemption-expiry';
import { doCountsAsDelivered } from '../shared/do-shipped-states';
import type { DeliveryOrderExecRow } from '../routes/delivery-planning-fields';
import type { SoHeaderRow } from './delivery-board-so-rows';
import type { Env, Variables } from '../env';

type BoardCtx = Context<{ Bindings: Env; Variables: Variables }>;

export const SO_LIST = ['doc_no', 'company_id', 'debtor_code', 'debtor_name', 'phone', 'status', 'delivery_state', 'agent', 'salesperson_id', 'venue', 'customer_state', 'customer_country', 'customer_delivery_date', 'sales_exemption_expiry', 'amend_date_from_customer', 'amended_delivery_date', 'amend_reason', 'amend_reason_from_customer', 'processing_date', 'so_date', 'address1', 'address2', 'city', 'postcode', 'building_type', 'local_total_sen', 'balance_sen', 'possession_date', 'house_type', 'replacement_disposal', 'referral', 'ref', 'customer_so_no', 'delivery_message_status', 'disposal_request', 'dp_remark', 'linked_ac_docno', 'customer_deliver_by_date', 'note'] as const;
const DO_LIST = ['id', 'do_number', 'so_doc_no', 'status', 'driver_id', 'driver_name', 'vehicle', 'do_date', 'delivered_at', 'pod_r2_key', 'pod_lat', 'time_range', 'time_confirmed', 'arrival_at', 'departure_at', 'shipout_date', 'amended_delivery_date', 'customer_delivered_date', 'eta_arriving_port', 'delivery_substatus', 'arrives_em_warehouse_date', 'em_delivery_status', 'consignment_no', 'vessel_voyage', 'etd_port_klang', 'bs_delivery_date', 'esb_remarks', 'bs_remarks', 'ctn', 'em_delivered_date'] as const;
const ITEM_LIST = ['n', 'doc_at', 'item_group', 'code_at', 'stock_status', 'qty', 'warehouse_at', 'branding'] as const;
const ITEM_COUNT_LIST = ['n', 'doc_at', 'item_group', 'code_at', 'stock_status', 'qty'] as const;
const DO_COUNT_LIST = ['id', 'so_doc_no', 'status', 'amended_delivery_date', 'do_date', 'delivered_at'] as const;
const LINKED_LIST = ['id', 'so_item_id', 'qty', 'parent_status', 'has_parent'] as const;
const PO_NOS_LIST = ['cid', 'doc_no', 'po_number', 'status'] as const;
const BALANCE_LIST = ['doc_no', 'balance_sen_live'] as const;
const CREW_LIST = ['do_id', 'driver_1_id', 'driver_2_id', 'helper_1_id', 'helper_2_id', 'driver_1_name', 'driver_1_ic', 'driver_1_contact', 'driver_2_name', 'helper_1_name', 'helper_2_name', 'lorry_plate'] as const;
export const DELIVERED_KEEP = new Set(['doc_no', 'company_id', 'status', 'customer_state', 'customer_country', 'customer_delivery_date', 'amended_delivery_date', 'processing_date']);
/** The header columns counts_only reads: company and doc (the dining lookup), state, region, dates and the AutoCount link. */
export const SO_COUNT_LIST = ['doc_no', 'company_id', 'status', 'delivery_state', 'customer_state', 'customer_country', 'customer_delivery_date', 'amended_delivery_date', 'sales_exemption_expiry', 'processing_date', 'linked_ac_docno'] as const;

const asArray = (cols: readonly string[], alias: string) => `json_build_array(${cols.map((c) => `${alias}.${c}`).join(', ')})`;

const SO_COLS = SO_LIST.join(', ');
const DO_COLS = [...DO_LIST, 'created_at'].join(', ');
const EFF = 'coalesce(amended_delivery_date, customer_delivery_date)';
const DELIVERED_HEAD = `json_build_array(${SO_LIST.map((c) => (DELIVERED_KEEP.has(c) ? `so.${c}` : 'NULL')).join(', ')})`;
const COUNT_HEAD = `CASE WHEN upper(so.status::text) = 'DELIVERED' THEN json_build_array(${SO_COUNT_LIST.map((c) => (DELIVERED_KEEP.has(c) ? `so.${c}` : 'NULL')).join(', ')}) ELSE ${asArray(SO_COUNT_LIST, 'so')} END`;
export const BOARD_HEAD_SQL = `
WITH own_dated AS (
  SELECT so_doc_no, amended_delivery_date AS own FROM scm.delivery_orders
   WHERE amended_delivery_date IS NOT NULL AND so_doc_no IS NOT NULL AND status::text <> 'CANCELLED'
),
so AS (
  SELECT ${SO_COLS}
    FROM scm.mfg_sales_orders
   WHERE status::text <> 'DRAFT' AND status::text <> 'CANCELLED'
     AND ($1::text::jsonb IS NULL OR company_id IN (SELECT jsonb_array_elements_text($1::text::jsonb)::bigint))
     AND ($2::text::jsonb IS NULL OR doc_no IN (SELECT jsonb_array_elements_text($2::text::jsonb)))
     AND ($3::text::jsonb IS NULL OR EXISTS (SELECT 1 FROM jsonb_array_elements($3::text::jsonb) r WHERE ${EFF} BETWEEN (r->>0)::date AND (r->>1)::date)
          OR doc_no IN (SELECT so_doc_no FROM own_dated d WHERE EXISTS (SELECT 1 FROM jsonb_array_elements($3::text::jsonb) r WHERE d.own BETWEEN (r->>0)::date AND (r->>1)::date)))
     AND ($4::text::date IS NULL OR ${EFF} IS NULL OR ${EFF} < $4::text::date OR ${EFF} > $5::text::date
          OR doc_no IN (SELECT so_doc_no FROM own_dated d WHERE d.own < $4::text::date OR d.own > $5::text::date))
     AND (NOT $7::boolean OR customer_delivery_date IS NOT NULL OR processing_date IS NOT NULL)
)
SELECT
  (SELECT coalesce(json_agg(r ORDER BY r.sort_order, r.code), '[]'::json) FROM (SELECT id, code, name, sort_order, active FROM scm.delivery_planning_regions) r) AS regions,
  (SELECT coalesce(json_agg(m), '[]'::json) FROM (SELECT state_key, country, region_id FROM scm.state_delivery_regions) m) AS state_map,
  (SELECT coalesce(json_agg(w), '[]'::json) FROM (SELECT id, code, name FROM scm.warehouses) w) AS warehouses,
  (SELECT coalesce(json_agg(CASE WHEN $7::boolean THEN ${COUNT_HEAD} WHEN $6::boolean AND upper(so.status::text) = 'DELIVERED' THEN ${DELIVERED_HEAD} ELSE ${asArray(SO_LIST, 'so')} END
     ORDER BY so.customer_delivery_date ASC NULLS LAST, so.doc_no), '[]'::json) FROM so) AS so,
  (SELECT coalesce(json_agg(x), '[]'::json) FROM (
     SELECT so_doc_no, json_agg(amended_delivery_date ORDER BY created_at, id) AS dates FROM scm.delivery_orders
      WHERE $6::boolean AND status::text <> 'CANCELLED' AND so_doc_no IN (SELECT doc_no FROM so WHERE upper(status::text) = 'DELIVERED')
      GROUP BY so_doc_no HAVING count(*) > 1 OR bool_or(amended_delivery_date IS NOT NULL)) x) AS delivered_dos`;

export const BOARD_DATA_SQL = `
WITH docs AS (SELECT d AS doc_no, min(at) AS doc_at FROM jsonb_array_elements_text($1::text::jsonb) WITH ORDINALITY AS a(d, at) GROUP BY d),
-- kickOffBoardReads itemRowsReadP + soDeliverableRemaining's lines: non-cancelled lines.
-- n only joins a line to linked.so_item_id; doc_at, code_at and warehouse_at are places (from 1) in $1, item_codes and warehouse_ids.
items AS MATERIALIZED (
  SELECT i.id AS line_id, row_number() OVER () AS n, docs.doc_at,
         i.doc_no, i.item_group, i.item_code, i.stock_status, i.warehouse_id, i.branding, i.created_at, i.line_no, i.qty
    FROM scm.mfg_sales_order_items i JOIN docs ON docs.doc_no = i.doc_no
   WHERE i.cancelled = false
),
codes AS MATERIALIZED (SELECT item_code, row_number() OVER () AS at FROM (SELECT DISTINCT item_code FROM items WHERE item_code IS NOT NULL) d),
warehouses AS MATERIALIZED (SELECT warehouse_id, row_number() OVER () AS at FROM (SELECT DISTINCT warehouse_id FROM items WHERE $2::boolean AND warehouse_id IS NOT NULL) d),
-- kickOffBoardReads doRowsReadP; also loadUnlinkedDoCoverage's DO headers.
dos AS (SELECT ${DO_COLS} FROM scm.delivery_orders WHERE so_doc_no IN (SELECT doc_no FROM docs)),
live_dos AS (SELECT id FROM dos WHERE $2::boolean AND upper(coalesce(status::text, '')) <> 'CANCELLED' AND coalesce(so_doc_no, '') <> ''),
-- netDeliveredBySoItem: DO lines linked by so_item_id, with the parent DO status.
linked AS (
  SELECT l.id AS line_id, i.n AS so_item_id, l.qty, d.status AS parent_status, (d.id IS NOT NULL) AS has_parent
    FROM items i JOIN scm.delivery_order_items l ON l.so_item_id = i.line_id
    LEFT JOIN scm.delivery_orders d ON d.id = l.delivery_order_id
),
-- loadUnlinkedDoCoverage: DO lines with no so_item_id under the orders' DOs.
unlinked AS (
  SELECT id, delivery_order_id, item_code, qty FROM scm.delivery_order_items
   WHERE so_item_id IS NULL AND delivery_order_id IN (SELECT id FROM dos)
),
-- soDeliverableRemaining step 3: returns against those DO lines, with the parent DR status.
rets AS (
  SELECT ri.do_item_id, ri.qty_returned, r.status AS parent_status, (r.id IS NOT NULL) AS has_parent
    FROM scm.delivery_return_items ri LEFT JOIN scm.delivery_returns r ON r.id = ri.delivery_return_id
   WHERE ri.do_item_id IN (SELECT line_id FROM linked UNION SELECT id FROM unlinked)
),
stops AS (SELECT dp_no, do_id, trip_id, stop_no, eta_offset_s FROM scm.trip_stops WHERE do_id IN (SELECT id FROM live_dos)),
-- soPoLockedMany: every line (cancelled too) -> PO line -> PO.
po_lock AS (
  SELECT DISTINCT i.doc_no, po.status
    FROM scm.mfg_sales_order_items i
    JOIN scm.purchase_order_items pi ON pi.so_item_id = i.id AND pi.purchase_order_id IS NOT NULL
    JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id
   WHERE $2::boolean AND i.doc_no IN (SELECT doc_no FROM docs)
),
-- planningPoNosByDoc -> soConvertedPos: per company, company_id on all three tables.
pairs AS (SELECT p->>0 AS doc_no, (p->>1)::bigint AS cid FROM jsonb_array_elements($5::text::jsonb) p),
po_nos AS (
  SELECT DISTINCT pairs.cid, i.doc_no, po.po_number, po.status
    FROM pairs
    JOIN scm.mfg_sales_order_items i ON i.doc_no = pairs.doc_no AND i.company_id = pairs.cid
    JOIN scm.purchase_order_items pi ON pi.so_item_id = i.id AND pi.purchase_order_id IS NOT NULL AND pi.company_id = pairs.cid
    JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id AND po.company_id = pairs.cid
   WHERE $2::boolean
)
SELECT
  (SELECT coalesce(json_agg(CASE WHEN $2::boolean THEN ${asArray(ITEM_LIST, 't')} ELSE ${asArray(ITEM_COUNT_LIST, 't')} END ORDER BY t.doc_no, t.line_no ASC NULLS LAST, t.created_at, t.line_id), '[]'::json) FROM (
     SELECT i.*, c.at AS code_at, w.at AS warehouse_at FROM items i LEFT JOIN codes c ON c.item_code = i.item_code LEFT JOIN warehouses w ON w.warehouse_id = i.warehouse_id) t) AS items,
  (SELECT coalesce(json_agg(item_code ORDER BY at), '[]'::json) FROM codes) AS item_codes,
  (SELECT coalesce(json_agg(warehouse_id ORDER BY at), '[]'::json) FROM warehouses) AS warehouse_ids,
  (SELECT coalesce(json_agg(t), '[]'::json) FROM (
     SELECT code, category, branding FROM scm.mfg_products
      WHERE code IN (SELECT item_code FROM items WHERE item_code IS NOT NULL)
        AND CASE $3::text WHEN 'company' THEN company_id = $4::bigint WHEN 'none' THEN false ELSE true END) t) AS products,
  (SELECT coalesce(json_agg(CASE WHEN $2::boolean THEN ${asArray(DO_LIST, 't')} ELSE ${asArray(DO_COUNT_LIST, 't')} END ORDER BY t.created_at, t.id), '[]'::json)
     FROM dos t WHERE $2::boolean OR upper(coalesce(t.status::text, '')) <> 'CANCELLED') AS dos,
  (SELECT coalesce(json_agg(t), '[]'::json) FROM (
     SELECT d.so_doc_no, sum(l.qty) AS qty FROM scm.delivery_order_items l JOIN dos d ON d.id = l.delivery_order_id
      WHERE upper(d.status::text) = 'DRAFT' GROUP BY d.so_doc_no) t) AS drafted,
  (SELECT coalesce(json_agg(${asArray(LINKED_LIST, 't')}), '[]'::json) FROM (
     SELECT CASE WHEN line_id IN (SELECT do_item_id FROM rets) THEN line_id END AS id, so_item_id, qty, parent_status, has_parent FROM linked) t) AS linked,
  (SELECT coalesce(json_agg(t ORDER BY t.id), '[]'::json) FROM unlinked t) AS unlinked,
  (SELECT coalesce(json_agg(t), '[]'::json) FROM rets t) AS rets,
  (SELECT coalesce(json_agg(t ORDER BY t.do_id), '[]'::json) FROM stops t) AS stops,
  (SELECT coalesce(json_agg(t), '[]'::json) FROM (SELECT id, trip_no, trip_date, status FROM scm.trips WHERE id IN (SELECT trip_id FROM stops)) t) AS trips,
  (SELECT coalesce(json_agg(${asArray(CREW_LIST, 't')}), '[]'::json) FROM (
     SELECT ${CREW_LIST.join(', ')}
       FROM scm.delivery_order_crew WHERE do_id IN (SELECT id FROM live_dos)) t) AS crew,
  (SELECT coalesce(json_agg(${asArray(BALANCE_LIST, 't')}), '[]'::json) FROM (
     SELECT doc_no, balance_sen_live FROM scm.mfg_sales_orders_with_payment_totals WHERE $2::boolean AND doc_no IN (SELECT doc_no FROM docs)) t) AS balances,
  (SELECT coalesce(json_agg(t), '[]'::json) FROM po_lock t) AS po_lock,
  (SELECT coalesce(json_agg(${asArray(PO_NOS_LIST, 't')}), '[]'::json) FROM po_nos t) AS po_nos,
  (SELECT coalesce(json_agg(t ORDER BY t.doc_no), '[]'::json) FROM (
     SELECT doc_no, expiry_date FROM public.sales_orders
      WHERE doc_no IN (SELECT jsonb_array_elements_text($6::text::jsonb))
        AND ($7::text::jsonb IS NULL OR company_id IN (SELECT jsonb_array_elements_text($7::text::jsonb)::bigint))) t) AS ac`;

export type BoardHead = {
  regionCfg: RegionConfig;
  warehouses: Array<{ id: string; code: string | null; name: string | null }>;
  soRows: SoHeaderRow[];
  deliveredDoDates: Map<string, Array<string | null>>;
};

const jsonOrNull = (v: unknown): string | null => (v == null ? null : JSON.stringify(v));

/** Round trip 1: region config, warehouses and the SO headers (countDeliveredOnly: DELIVERED rows narrow, see DELIVERED_HEAD; countsOnly: every row narrow, see COUNT_HEAD). */
export async function loadBoardHeadSql(
  sql: Sql,
  c: BoardCtx,
  input: { onlyDocs: string[] | null; band: BandParams; today: string; countDeliveredOnly: boolean; countsOnly: boolean },
): Promise<BoardHead> {
  const band = input.band && input.band !== 'invalid' ? bandDateRanges(input.band.band, input.today) : null;
  const rows = await packedRows<{ regions: RegionRow[]; state_map: StateRegionRow[]; warehouses: BoardHead['warehouses']; so: unknown[][]; delivered_dos: Array<{ so_doc_no: string; dates: Array<string | null> }> }>(sql, BOARD_HEAD_SQL, [
    jsonOrNull(allowedCompanyIds(c) ?? null),
    jsonOrNull(input.onlyDocs),
    jsonOrNull(band?.inside ?? null),
    band?.outside?.[0] ?? null,
    band?.outside?.[1] ?? null,
    input.countDeliveredOnly,
    input.countsOnly,
  ], isPackingOn(c.env));
  const row = rows.at(0);
  if (!row) throw new Error('board head query returned no row');
  return { regionCfg: regionConfigFromRows(row.regions, row.state_map), warehouses: row.warehouses, soRows: fromArrays<SoHeaderRow>(input.countsOnly ? SO_COUNT_LIST : SO_LIST, row.so), deliveredDoDates: new Map(row.delivered_dos.map((d) => [d.so_doc_no, d.dates])) };
}

type DataRow = {
  items: Array<BoardItemRow & { id: string; qty: number | null }>;
  products: BoardProductRow[];
  dos: DeliveryOrderExecRow[];
  drafted: Array<{ so_doc_no: string | null; qty: number | string | null }>;
  linked: Array<{ id: string | null; so_item_id: string | null; qty: number | null; parent_status: string | null; has_parent: boolean }>;
  unlinked: Array<{ id: string; delivery_order_id: string; item_code: string | null; qty: number | null }>;
  rets: Array<{ do_item_id: string | null; qty_returned: number | null; parent_status: string | null; has_parent: boolean }>;
  stops: BoardStopRow[];
  trips: BoardTripRow[];
  crew: BoardCrewRow[];
  balances: Array<{ doc_no: string | null; balance_sen_live: number | null }>;
  po_lock: Array<{ doc_no: string | null; status: string | null }>;
  po_nos: Array<{ cid: number; doc_no: string; po_number: string | null; status: string | null }>;
  ac: Array<{ doc_no: string | null; expiry_date: string | null }>;
};
type ArrayKeys = 'items' | 'dos' | 'linked' | 'crew' | 'po_nos' | 'balances';
type ItemWire = { n: number; doc_at: number; item_group: string | null; code_at: number | null; stock_status: string | null; qty: number | null; warehouse_at?: number | null; branding?: string | null };

/** The item rows with their order, item code and warehouse put back from the lists they point into (places count from 1). */
export function openItems(rows: ItemWire[], docNos: readonly string[], codes: readonly string[], warehouses: readonly string[]): DataRow['items'] {
  const at = (list: readonly string[], place: number): string => {
    if (place < 1 || place > list.length) throw new Error(`board data: place ${place} of ${list.length}`);
    return list[place - 1]!;
  };
  return rows.map((r) => ({
    id: String(r.n), doc_no: at(docNos, r.doc_at), item_group: r.item_group, item_code: r.code_at == null ? null : at(codes, r.code_at),
    stock_status: r.stock_status, qty: r.qty, warehouse_id: r.warehouse_at == null ? null : at(warehouses, r.warehouse_at), branding: r.branding ?? null,
  }));
}

export function chunkRank(values: readonly string[]): Map<string, number> {
  const size = chunkSizeForUrl(values);
  const out = new Map<string, number>();
  values.forEach((v, i) => { if (!out.has(v)) out.set(v, Math.floor(i / size)); });
  return out;
}
const byRank = <T>(rows: T[], rank: Map<string, number>, key: (r: T) => string | null | undefined): T[] =>
  rows.map((r, i) => ({ r, i, k: rank.get(String(key(r) ?? '')) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.r);

export type DeliverableRows = {
  items: Array<{ id: string; doc_no: string; item_code: string | null; qty: number | null }>;
  dos: Array<{ id: string; so_doc_no: string | null; status: string | null }>;
  linked: DataRow['linked'];
  unlinked: DataRow['unlinked'];
  rets: DataRow['rets'];
};
export function foldDeliverable(d: DeliverableRows) {
  const deliveredByDoc = new Map<string, number>();
  const remainingByDoc = new Map<string, number>();
  const lines = d.items.map((l) => ({ id: l.id, docNo: l.doc_no, itemCode: l.item_code, qty: Number(l.qty ?? 0) }));
  if (lines.length === 0) return { deliveredByDoc, remainingByDoc };
  const doLineToSoItem = new Map<string, string>();
  const deliveredBySoItem = new Map<string, number>();
  for (const l of d.linked) {
    if (!l.so_item_id || !l.has_parent) continue;
    if (!doCountsAsDelivered(l.parent_status)) continue;
    if (l.id) doLineToSoItem.set(l.id, l.so_item_id);
    deliveredBySoItem.set(l.so_item_id, (deliveredBySoItem.get(l.so_item_id) ?? 0) + Number(l.qty ?? 0));
  }
  const docByDoId = new Map<string, string>();
  for (const h of d.dos) {
    if (!h.so_doc_no) continue;
    if (!doCountsAsDelivered(h.status)) continue;
    docByDoId.set(h.id, h.so_doc_no);
  }
  const unlinked: UnlinkedDoLine[] = [];
  for (const r of d.unlinked) {
    const docNo = docByDoId.get(r.delivery_order_id);
    if (docNo) unlinked.push({ id: r.id, docNo, itemCode: r.item_code, qty: Number(r.qty ?? 0) });
  }
  for (const a of attributeUnlinkedDoLines(lines, deliveredBySoItem, unlinked)) {
    doLineToSoItem.set(a.doLineId, a.soItemId);
    deliveredBySoItem.set(a.soItemId, (deliveredBySoItem.get(a.soItemId) ?? 0) + a.qty);
  }
  const returnedBySoItem = new Map<string, number>();
  for (const r of d.rets) {
    if (!r.do_item_id || !r.has_parent) continue;
    if ((r.parent_status ?? '').toUpperCase() === 'CANCELLED') continue;
    const soItemId = doLineToSoItem.get(r.do_item_id);
    if (!soItemId) continue;
    returnedBySoItem.set(soItemId, (returnedBySoItem.get(soItemId) ?? 0) + Number(r.qty_returned ?? 0));
  }
  for (const l of lines) {
    const delivered = deliveredBySoItem.get(l.id) ?? 0;
    const returned = returnedBySoItem.get(l.id) ?? 0;
    deliveredByDoc.set(l.docNo, (deliveredByDoc.get(l.docNo) ?? 0) + delivered);
    remainingByDoc.set(l.docNo, (remainingByDoc.get(l.docNo) ?? 0) + (l.qty - delivered + returned));
  }
  return { deliveredByDoc, remainingByDoc };
}

/** soConvertedPoNumbers per company (planningPoNosByDoc), from the walked rows. */
export function foldPoNos(rows: DataRow['po_nos'], companyOrder: number[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const cid of companyOrder) {
    const byDoc = new Map<string, Set<string>>();
    for (const r of rows) {
      if (Number(r.cid) !== cid) continue;
      if ((r.status ?? '').toUpperCase() === 'CANCELLED' || !r.po_number) continue;
      const nos = byDoc.get(r.doc_no) ?? new Set<string>();
      nos.add(r.po_number);
      byDoc.set(r.doc_no, nos);
    }
    for (const [doc, nos] of byDoc) out.set(doc, [...nos].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
  }
  return out;
}

/** Round trip 2: every per-order fact for docNos, folded into the board's maps. */
export async function loadSoBoardMapsSql(
  sql: Sql,
  c: BoardCtx,
  input: { docNos: string[]; soRows: SoBoardHeader[]; display: boolean },
): Promise<SoBoardMaps> {
  const { docNos, display } = input;
  const soRows = display ? input.soRows : [];
  const active = activeCompanyId(c);
  const allowed = allowedCompanyIds(c);
  const catalogScope = active != null ? 'company' : allowed !== undefined ? 'none' : 'open';
  const companyOrder: number[] = [];
  const pairs: Array<[string, number]> = [];
  for (const r of soRows) {
    if (!r.doc_no || r.company_id == null) continue;
    const cid = Number(r.company_id);
    if (!Number.isFinite(cid)) continue;
    if (!companyOrder.includes(cid)) companyOrder.push(cid);
    pairs.push([String(r.doc_no), cid]);
  }
  const linkedAc = linkedAcDocByDoc(input.soRows);
  const docsJson = JSON.stringify(docNos);
  const pairsJson = JSON.stringify(pairs);
  const acDocsJson = JSON.stringify([...new Set(linkedAc.values())]);
  const rows = await packedRows<Omit<DataRow, ArrayKeys> & Record<ArrayKeys, unknown[][]> & { item_codes: string[]; warehouse_ids: string[] }>(sql, BOARD_DATA_SQL, [
    docsJson, display, catalogScope, active ?? null, pairsJson, acDocsJson, jsonOrNull(allowed ?? null),
  ], isPackingOn(c.env));
  const wire = rows.at(0);
  if (!wire) throw new Error('board data query returned no row');
  const row: DataRow = {
    ...wire,
    items: openItems(fromArrays(display ? ITEM_LIST : ITEM_COUNT_LIST, wire.items), docNos, wire.item_codes, wire.warehouse_ids),
    dos: fromArrays(display ? DO_LIST : DO_COUNT_LIST, wire.dos), linked: fromArrays<DataRow['linked'][number]>(LINKED_LIST, wire.linked).map((l) => ({ ...l, so_item_id: String(l.so_item_id) })),
    crew: fromArrays(CREW_LIST, wire.crew), po_nos: fromArrays(PO_NOS_LIST, wire.po_nos), balances: fromArrays(BALANCE_LIST, wire.balances),
  };

  const liveBalanceByDoc = new Map<string, number>();
  for (const b of row.balances) {
    if (b.doc_no != null && b.balance_sen_live != null) liveBalanceByDoc.set(String(b.doc_no), Number(b.balance_sen_live));
  }
  const items = foldItems(row.items, row.products);
  const { deliveredByDoc, remainingByDoc } = foldDeliverable(row);
  const dos = foldDos(byRank(row.dos, chunkRank(docNos), (d) => d.so_doc_no));
  const draftedByDoc = new Map(row.drafted.map((d) => [String(d.so_doc_no ?? ''), Number(d.qty ?? 0)]));
  const live = new Set(dos.doIds);
  const stopRows = byRank(row.stops.filter((s) => !!s.do_id && live.has(s.do_id)), chunkRank(dos.doIds), (s) => s.do_id);
  const stops = foldStops(dos.doByDoc, stopRows, row.trips);
  const crew = foldCrew(row.crew.filter((r) => live.has(r.do_id)));
  const poLockedDocs = new Set<string>();
  for (const p of row.po_lock) if (p.doc_no && (p.status ?? '').toUpperCase() !== 'CANCELLED') poLockedDocs.add(p.doc_no);
  return {
    liveBalanceByDoc, ...items, deliveredByDoc, remainingByDoc, draftedByDoc, ...dos, ...stops, ...crew,
    poLockedDocs, poNosByDoc: foldPoNos(row.po_nos, companyOrder), acExpiryByDoc: acExemptionExpiryByDoc(linkedAc, row.ac),
  };
}
