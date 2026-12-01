import { describe, expect, test } from 'vitest';
import doRouteSrc from '../routes/delivery-orders-mfg.ts?raw';
import { cancelDoAtomically, isDoCancelFlipMiss } from './do-cancel-atomic';
import type { StockTx } from './stock-post-tx';

function fakeTx(log: string[]): StockTx {
  return (async (work: (t: never) => Promise<{ ok: boolean }>) => {
    const out = await work({} as never);
    log.push(out.ok ? 'commit' : 'rollback');
    return out;
  }) as StockTx;
}

const flipOk = async () => ({ data: { id: 'do-1', status: 'CANCELLED' }, error: null });

describe('cancelDoAtomically', () => {
  test('a failed stock reversal rolls the cancel back', async () => {
    const log: string[] = [];
    const out = await cancelDoAtomically(fakeTx(log), flipOk, async () => ({ errors: ['DO reversal movements failed: boom'], written: [] }));
    expect(out.ok).toBe(false);
    expect(log).toEqual(['rollback']);
    expect(!out.ok && !isDoCancelFlipMiss(out) && out.detail).toContain('boom');
  });

  test('a clean reversal commits with what it wrote', async () => {
    const log: string[] = [];
    const out = await cancelDoAtomically(fakeTx(log), flipOk, async () => ({ errors: [], written: ['row'] }));
    expect(out).toEqual({ ok: true, data: { id: 'do-1', status: 'CANCELLED' }, written: ['row'] });
    expect(log).toEqual(['commit']);
  });

  test('a flip that matched nothing (already cancelled) reverses nothing', async () => {
    let reversed = false;
    const out = await cancelDoAtomically(fakeTx([]), async () => ({ data: null, error: null }), async () => { reversed = true; return { errors: [], written: [] }; });
    expect(isDoCancelFlipMiss(out)).toBe(true);
    expect(reversed).toBe(false);
  });

  test('the two-step path never answers success with the stock not reversed', () => {
    const src = doRouteSrc;
    expect(src).toContain('cancelDoAtomically(cancelTx, flip,');
    expect(src).toContain("error: 'stock_not_reversed'");
  });
});
