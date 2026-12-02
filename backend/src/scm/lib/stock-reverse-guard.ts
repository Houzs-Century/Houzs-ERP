/* company-scope-file: this module WRITES NOTHING. Every read carries the
   caller's company predicate (scopeToCompanyIdOrOpen) except the lot
   consumptions, which are keyed by movement ids this module just read under
   that predicate. Its answer is a refusal or null. The own-lot read is keyed
   by those movement ids and carries the company predicate too. */
import { scopeToCompanyIdOrOpen } from './companyScope';
import { pgrestIn } from './pgrest-in-list';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, untyped rows (same as the sibling stock libs). */
type Db = any;

export type DocMovement = {
  movement_type: string; warehouse_id: string; item_code: string; variant_key: string | null;
  batch_no?: string | null; qty: number; created_at?: string | null;
};
export type OpenLot = { warehouse_id: string; item_code: string; variant_key: string | null; batch_no?: string | null; qty_remaining: number };
export type ReverseNeed = { warehouse_id: string; item_code: string; variant_key: string; batch_no: string | null; need: number; since: string | null };
export type ReverseShort = ReverseNeed & { have: number };
export type ReverseRefusal = { status: 409 | 503; body: { error: string; message: string } };

const key = (m: { warehouse_id: string; item_code: string; variant_key: string | null }) => `${m.warehouse_id}::${m.item_code}::${m.variant_key ?? ''}`;

/**
 * What a cancel would take back out: per (warehouse, item, variant, batch), the
 * units the document put in and has not already taken out again. These are the
 * buckets a reversal writes an OUT (or a negative adjustment) against.
 */
export function netInBuckets(rows: ReadonlyArray<DocMovement>): ReverseNeed[] {
  const by = new Map<string, ReverseNeed & { net: number }>();
  for (const r of rows) {
    const q = Number(r.qty) || 0;
    const signed = r.movement_type === 'IN' ? q : r.movement_type === 'OUT' ? -q : r.movement_type === 'ADJUSTMENT' ? q : 0;
    if (signed === 0) continue;
    const k = `${key(r)}::${r.batch_no ?? ''}`;
    const cur = by.get(k) ?? { warehouse_id: r.warehouse_id, item_code: r.item_code, variant_key: r.variant_key ?? '', batch_no: r.batch_no ?? null, need: 0, net: 0, since: null };
    cur.net += signed;
    if (signed > 0 && r.created_at && (!cur.since || r.created_at < cur.since)) cur.since = r.created_at;
    by.set(k, cur);
  }
  return [...by.values()].filter((b) => b.net > 0).map(({ net, ...b }) => ({ ...b, need: net }));
}

/**
 * The buckets the open lots cannot cover. A batched need is checked against
 * that batch's lots; every (warehouse, item, variant) is also checked in total,
 * because an unbatched reversal (and a batched one past its own lots) drains
 * any batch FIFO. Empty = the reversal leaves nothing negative.
 */
export function shortBuckets(needs: ReadonlyArray<ReverseNeed>, lots: ReadonlyArray<OpenLot>): ReverseShort[] {
  const haveBatch = new Map<string, number>();
  const haveAll = new Map<string, number>();
  for (const l of lots) {
    const q = Number(l.qty_remaining) || 0;
    if (q <= 0) continue;
    haveAll.set(key(l), (haveAll.get(key(l)) ?? 0) + q);
    if (l.batch_no) haveBatch.set(`${key(l)}::${l.batch_no}`, (haveBatch.get(`${key(l)}::${l.batch_no}`) ?? 0) + q);
  }
  const out: ReverseShort[] = [];
  const total = new Map<string, ReverseNeed>();
  for (const n of needs) {
    if (n.batch_no) {
      const have = haveBatch.get(`${key(n)}::${n.batch_no}`) ?? 0;
      if (have < n.need) out.push({ ...n, have });
    }
    const t = total.get(key(n));
    total.set(key(n), t
      ? { ...t, need: t.need + n.need, batch_no: null, since: t.since && n.since ? (t.since < n.since ? t.since : n.since) : (t.since ?? n.since) }
      : { ...n, batch_no: null });
  }
  for (const [k, t] of total) {
    if (out.some((s) => key(s) === k)) continue;
    const have = haveAll.get(k) ?? 0;
    if (have < t.need) out.push({ ...t, have });
  }
  return out;
}

export type OwnLot = OpenLot & { movement_id: string };

/**
 * The buckets whose OWN lots cannot cover the cancel. A cancel takes its units
 * out of exactly the lots this document created (FIFO trigger 20261201T2100),
 * so another receipt's lot of the same item or batch does not count. A bucket
 * where the document created no lot at all (an addition that refilled earlier
 * lots, or history from before lots were linked) is left to shortBuckets.
 */
export function shortOwnLots(needs: ReadonlyArray<ReverseNeed>, ownLots: ReadonlyArray<OwnLot>): ReverseShort[] {
  const have = new Map<string, number>();
  for (const l of ownLots) {
    const k = `${key(l)}::${l.batch_no ?? ''}`;
    have.set(k, (have.get(k) ?? 0) + Math.max(0, Number(l.qty_remaining) || 0));
  }
  const out: ReverseShort[] = [];
  for (const n of needs) {
    const k = `${key(n)}::${n.batch_no ?? ''}`;
    if (!have.has(k)) continue;
    const h = have.get(k) ?? 0;
    if (h < n.need) out.push({ ...n, have: h });
  }
  return out;
}

