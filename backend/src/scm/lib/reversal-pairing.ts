/* company-scope-file: this module WRITES NOTHING. Its one read is the
   document's own movements, carrying the caller's company predicate
   (scopeToCompanyIdOrOpen); it only stamps reverses_movement_id on rows the
   caller then inserts through writeMovements / its own insert. */
import { readAll } from './paginate-all';
import { scopeToCompanyIdOrOpen } from './companyScope';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, untyped rows (same as the sibling stock libs). */
type Db = any;

export type PairableRow = {
  movement_type: 'IN' | 'OUT' | 'ADJUSTMENT' | string;
  warehouse_id: string;
  item_code: string;
  variant_key?: string | null;
  batch_no?: string | null;
  qty: number;
  reverses_movement_id?: string | null;
};

export type DocMove = {
  id: string;
  movement_type: string;
  warehouse_id: string;
  item_code: string;
  variant_key: string | null;
  batch_no?: string | null;
  qty: number;
  created_at?: string | null;
  reverses_movement_id?: string | null;
};

type Direction = 'add' | 'remove';

/** IN and a positive adjustment put units in; OUT and a negative adjustment take them out. */
export function directionOf(m: { movement_type: string; qty: number }): Direction | null {
  const q = Number(m.qty) || 0;
  if (m.movement_type === 'IN') return q > 0 ? 'add' : null;
  if (m.movement_type === 'OUT') return q > 0 ? 'remove' : null;
  if (m.movement_type === 'ADJUSTMENT') return q > 0 ? 'add' : q < 0 ? 'remove' : null;
  return null;
}

const bucketOf = (m: { warehouse_id: string; item_code: string; variant_key?: string | null }) =>
  `${m.warehouse_id}::${m.item_code}::${m.variant_key ?? ''}`;

/**
 * Cancel means it goes back exactly the way it came (owner ruling 2026-12-01).
 *
 * The FIFO trigger (migration 20261201T2100) puts a reversing movement back
 * EXACTLY when it names the movement it undoes (reverses_movement_id): undoing a
 * removal refills the very lots that removal drew, at their cost and batch;
 * undoing an addition empties the lot that addition created, not the oldest lot
 * of the bucket. This module does the naming for every cancel / qty-cut path:
 * a reversing row is split across the document's own opposite movements in the
 * same (warehouse, item, variant, batch) bucket, newest first, each piece
 * carrying the id it undoes. Units no live movement accounts for stay unnamed,
 * which is exactly the old behaviour.
 *
 * Split each reversing row across the document's live opposite movements.
 * A source is live when it is not itself a reversal and still has units no
 * other movement has named. Same batch first; an unbatched reversing row may
 * then take any batch of the bucket (it would drain FIFO otherwise). Among
 * candidates, one whose remaining units exactly equal what is owed goes first
 * (a deleted line names its own receipt), then newest first.
 * A row that already names its movement is left as it is.
 */
