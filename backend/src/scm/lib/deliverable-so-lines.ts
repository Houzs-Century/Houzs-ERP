import type { Sql } from 'postgres';
import { activeCompanyId, allowedCompanyIds, scopeToAllowedCompanies, type CompanyScopeCtx } from './companyScope';
import { eager } from './concurrency';
import { chunkRank } from './delivery-board-sql';
import { fromArrays } from './list-sql';
import { findNotReadySoLines, notReadyLines, type NotReadyLine, type SoLineReadinessRow } from './do-not-ready-lines';
import type { UnlinkedDoLine } from './do-unlinked-coverage';
import type { BindingKind } from './hard-bound-batch-binding';
import { nonSellingFromRows } from './non-selling-warehouse';
import { bindingKindsFrom, needsOwnPo, soLineBindingKindsByIds, type BindingKindRow } from './so-line-binding-kind';
import { stampSoRefsCamel } from './so-ref-lookup';
import {
  addUnlinkedDelivered, deliverableCounts, deliverableLinesFrom, linkedDeliveredFromEmbedded, orderSoLines,
  returnedBySoItemFrom, soDeliverableRemaining,
  type DeliverableLine, type ReturnLine, type SoDebtorHead, type SoLineRow,
} from './so-deliverable-remaining';
import { doCountsAsDelivered } from '../shared/do-shipped-states';

/** One row of GET /delivery-orders-mfg/deliverable-so-lines. */
export type PickerLine = DeliverableLine & {
  soRef: string | null;
  soCustomerSoNo: string | null;
  notReady: NotReadyLine | null;
  bindingKind: BindingKind['binding_kind'];
  bindingRef: BindingKind['binding_ref'];
};

type StampedLine = DeliverableLine & { soRef: string | null; soCustomerSoNo: string | null };

/** PURE. The picker rows from the stamped open lines and the per-line not-ready and binding answers. */
export function pickerRows(
  lines: StampedLine[],
  notReady: ReadonlyMap<string, NotReadyLine>,
  binding: ReadonlyMap<string, BindingKind>,
): PickerLine[] {
  return lines.map((l) => ({
    ...l, notReady: notReady.get(l.soItemId) ?? null,
    bindingKind: binding.get(l.soItemId)?.binding_kind ?? null, bindingRef: binding.get(l.soItemId)?.binding_ref ?? null,
  }));
}

/** The picker rows read through PostgREST, one chunked request per step. The fallback when the SQL read fails. */
export async function deliverableSoLinesRest(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped SCM client every engine passes around
  sb: any,
  c: CompanyScopeCtx,
  docNos: string[],
): Promise<PickerLine[]> {
  const remainingMap = await soDeliverableRemaining(sb, docNos);
  const lines = [...remainingMap.values()].filter((l) => l.remaining > 0) as StampedLine[];
  const notReadyProm = eager(findNotReadySoLines(sb, lines.map((l) => l.soItemId), activeCompanyId(c) ?? null));
  const bindingProm = eager(soLineBindingKindsByIds(sb, activeCompanyId(c) ?? null, lines.map((l) => l.soItemId)));
  await stampSoRefsCamel(sb, lines, (l) => l.docNo, (q) => scopeToAllowedCompanies(q, c), 'deliverable-so-lines');
  const notReady = new Map((await notReadyProm)().map((n) => [n.soItemId, n]));
  return pickerRows(lines, notReady, (await bindingProm)());
}

const ITEM_LIST = [
  'id', 'doc_no', 'item_code', 'item_group', 'description', 'description2', 'uom', 'qty',
  'unit_price_sen', 'unit_cost_sen', 'discount_sen', 'variants',
  'gap_inches', 'divan_height_inches', 'divan_price_sen', 'leg_height_inches', 'leg_price_sen',
  'custom_specials', 'line_suffix', 'special_order_price_sen',
  'company_id', 'stock_status', 'warehouse_id', 'allocated_batch_no', 'c2_order_bound', 'in_active',
] as const;
const ITEM_COLS = ITEM_LIST.filter((c) => c !== 'in_active').map((c) => `i.${c}`).join(', ');
const ITEM_ARRAY = `json_build_array(${ITEM_LIST.map((c) => `t.${c}`).join(', ')})`;
const IN_ACTIVE = '($2::text IS NULL OR company_id = $2::text::bigint)';