/** The plain-English refusal: where the goods were, which documents took them, what to do. */
export function goodsAlreadyMovedMessage(s: ReverseShort, warehouse: string, takenBy: ReadonlyArray<string>, docNo: string): string {
  const what = `${s.item_code}${s.batch_no ? ` (batch ${s.batch_no})` : ''}: ${Math.max(0, s.have)} of ${s.need} still there`;
  return takenBy.length > 0
    ? `These goods have already left ${warehouse} on ${takenBy.join(', ')}; cancel or return ${takenBy.length > 1 ? 'those' : 'that'} first, then cancel ${docNo}. (${what}.)`
    : `These goods have already left ${warehouse} (${what}); bring them back first, then cancel ${docNo}.`;
}

const unreadable = (what: string, message: string): ReverseRefusal => ({
  status: 503,
  body: { error: 'reverse_check_unreadable', message: `Nothing was cancelled: ${what} could not be read to check the goods are still there (${message}). Please try again.` },
});

/**
 * Refuse a cancel whose reversal would drive a stock bucket negative: the goods
 * the document put in have already moved on (sold, shipped, transferred out).
 * The reversal itself is allowed to go negative (the FIFO trigger permits it),
 * so this is the only thing standing between a cancel and phantom stock.
 * Fails CLOSED: a read that errors refuses the cancel rather than guessing.
 */
export async function reverseWouldGoNegative(
  sb: Db, args: { sourceDocTypes: ReadonlyArray<string>; docId: string; docNo: string; companyId: number | null },
): Promise<ReverseRefusal | null> {
  return reverseWouldGoNegativeBucketed(sb, args, (movs) => movs);
}

/** reverseWouldGoNegative with the document's own bucket grouping: a Houzs
 *  pooled stock adjustment counts its SA / STK pool draws on the no-batch line
 *  (asPoolBuckets), exactly as its edit and cancel do. */
export async function reverseWouldGoNegativeBucketed(
  sb: Db, args: { sourceDocTypes: ReadonlyArray<string>; docId: string; docNo: string; companyId: number | null },
  bucketed: (movs: DocMovement[]) => DocMovement[],
): Promise<ReverseRefusal | null> {
  const { data: movs, error: movErr } = await scopeToCompanyIdOrOpen(sb.from('inventory_movements')
    .select('id, movement_type, warehouse_id, item_code, variant_key, batch_no, qty, created_at, reverses_movement_id')
    .eq('source_doc_id', args.docId).in('source_doc_type', [...args.sourceDocTypes]), args.companyId);
  if (movErr) return unreadable('the stock this document booked', movErr.message);
  const needs = netInBuckets(bucketed((movs ?? []) as DocMovement[]));
  if (needs.length === 0) return null;

  const warehouses = [...new Set(needs.map((n) => n.warehouse_id))];
  const items = [...new Set(needs.map((n) => n.item_code))];
  const { data: lots, error: lotErr } = await pgrestIn(scopeToCompanyIdOrOpen(sb.from('inventory_lots')
    .select('warehouse_id, item_code, variant_key, batch_no, qty_remaining')
    .in('warehouse_id', warehouses).gt('qty_remaining', 0), args.companyId), 'item_code', items);
  if (lotErr) return unreadable('the stock on hand', lotErr.message);
  const additionIds = ((movs ?? []) as Array<DocMovement & { id?: string; reverses_movement_id?: string | null }>)
    .filter((m) => m.id && !m.reverses_movement_id && Number(m.qty) > 0 && (m.movement_type === 'IN' || m.movement_type === 'ADJUSTMENT'))
    .map((m) => m.id as string);
  let ownLots: OwnLot[] = [];
  if (additionIds.length > 0) {
    const { data: own, error: ownErr } = await pgrestIn(scopeToCompanyIdOrOpen(sb.from('inventory_lots')
      .select('movement_id, warehouse_id, item_code, variant_key, batch_no, qty_remaining'), args.companyId), 'movement_id', additionIds);
    if (ownErr) return unreadable('the lots this document created', ownErr.message);
    ownLots = (own ?? []) as OwnLot[];
  }
  const short = [...shortOwnLots(needs, ownLots), ...shortBuckets(needs, (lots ?? []) as OpenLot[])];
  const first = short.at(0);
  if (!first) return null;

  const { data: wh, error: whErr } = await scopeToCompanyIdOrOpen(sb.from('warehouses').select('code, name').eq('id', first.warehouse_id), args.companyId).maybeSingle();
  const warehouse = whErr || !wh ? 'that warehouse' : String((wh as { name?: string | null; code?: string | null }).name ?? (wh as { code?: string | null }).code ?? 'that warehouse');
  let takers = scopeToCompanyIdOrOpen(sb.from('inventory_movements')
    .select('source_doc_no, movement_type, qty')
    .eq('warehouse_id', first.warehouse_id).eq('item_code', first.item_code).eq('variant_key', first.variant_key)
    .in('movement_type', ['OUT', 'ADJUSTMENT']).neq('source_doc_id', args.docId), args.companyId);
  if (first.since) takers = takers.gte('created_at', first.since);
  const { data: outs, error: outErr } = await takers.order('created_at', { ascending: false }).limit(10);
  const takenBy = outErr ? [] : [...new Set(((outs ?? []) as Array<{ source_doc_no: string | null; movement_type: string; qty: number }>)
    .filter((o) => o.movement_type === 'OUT' || Number(o.qty) < 0)
    .map((o) => o.source_doc_no).filter((x): x is string => !!x))].slice(0, 3);
  return { status: 409, body: { error: 'goods_already_moved', message: goodsAlreadyMovedMessage(first, warehouse, takenBy, args.docNo) } };
}
