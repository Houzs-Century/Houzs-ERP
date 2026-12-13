/* Owner 2026-12-02: goods that enter stock with no PO carry their own document
   number as the batch (a stock adjustment's SA number, a stock take's STK
   number), so every lot names where it came from. Such a batch is NOT a
   purchase order: every reader that used to take batch_no as "the PO" asks
   here first. The numbers are system-minted (`<prefix>SA-YYMM-NNN`,
   `<prefix>STK-YYMM-NNN`, see inventory-adjustments.ts / stock-takes.ts), so
   the shape is exact. PURE. */

import { HARD_BOUND_COMPANY_ID } from './binding-mode';

export type DocBatchKind = 'ADJUSTMENT' | 'STOCK_TAKE';

const SA_BATCH = /(?:^|-)SA-\d{4}-\d+$/i;
const STK_BATCH = /(?:^|-)STK-\d{4}-\d+$/i;

export function docBatchKind(batch: string | null | undefined): DocBatchKind | null {
  const b = (batch ?? '').trim();
  if (!b) return null;
  if (STK_BATCH.test(b)) return 'STOCK_TAKE';
  if (SA_BATCH.test(b)) return 'ADJUSTMENT';
  return null;
}

/** The batch as a PO number, or null when it is blank or a stock-in document's own number. */
export function poOfBatch(batch: string | null | undefined): string | null {
  const b = (batch ?? '').trim();
  if (!b || docBatchKind(b)) return null;
  return b;
}

/** Only company 1 (Houzs) stamps a no-PO stock-in with its document number (owner
 *  2026-12-02). Company 2 (2990) keeps the batch it always got: a new batch on a
 *  2990 lot could change its sofa-set coverage. */
export function stampsDocBatch(companyId: number | null): boolean {
  return companyId === HARD_BOUND_COMPANY_ID;
}

/** The batch a no-PO stock-in line gets: what the user typed, else the document number. */
export function stockInBatch(typed: string | null | undefined, docNo: string): string {
  const t = (typed ?? '').trim();
  return t || docNo;
}

type StockInLine = { qty: number; batch_no: string | null; item_code: string; variant_key: string | null };

/** Stamp the document number as the batch of every un-batched increase line (in
 *  place). On an edit, `moved` is what the document already moved: a line it
 *  moved un-batched before this rule stays un-batched, since re-batching it
 *  would reverse and re-add that stock. */
export function stampDocBatch(
  lines: StockInLine[],
  docNo: string,
  moved: ReadonlyArray<{ item_code: string; variant_key: string | null; batch_no: string | null; qty: number }>,
  companyId: number | null,
): void {
  if (!stampsDocBatch(companyId)) return;
  for (const l of lines) {
    if (l.qty <= 0 || (l.batch_no ?? '').trim()) continue;
    const legacy = moved.some((m) => m.batch_no == null && Number(m.qty) > 0
      && m.item_code === l.item_code && (m.variant_key ?? '') === (l.variant_key ?? ''));
    if (!legacy) l.batch_no = stockInBatch(l.batch_no, docNo);
  }
}