/**
 * Every row the picker needs for the orders in $1, in one round trip. $2 is the
 * active company (NULL = open), $3 the allowed companies (NULL = open). Each part
 * keeps the company predicate of the PostgREST read it replaces.
 *
 * It only fetches; every business rule runs in foldDeliverableSoLines. The parts:
 * 1. docs       - the order numbers asked for.
 * 2. items      - their non-cancelled lines, plus in_active (line is in the active company).
 * 3. linked     - DO lines tied to one of those lines, with their DO's status (delivered qty).
 * 4. dos        - every DO of those orders (feeds 5).
 * 5. unlinked   - DO lines tied to no SO line (old data), attributed by item code in JS.
 * 6. rets       - return lines of the DO lines in 3 and 5, with their return's status (returned qty).
 * 7. heads      - order headers: debtor, ref, customer SO no., processing date, in_active, in_allowed.
 * 8. own_po     - received PO lines of active-company READY/PARTIAL lines (binding "PO-xxx").
 * 9. warehouses - every warehouse (finds the non-selling ones for "not ready").
 * The final SELECT packs each part into one JSON array, so all nine come back in one row.
 */
export const DELIVERABLE_SO_LINES_SQL = `
WITH docs AS (SELECT DISTINCT d AS doc_no FROM jsonb_array_elements_text($1::text::jsonb) d),
items AS (
  SELECT ${ITEM_COLS}, i.line_no, i.created_at, ${IN_ACTIVE.replace(/company_id/g, 'i.company_id')} AS in_active
    FROM scm.mfg_sales_order_items i
   WHERE i.doc_no IN (SELECT doc_no FROM docs) AND i.cancelled = false
),
linked AS (
  SELECT l.id, l.so_item_id, l.qty, d.status AS parent_status, (d.id IS NOT NULL) AS has_parent
    FROM scm.delivery_order_items l LEFT JOIN scm.delivery_orders d ON d.id = l.delivery_order_id
   WHERE l.so_item_id IN (SELECT id FROM items)
),
dos AS (SELECT id, so_doc_no, status FROM scm.delivery_orders WHERE so_doc_no IN (SELECT doc_no FROM docs)),
unlinked AS (
  SELECT id, delivery_order_id, item_code, qty FROM scm.delivery_order_items
   WHERE so_item_id IS NULL AND delivery_order_id IN (SELECT id FROM dos)
),
rets AS (
  SELECT ri.do_item_id, ri.qty_returned, r.status AS parent_status, (r.id IS NOT NULL) AS has_parent
    FROM scm.delivery_return_items ri LEFT JOIN scm.delivery_returns r ON r.id = ri.delivery_return_id
   WHERE ri.do_item_id IN (SELECT id FROM linked UNION ALL SELECT id FROM unlinked)
),
heads AS (
  SELECT doc_no, debtor_code, debtor_name, ref, customer_so_no, processing_date,
         ${IN_ACTIVE} AS in_active,
         ($3::text::jsonb IS NULL OR company_id IN (SELECT jsonb_array_elements_text($3::text::jsonb)::bigint)) AS in_allowed
    FROM scm.mfg_sales_orders
   WHERE doc_no IN (SELECT doc_no FROM docs)
),
own_po AS (
  SELECT pi.id, pi.so_item_id, po.po_number
    FROM items i
    JOIN scm.purchase_order_items pi ON pi.so_item_id = i.id AND pi.received_qty > 0
         AND pi.company_id = coalesce(i.company_id, $2::text::bigint)
    JOIN scm.purchase_orders po ON po.id = pi.purchase_order_id
   WHERE i.in_active AND i.stock_status IN ('READY', 'PARTIAL')
)
SELECT
  (SELECT coalesce(json_agg(${ITEM_ARRAY} ORDER BY t.line_no ASC NULLS LAST, t.created_at ASC, t.id ASC), '[]'::json) FROM items t) AS items,
  (SELECT coalesce(json_agg(t), '[]'::json) FROM linked t) AS linked,
  (SELECT coalesce(json_agg(t ORDER BY t.id), '[]'::json) FROM dos t) AS dos,
  (SELECT coalesce(json_agg(t ORDER BY t.id), '[]'::json) FROM unlinked t) AS unlinked,
  (SELECT coalesce(json_agg(t), '[]'::json) FROM rets t) AS rets,
  (SELECT coalesce(json_agg(t), '[]'::json) FROM heads t) AS heads,
  (SELECT coalesce(json_agg(t ORDER BY t.id), '[]'::json) FROM own_po t) AS own_po,
  (SELECT coalesce(json_agg(w), '[]'::json) FROM (SELECT id, code, name, type FROM scm.warehouses) w) AS warehouses`;