export function pairReversalRows<T extends PairableRow>(rows: ReadonlyArray<T>, docMoves: ReadonlyArray<DocMove>): T[] {
  const named = new Map<string, number>();
  for (const m of docMoves) {
    if (!m.reverses_movement_id) continue;
    named.set(m.reverses_movement_id, (named.get(m.reverses_movement_id) ?? 0) + Math.abs(Number(m.qty) || 0));
  }
  const left = new Map<string, number>();
  const sources = docMoves
    .filter((m) => !m.reverses_movement_id && directionOf(m) !== null)
    .map((m) => {
      left.set(m.id, Math.max(0, Math.abs(Number(m.qty) || 0) - (named.get(m.id) ?? 0)));
      return m;
    })
    .sort((a, b) => (String(b.created_at ?? '') < String(a.created_at ?? '') ? -1 : String(b.created_at ?? '') > String(a.created_at ?? '') ? 1 : (b.id < a.id ? -1 : 1)));

  const out: T[] = [];
  for (const row of rows) {
    const dir = directionOf(row);
    if (!dir || row.reverses_movement_id) { out.push(row); continue; }
    const want: Direction = dir === 'add' ? 'remove' : 'add';
    const sign = row.movement_type === 'ADJUSTMENT' && Number(row.qty) < 0 ? -1 : 1;
    let owed = Math.abs(Number(row.qty) || 0);
    const inBucket = sources.filter((s) => directionOf(s) === want && bucketOf(s) === bucketOf(row));
    const sameBatch = inBucket.filter((s) => (s.batch_no ?? null) === (row.batch_no ?? null));
    const anyBatch = row.batch_no ? [] : inBucket.filter((s) => (s.batch_no ?? null) !== null);
    for (const pool of [sameBatch, anyBatch]) {
      const ordered = [...pool].sort((a, b) => Number((left.get(b.id) ?? 0) === owed) - Number((left.get(a.id) ?? 0) === owed));
      for (const s of ordered) {
        if (owed <= 0) break;
        const avail = left.get(s.id) ?? 0;
        if (avail <= 0) continue;
        const take = Math.min(avail, owed);
        left.set(s.id, avail - take);
        owed -= take;
        out.push({ ...row, qty: sign * take, reverses_movement_id: s.id });
      }
    }
    if (owed > 0) out.push({ ...row, qty: sign * owed });
  }
  return out;
}

/** The document's own additions, each cut to what its lot still holds (by
 *  movement id), so pairReversalRows never names units already used. A
 *  movement with no entry in `lotLeft` is left as it is. */
export function capAdditions(docMoves: ReadonlyArray<DocMove>, lotLeft: ReadonlyMap<string, number>): DocMove[] {
  const named = new Map<string, number>();
  for (const m of docMoves) {
    if (m.reverses_movement_id) named.set(m.reverses_movement_id, (named.get(m.reverses_movement_id) ?? 0) + Math.abs(Number(m.qty) || 0));
  }
  return docMoves.map((m) => {
    const left = lotLeft.get(m.id);
    if (m.reverses_movement_id || directionOf(m) !== 'add' || left === undefined) return m;
    const already = named.get(m.id) ?? 0;
    const unnamed = Math.max(0, Math.abs(Number(m.qty) || 0) - already);
    return { ...m, qty: already + Math.min(unnamed, Math.max(0, left)) };
  });
}

/** The document's own movements, for pairReversalRows. null = the read failed. */
export async function loadDocMoves(
  sb: Db, args: { sourceDocTypes: ReadonlyArray<string>; docId: string; companyId: number | null },
): Promise<{ ok: true; moves: DocMove[] } | { ok: false; reason: string }> {
  const { data, error } = await readAll((from, to) => scopeToCompanyIdOrOpen(sb.from('inventory_movements')
    .select('id, movement_type, warehouse_id, item_code, variant_key, batch_no, qty, created_at, reverses_movement_id')
    .eq('source_doc_id', args.docId).in('source_doc_type', [...args.sourceDocTypes]), args.companyId).order('id').range(from, to));
  if (error) return { ok: false, reason: `the movements to reverse could not be read: ${error.message ?? String(error)}` };
  return { ok: true, moves: (data ?? []) as DocMove[] };
}

/** loadDocMoves + pairReversalRows: the rows to insert, each naming what it undoes. */
export async function withReversalRefs<T extends PairableRow>(
  sb: Db, rows: ReadonlyArray<T>, args: { sourceDocTypes: ReadonlyArray<string>; docId: string; companyId: number | null },
): Promise<{ ok: true; rows: T[] } | { ok: false; reason: string }> {
  if (rows.length === 0) return { ok: true, rows: [] };
  const loaded = await loadDocMoves(sb, args);
  if (!loaded.ok) return loaded;
  return { ok: true, rows: pairReversalRows(rows, loaded.moves) };
}
