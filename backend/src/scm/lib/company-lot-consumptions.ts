/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and its untyped rows, as in stock-source-chain.ts */
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';
import { pgrestIn } from './pgrest-in-list';

/**
 * Lot consumption rows whose LOT belongs to `companyId`, read by `column` (a
 * document id or a lot id). The company boundary is the lot's company_id, not the
 * consumption row's: scm.fn_consume_fifo inserts its rows without company_id, so an
 * un-batched 2990 stock-out or transfer draw carries the HOUZS column default and a
 * `company_id = 2` filter on the consumption table misses it (2990-DO-2612-023).
 * A row whose lot is another company's is dropped. Throws on a failed read.
 */
export async function readCompanyLotConsumptions<T extends { lot_id: string }>(
  sb: any,
  companyId: number,
  cols: string,
  column: 'source_doc_id' | 'lot_id',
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