type ItemRow = SoLineRow & BindingKindRow & SoLineReadinessRow & { in_active: boolean };
export type DeliverableSqlRows = {
  items: ItemRow[];
  linked: Array<{ id: string; so_item_id: string; qty: number | null; parent_status: string | null; has_parent: boolean }>;
  dos: Array<{ id: string; so_doc_no: string | null; status: string | null }>;
  unlinked: Array<{ id: string; delivery_order_id: string; item_code: string | null; qty: number | null }>;
  rets: Array<{ do_item_id: string | null; qty_returned: number | null; parent_status: string | null; has_parent: boolean }>;
  heads: Array<SoDebtorHead & { ref: string | null; customer_so_no: string | null; processing_date: string | null; in_active: boolean; in_allowed: boolean }>;
  own_po: Array<{ id: string; so_item_id: string; po_number: string | null }>;
  warehouses: Array<Record<string, unknown>>;
};

const byRank = <T>(rows: T[], rank: Map<string, number>, key: (r: T) => string | null | undefined): T[] =>
  rows.map((r, i) => ({ r, i, k: rank.get(String(key(r) ?? '')) ?? Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.r);

/**
 * PURE. The picker rows from DELIVERABLE_SO_LINES_SQL's rows, through the same
 * rules as deliverableSoLinesRest. Rows the PostgREST path reads in chunks of
 * `docs` are put back in that chunk order first, because line order and the
 * unlinked-DO-line attribution depend on it.
 */
export function foldDeliverableSoLines(docs: string[], activeCompany: number | null, rows: DeliverableSqlRows): PickerLine[] {
  const docRank = chunkRank(docs);
  const doLinesBySoItem = new Map<string, NonNullable<SoLineRow['do_lines']>>();
  for (const l of rows.linked) {
    const arr = doLinesBySoItem.get(l.so_item_id) ?? [];
    arr.push({ id: l.id, qty: l.qty, parent: l.has_parent ? { status: l.parent_status } : null });
    doLinesBySoItem.set(l.so_item_id, arr);
  }
  const rawLines = byRank(rows.items, docRank, (r) => r.doc_no).map((r) => ({ ...r, do_lines: doLinesBySoItem.get(r.id) ?? [] }));
  if (rawLines.length === 0) return [];
  const lines = orderSoLines(rawLines);

  const docByDoId = new Map<string, string>();
  for (const h of byRank(rows.dos, docRank, (d) => d.so_doc_no)) {
    if (!h.so_doc_no || !doCountsAsDelivered(h.status)) continue;
    docByDoId.set(h.id, h.so_doc_no);
  }
  const unlinked: UnlinkedDoLine[] = [];
  for (const r of byRank(rows.unlinked, chunkRank([...docByDoId.keys()]), (u) => u.delivery_order_id)) {
    const docNo = docByDoId.get(r.delivery_order_id);
    if (docNo) unlinked.push({ id: r.id, docNo, itemCode: r.item_code, qty: Number(r.qty ?? 0) });
  }

  const sums = linkedDeliveredFromEmbedded(lines);
  addUnlinkedDelivered(lines, sums, unlinked);
  const drLines: ReturnLine[] = rows.rets.map((r) => ({ do_item_id: r.do_item_id, qty_returned: r.qty_returned, parent: r.has_parent ? { status: r.parent_status } : null }));
  const counts = deliverableCounts(lines, sums.deliveredBySoItem, returnedBySoItemFrom(drLines, sums.doLineToSoItem));
  const open = [...deliverableLinesFrom(lines, counts, rows.heads).values()].filter((l) => l.remaining > 0);

  const refByDoc = new Map(rows.heads.filter((h) => h.in_allowed).map((h) => [h.doc_no, h]));
  const stamped: StampedLine[] = open.map((l) => {
    const pair = refByDoc.get(l.docNo);
    return Object.assign(l, { soRef: pair?.ref ?? null, soCustomerSoNo: pair?.customer_so_no ?? null });
  });

  const openIds = new Set(open.map((l) => l.soItemId));
  const scoped = rows.items.filter((r) => r.in_active && openIds.has(r.id));
  const processed = new Set(rows.heads.filter((h) => h.in_active && !!h.processing_date).map((h) => h.doc_no));
  const notReady = new Map(notReadyLines(scoped, processed, nonSellingFromRows(rows.warehouses)).map((n) => [n.soItemId, n]));

  const needOwn = new Set(scoped.filter((r) => needsOwnPo(r, activeCompany)).map((r) => r.id));
  const ownBySo = new Map<string, string[]>();
  for (const p of rows.own_po) {
    if (!p.po_number || !needOwn.has(p.so_item_id)) continue;
    const list = ownBySo.get(p.so_item_id) ?? [];
    if (!list.includes(p.po_number)) list.push(p.po_number);
    ownBySo.set(p.so_item_id, list);
  }
  return pickerRows(stamped, notReady, bindingKindsFrom(scoped, activeCompany, ownBySo));
}

/** The picker rows from DELIVERABLE_SO_LINES_SQL: one round trip instead of one chunked request per step. */
export async function deliverableSoLinesSql(sql: Sql, c: CompanyScopeCtx, docNos: string[]): Promise<PickerLine[]> {
  const docs = [...new Set(docNos)];
  const allowed = allowedCompanyIds(c);
  const active = activeCompanyId(c) ?? null;
  const result = await sql.unsafe(DELIVERABLE_SO_LINES_SQL, [
    JSON.stringify(docs), active == null ? null : String(active), allowed === undefined ? null : JSON.stringify(allowed),
  ] as never[]) as unknown as Array<Omit<DeliverableSqlRows, 'items'> & { items: unknown[][] }>;
  const wire = result.at(0);
  if (!wire) throw new Error('deliverable-so-lines query returned no row');
  return foldDeliverableSoLines(docs, active, { ...wire, items: fromArrays<ItemRow>(ITEM_LIST, wire.items) });
}

/** GET /deliverable-so-lines' rows: the SQL read, or the PostgREST read when that fails. */
export async function deliverableSoLines(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped SCM client every engine passes around
  sb: any,
  c: CompanyScopeCtx,
  sql: () => Sql,
  docNos: string[],
): Promise<PickerLine[]> {
  try {
    return await deliverableSoLinesSql(sql(), c, docNos);
  } catch (e) {
    console.warn(`[deliverable-so-lines] SQL read failed, served from PostgREST: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)}`);
    return deliverableSoLinesRest(sb, c, docNos);
  }
}
