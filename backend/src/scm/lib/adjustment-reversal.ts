/* company-scope-file: this module WRITES NOTHING. Its one read is the lots
   created by movements of the caller's own document, carrying the caller's
   company predicate. */
import { scopeToCompanyId } from './companyScope';
import { pgrestIn } from './pgrest-in-list';
import { pairReversalRows, type DocMove, type PairableRow } from './reversal-pairing';
import { bucketLabel, splitDelta, type BucketDelta } from './stock-adjustment-doc';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, untyped rows (same as the sibling stock libs). */
type Db = any;

/**
 * The movements an edited or cancelled stock adjustment writes, per changed
 * bucket. The part of a change that undoes what the document already moved
 * names the movements it undoes (reverses_movement_id), so the FIFO trigger
 * takes found stock back out of the very lot it created and puts written-off
 * stock back into the very lots it came from (owner ruling 2026-12-01, 4A). Only
 * a move past zero is a fresh, unnamed movement. Reversals come first.
 */
export function adjustmentDeltaRows<T extends PairableRow>(
  deltas: ReadonlyArray<BucketDelta>,
  base: (d: BucketDelta, qty: number) => T,
  docMoves: ReadonlyArray<DocMove>,
): T[] {
  const reversals: T[] = [];
  const fresh: T[] = [];
  for (const d of deltas) {
    const part = splitDelta(d);
    if (part.reverse !== 0) reversals.push(base(d, part.reverse));
    if (part.fresh !== 0) fresh.push(base(d, part.fresh));
  }
  return [...pairReversalRows(reversals, docMoves), ...fresh];
}

export type OwnLotShort = { label: string; need: number; have: number };

/**
 * A reversal that takes found stock back out must find it in the lot this
 * document created; if that lot was already drawn on (sold, shipped,
 * transferred), the goods have moved on and the edit / cancel is refused, as
 * a cancel is (#6185). A named movement that created no lot (it refilled
 * earlier lots, or predates lot links) is not checked here. Error = the read
 * failed, so the caller refuses rather than guessing.
 */
export async function ownLotShortfall(
  sb: Db, companyId: number,
  rows: ReadonlyArray<PairableRow & { item_code: string; variant_key?: string | null; batch_no?: string | null }>,
): Promise<OwnLotShort | null | Error> {
  const need = new Map<string, { qty: number; row: (typeof rows)[number] }>();
  for (const r of rows) {
    if (!r.reverses_movement_id || Number(r.qty) >= 0) continue;
    const cur = need.get(r.reverses_movement_id);
    need.set(r.reverses_movement_id, { qty: (cur?.qty ?? 0) + Math.abs(Number(r.qty)), row: r });
  }
  if (need.size === 0) return null;
  const { data, error } = await pgrestIn(scopeToCompanyId(sb.from('inventory_lots').select('movement_id, qty_remaining'), companyId), 'movement_id', [...need.keys()]);
  if (error) return new Error((error as { message?: string }).message ?? String(error));
  const have = new Map<string, number>();
  for (const l of (data ?? []) as Array<{ movement_id: string; qty_remaining: number | null }>) {
    have.set(l.movement_id, (have.get(l.movement_id) ?? 0) + Math.max(0, Number(l.qty_remaining ?? 0)));
  }
  for (const [movementId, n] of need) {
    if (!have.has(movementId)) continue;
    const h = have.get(movementId) ?? 0;
    if (h < n.qty) {
      return {
        label: bucketLabel({ item_code: n.row.item_code, variant_key: n.row.variant_key ?? '', batch_no: n.row.batch_no ?? null }),
        need: n.qty,
        have: h,
      };
    }
  }
  return null;
}

export function ownLotShortMessage(s: OwnLotShort, docNo: string, verb: 'edit' | 'cancel'): string {
  return `${s.label}: only ${s.have} of the ${s.need} units ${docNo} added are still in stock - the rest has already been used. `
    + `Bring them back (or cancel what took them) first, then ${verb} ${docNo}.`;
}
