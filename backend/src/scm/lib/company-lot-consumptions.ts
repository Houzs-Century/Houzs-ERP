/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and its untyped rows, as in stock-source-chain.ts */
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import { pgrestIn } from './pgrest-in-list';

/**
 * Lot consumption rows whose LOT belongs to `companyId`, read by `column` (a
 * document id, a lot id or an item code). The company boundary is the lot's
 * company_id, not the consumption row's: until migration 20261227T1200 the FIFO
 * functions inserted without company_id, so 2990 draws made before it carry the
 * HOUZS column default until they are repaired (2990-DO-2612-023).
 * A row whose lot is another company's is dropped. Throws on a failed read.
 */
export async function readCompanyLotConsumptions<T extends { lot_id: string }>(
  sb: any,
  companyId: number,
  cols: string,
  column: 'source_doc_id' | 'lot_id' | 'item_code',
  values: readonly string[],
  extra: ((q: any) => any) | null,
): Promise<T[]> {
  const ids = [...new Set(values.filter(Boolean))];
  if (ids.length === 0) return [];
  const cons = await chunkIn<T>(ids, (part, from, to) => {
    let q = pgrestIn(sb.from('inventory_lot_consumptions').select(cols), column, part);
    if (extra) q = extra(q);
    return q.order('id').range(from, to);
  });
  if (cons.error) throw new Error(`inventory_lot_consumptions: ${cons.error.message}`);
  const lotIds = [...new Set(cons.data.map((c) => c.lot_id).filter(Boolean))];
  const lots = await chunkIn<{ id: string }>(lotIds, (part, from, to) =>
    scopeToCompanyId(pgrestIn(sb.from('inventory_lots').select('id'), 'id', part), companyId).order('id').range(from, to));
  if (lots.error) throw new Error(`inventory_lots: ${lots.error.message}`);
  const own = new Set(lots.data.map((l) => l.id));
  return cons.data.filter((c) => own.has(c.lot_id));
}

/** The SKU rename's leg on the consumption ledger: rows whose LOT is this company's. */
export async function renameCompanyLotConsumptions(
  sb: any, companyId: number, from: string, to: string,
): Promise<{ error: { message: string; code?: string } | null; count: number }> {
  let count = 0;
  try {
    const rows = await readCompanyLotConsumptions<{ id: string; lot_id: string }>(sb, companyId, 'id, lot_id', 'item_code', [from], null);
    for (let i = 0; i < rows.length; i += 200) {
      // company-scope: these ids were read above through their LOT's company; the row's own company_id is the value that can be wrong.
      const res = await sb.from('inventory_lot_consumptions').update({ item_code: to }, { count: 'exact' })
        .in('id', rows.slice(i, i + 200).map((r) => r.id)).eq('item_code', from);
      if (res.error) return { error: res.error, count };
      count += res.count ?? 0;
    }
  } catch (e) {
    return { error: { message: e instanceof Error ? e.message : String(e) }, count };
  }
  return { error: null, count };
}
