/* company-scope-file: this module WRITES NOTHING. Its one read is the lots
   created by movements of the caller's own document, carrying the caller's
   company predicate. */
import { scopeToCompanyId } from './companyScope';
import { pgrestIn } from './pgrest-in-list';
import { directionOf, pairReversalRows, type DocMove, type PairableRow } from './reversal-pairing';
import { bucketLabel, splitDelta, type BucketDelta } from './stock-adjustment-doc';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- PostgREST client, untyped rows (same as the sibling stock libs). */
type Db = any;

export type OwnLotShort = { label: string; need: number; have: number };

type DeltaRow = PairableRow & { item_code: string; variant_key?: string | null; batch_no?: string | null };

const isOwnAddition = (m: DocMove): boolean => !m.reverses_movement_id && directionOf(m) === 'add';

function capAdditions(docMoves: ReadonlyArray<DocMove>, lotLeft: ReadonlyMap<string, number>): DocMove[] {
  const named = new Map<string, number>();
  for (const m of docMoves) {
    if (m.reverses_movement_id) named.set(m.reverses_movement_id, (named.get(m.reverses_movement_id) ?? 0) + Math.abs(Number(m.qty) || 0));
  }
  return docMoves.map((m) => {
    const left = lotLeft.get(m.id);
    if (!isOwnAddition(m) || left === undefined) return m;
    const already = named.get(m.id) ?? 0;
    const unnamed = Math.max(0, Math.abs(Number(m.qty) || 0) - already);
    return { ...m, qty: already + Math.min(unnamed, Math.max(0, left)) };
  });
}

/**
 * The movements an edited or cancelled stock adjustment writes, per changed
 * bucket. The part of a change that undoes what the document already moved
 * names the movements it undoes (reverses_movement_id), so the FIFO trigger
 * takes found stock back out of the very lot it created and puts written-off
 * stock back into the very lots it came from (owner ruling 2026-12-01, 4A). Only
 * a move past zero is a fresh, unnamed movement. Reversals come first.
 *
 * Found stock is taken back from the document's own lots by what each still
 * holds, newest first, so a reduction is not refused while another of its own
 * lots still has the units. When its own lots cannot cover the reduction, the
 * goods have moved on: `short` says so and the caller refuses.
 */
export function adjustmentDeltaRows<T extends DeltaRow>(
  deltas: ReadonlyArray<BucketDelta>,
  base: (d: BucketDelta, qty: number) => T,
  docMoves: ReadonlyArray<DocMove>,
  lotLeft: ReadonlyMap<string, number>,
): { rows: T[]; short: OwnLotShort | null } {
  const reversals: T[] = [];
  const fresh: T[] = [];
  for (const d of deltas) {
    const part = splitDelta(d);
    if (part.reverse !== 0) reversals.push(base(d, part.reverse));
    if (part.fresh !== 0) fresh.push(base(d, part.fresh));
  }
  const paired = pairReversalRows(reversals, capAdditions(docMoves, lotLeft));
  let short: OwnLotShort | null = null;
  for (const r of reversals) {
    if (Number(r.qty) >= 0) continue;
    const unnamed = paired
      .filter((p) => !p.reverses_movement_id && Number(p.qty) < 0 && p.item_code === r.item_code
        && (p.variant_key ?? '') === (r.variant_key ?? '') && (p.batch_no ?? null) === (r.batch_no ?? null))
      .reduce((s, p) => s + Math.abs(Number(p.qty)), 0);
    if (unnamed > 0) {
      const need = Math.abs(Number(r.qty));
      short = { label: bucketLabel({ item_code: r.item_code, variant_key: r.variant_key ?? '', batch_no: r.batch_no ?? null }), need, have: need - unnamed };
      break;
    }
  }
  return { rows: [...paired, ...fresh], short };
}

/** What is still in the lot each of the document's own additions created.
    Error = the read failed, so the caller refuses rather than guessing. */
export async function ownLotsLeft(sb: Db, companyId: number, docMoves: ReadonlyArray<DocMove>): Promise<Map<string, number> | Error> {
  const ids = docMoves.filter(isOwnAddition).map((m) => m.id);
  const left = new Map<string, number>();
  if (ids.length === 0) return left;
  const { data, error } = await pgrestIn(scopeToCompanyId(sb.from('inventory_lots').select('movement_id, qty_remaining'), companyId), 'movement_id', ids);
  if (error) return new Error((error as { message?: string }).message ?? String(error));
  for (const l of (data ?? []) as Array<{ movement_id: string; qty_remaining: number | null }>) {
    left.set(l.movement_id, (left.get(l.movement_id) ?? 0) + Math.max(0, Number(l.qty_remaining ?? 0)));
  }
  return left;
}

export function ownLotShortMessage(s: OwnLotShort, docNo: string, verb: 'edit' | 'cancel'): string {
  return `${s.label}: only ${s.have} of the ${s.need} units ${docNo} added are still in stock - the rest has already been used. `
    + `Bring them back (or cancel what took them) first, then ${verb} ${docNo}.`;
}
