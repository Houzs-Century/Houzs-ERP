import { scopeToCompanyId } from './companyScope';
import { pgrestIn } from './pgrest-in-list';
import { paginateAll } from './paginate-all';

export type CountedLine = { item_code: string; variant_key: string | null; counted_at: string | null };
type Movement = { item_code: string; variant_key: string | null; movement_type: string; qty: number; created_at: string; source_doc_no: string | null };
export type MovedLine = { itemCode: string; variantKey: string; movedQty: number; docs: string[] };

const bucket = (r: { item_code: string; variant_key: string | null }) => `${r.item_code} ${r.variant_key ?? ''}`;
const signed = (m: Movement) => (m.movement_type === 'OUT' ? -1 : m.movement_type === 'IN' || m.movement_type === 'ADJUSTMENT' ? 1 : 0) * Number(m.qty);

/** Posting sets a bucket to the figure that was counted, so an item sold an hour after it was counted was put straight back
 *  into stock. These are the counted buckets whose stock is no longer what it was at the count; in and out again by the same amount is not a change. */
export function movedSinceCount(lines: readonly CountedLine[], movements: readonly Movement[]): MovedLine[] {
  const at = new Map(lines.filter((l) => l.counted_at).map((l) => [bucket(l), Date.parse(l.counted_at!)]));
  const by = new Map<string, MovedLine>();
  for (const m of movements) {
    const counted = at.get(bucket(m));
    if (counted == null || Date.parse(m.created_at) <= counted) continue;
    const cur = by.get(bucket(m)) ?? { itemCode: m.item_code, variantKey: m.variant_key ?? '', movedQty: 0, docs: [] };
    cur.movedQty += signed(m);
    if (m.source_doc_no && !cur.docs.includes(m.source_doc_no)) cur.docs.push(m.source_doc_no);
    by.set(bucket(m), cur);
  }
  return [...by.values()].filter((l) => l.movedQty !== 0);
}

const describe = (l: MovedLine) => `${l.itemCode} (${Math.abs(l.movedQty)} ${l.movedQty < 0 ? 'out' : 'in'}${l.docs[0] ? `, ${l.docs[0]}` : ''})`;

/** One sentence under 200 characters: the screen replaces anything longer with a general one. */
export function movedMessage(moved: readonly MovedLine[]): string {
  const say = (list: string, rest: number) => `Stock moved after it was counted: ${list}${rest > 0 ? ` and ${rest} more` : ''}. Count again, or accept the counted figure.`;
  for (const n of [3, 2, 1]) {
    const text = say(moved.slice(0, n).map(describe).join(', '), moved.length - n);
    if (text.length < 200) return text;
  }
  return say(`${moved[0]!.itemCode.slice(0, 50)}…`, moved.length - 1);
}

/** Reads what moved in the warehouse since the earliest of these counts. An unreadable ledger is an error, never "nothing moved". */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routes carry an untyped supabase-js client
export async function loadMovedSinceCount(sb: any, a: { companyId: number; warehouseId: string; lines: readonly CountedLine[] }): Promise<{ moved: MovedLine[]; error: string | null }> {
  const lines = a.lines.filter((l) => l.counted_at);
  const codes = [...new Set(lines.map((l) => l.item_code))];
  const movements: Movement[] = [];
  for (let i = 0; i < codes.length; i += 200) {
    const batch = codes.slice(i, i + 200);
    const inBatch = new Set(batch);
    const since = lines.filter((l) => inBatch.has(l.item_code)).map((l) => l.counted_at!).sort((x, y) => Date.parse(x) - Date.parse(y))[0]!;
    const { data, error } = await paginateAll<Movement>((from, to) => pgrestIn(scopeToCompanyId(sb.from('inventory_movements')
      .select('item_code, variant_key, movement_type, qty, created_at, source_doc_no')
      .eq('warehouse_id', a.warehouseId).gte('created_at', since), a.companyId), 'item_code', batch).order('created_at').order('id').range(from, to));
    if (error) return { moved: [], error: error.message };
    movements.push(...(data ?? []));
  }
  return { moved: movedSinceCount(lines, movements), error: null };
}
