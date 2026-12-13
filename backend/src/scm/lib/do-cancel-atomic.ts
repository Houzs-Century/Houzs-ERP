import { STOCK_TX_ROLLED_BACK, stockTxFailureBody, type StockTx, type StockTxClient } from './stock-post-tx';

export type DoCancelFlipResult = { data: { id: string; status: string } | null; error: { message: string; code?: string } | null };
export type DoCancelFlip = (tx: StockTxClient) => Promise<DoCancelFlipResult>;
export type DoCancelReverse<W> = (tx: StockTxClient) => Promise<{ errors: string[]; written: W }>;

export type DoCancelFlipMiss = { ok: false; reason: 'flip'; status: 409; flip: DoCancelFlipResult };
export type DoCancelStockFailure = { ok: false; reason: string; status: number; detail?: string };
export type DoCancelOutcome<W> =
  | { ok: true; data: { id: string; status: string }; written: W }
  | DoCancelFlipMiss
  | DoCancelStockFailure;

export const isDoCancelFlipMiss = <W>(o: DoCancelOutcome<W>): o is DoCancelFlipMiss => !o.ok && 'flip' in o;

/**
 * The DO cancel: the flip to CANCELLED and the stock reversal in ONE
 * transaction. A reversal that reports any error rolls the flip back with it,
 * so a DO never reads CANCELLED (freeing its SO qty) while the goods it took
 * out are still off the books.
 */
export async function cancelDoAtomically<W>(tx: StockTx, flip: DoCancelFlip, reverse: DoCancelReverse<W>): Promise<DoCancelOutcome<W>> {
  return tx(async (t): Promise<DoCancelOutcome<W>> => {
    const f = await flip(t);
    if (f.error || !f.data) return { ok: false, reason: 'flip', status: 409, flip: f };
    const core = await reverse(t);
    if (core.errors.length > 0) return { ok: false, reason: STOCK_TX_ROLLED_BACK, status: 503, detail: core.errors.join('; ') };
    return { ok: true, data: f.data, written: core.written };
  });
}

/** The answer for a cancel whose transaction rolled back. Nothing was written. */
export function doCancelStockFailureBody(f: { reason: string; detail?: string }): object {
  return {
    ...stockTxFailureBody('cancelled', f),
    message: 'Nothing was cancelled: the stock this Delivery Order took out could not be put back, so the cancel was rolled back as a whole. Please try again.',
  };
}
