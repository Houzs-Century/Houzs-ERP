/* A stock or SO save answers before the whole-company allocation re-walk
   (port of Conts D16). The re-walk runs on the request's waitUntil; a burst of
   saves shares one catch-up sweep; scripts, cron and unit tests still run it
   inline; the manual "Re-allocate stock" endpoint still waits for its result. */
import { describe, expect, it, vi } from 'vitest';

const recompute = vi.fn();
vi.mock('../src/scm/lib/so-stock-allocation', () => ({ recomputeSoStockAllocation: (sb: unknown) => recompute(sb) }));

import { withAfterResponse } from '../src/lib/after-response';
import { drainCoalesced, drainStockAllocationRecomputeWithClient, recomputeAllocationAfterSave } from '../src/scm/lib/stock-allocation-job';
import { enqueueStockAllocationRecompute } from '../src/scm/lib/stock-allocation-queue';
import { fakeSb } from '../src/scm/lib/fake-postgrest';

const DONE = { ok: true, linesFlipped: 0, ordersAdvanced: 0, ordersRegressed: 0 };

/* A queue table with nothing pending: the catch-up drain reads once and stops. */
function emptyQueueSb(reads: string[]) {
  const chain = (): Record<string, unknown> => {
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'or', 'update', 'delete', 'upsert']) b[m] = () => b;
    b.maybeSingle = async () => ({ data: null, error: null });
    return b;
  };
  return { from: (t: string) => { reads.push(t); return chain(); } };
}

describe('recomputeAllocationAfterSave', () => {
  it('inside a request: returns before the sweep finishes and hands it to waitUntil', async () => {
    recompute.mockReset();
    let finish!: () => void;
    recompute.mockImplementation(() => new Promise((ok) => { finish = () => ok(DONE); }));
    const waited: Promise<unknown>[] = [];
    const reads: string[] = [];
    await withAfterResponse((p) => { waited.push(p); }, () => recomputeAllocationAfterSave(emptyQueueSb(reads), 'test-save'));
    expect(waited).toHaveLength(1);
    await vi.waitFor(() => { expect(recompute).toHaveBeenCalledTimes(1); });
    const queuedFirst = reads.length;
    expect(queuedFirst).toBe(1);
    finish();
    await waited[0];
    expect(reads.length).toBeGreaterThan(queuedFirst);
  });

  it('outside a request (cron, scripts, tests): runs the sweep inline as before', async () => {
    recompute.mockReset();
    recompute.mockResolvedValue(DONE);
    await recomputeAllocationAfterSave(emptyQueueSb([]), 'script');
    expect(recompute).toHaveBeenCalledTimes(1);
  });

  it('a save whose sweep lost the lock leaves the catch-up to the running sweep', async () => {
    recompute.mockReset();
    recompute.mockResolvedValue({ ...DONE, reason: 'another_recompute_in_progress', queuedForRetry: true });
    const reads: string[] = [];
    await recomputeAllocationAfterSave(emptyQueueSb(reads), 'loser');
    expect(reads).toEqual(['stock_allocation_recompute_queue']);
  });

  it('a failing sweep is logged, never thrown into the save', async () => {
    recompute.mockReset();
    recompute.mockRejectedValue(new Error('boom'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(recomputeAllocationAfterSave(emptyQueueSb([]), 'boom')).resolves.toBeUndefined();
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe('a sweep that Cloudflare stops halfway', () => {
  const QUEUE = 'stock_allocation_recompute_queue';
  const stopped = () => new Promise<never>(() => undefined);
  const untilSweeping = () => vi.waitFor(() => { expect(recompute).toHaveBeenCalled(); });

  it('leaves a row, and the 5-minute job runs the sweep again and clears it', async () => {
    recompute.mockReset();
    recompute.mockImplementationOnce(stopped).mockResolvedValue(DONE);
    const sb = fakeSb({ [QUEUE]: [] });
    void recomputeAllocationAfterSave(sb, 'stopped');
    await untilSweeping();
    expect(sb.tables[QUEUE]).toHaveLength(1);
    const job = () => drainStockAllocationRecomputeWithClient(sb, (db) => recompute(db));

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 50_000 });
    try {
      expect(await job()).toMatchObject({ processed: false, reason: 'backoff_not_due' });
      expect(recompute).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(20_000);
      expect(await job()).toMatchObject({ completed: true });
    } finally { vi.useRealTimers(); }
    expect(recompute).toHaveBeenCalledTimes(2);
    expect(sb.tables[QUEUE]).toEqual([]);
  });

  it('a sweep that finishes clears its own row and does not sweep twice', async () => {
    recompute.mockReset();
    recompute.mockResolvedValue(DONE);
    const sb = fakeSb({ [QUEUE]: [] });
    await recomputeAllocationAfterSave(sb, 'finished');
    expect(recompute).toHaveBeenCalledTimes(1);
    expect(sb.tables[QUEUE]).toEqual([]);
  });

  it('a save that queued during the sweep is swept too', async () => {
    recompute.mockReset();
    const sb = fakeSb({ [QUEUE]: [] });
    recompute.mockImplementationOnce(async () => { await enqueueStockAllocationRecompute(sb, 'newer-save'); return DONE; }).mockResolvedValue(DONE);
    await recomputeAllocationAfterSave(sb, 'overtaken');
    expect(recompute).toHaveBeenCalledTimes(2);
    expect(sb.tables[QUEUE]).toEqual([]);
  });

  it('a queue that cannot be written does not stop the sweep', async () => {
    recompute.mockReset();
    recompute.mockResolvedValue(DONE);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sb = fakeSb({ [QUEUE]: [] });
    const from = (table: string) => Object.assign(sb.from(table), { upsert: async () => ({ error: { message: 'queue table unavailable' } }) });
    await recomputeAllocationAfterSave({ from }, 'no queue');
    expect(recompute).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });
});

describe('drainCoalesced', () => {
  it('runs again while saves keep arriving, then stops', async () => {
    const drain = vi.fn()
      .mockResolvedValueOnce({ processed: true, completed: false, deferred: true, reason: 'new_work_arrived' })
      .mockResolvedValueOnce({ processed: true, completed: true });
    const r = await drainCoalesced({}, drain);
    expect(drain).toHaveBeenCalledTimes(2);
    expect(r.completed).toBe(true);
  });

  it('is bounded: a constant stream leaves the row for the cron', async () => {
    const drain = vi.fn().mockResolvedValue({ processed: true, completed: false, deferred: true, reason: 'new_work_arrived' });
    await drainCoalesced({}, drain);
    expect(drain).toHaveBeenCalledTimes(4);
  });

  it('does not repeat when another sweep holds the job', async () => {
    const drain = vi.fn().mockResolvedValue({ processed: false, completed: false, deferred: true, reason: 'job_already_claimed' });
    await drainCoalesced({}, drain);
    expect(drain).toHaveBeenCalledTimes(1);
  });
});

describe('no save route waits for the whole-company sweep', () => {
  const sources = import.meta.glob(['../src/scm/**/*.ts', '!../src/scm/**/*.test.ts'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
  it('only the manual "Re-allocate stock" endpoint and the job itself call the sweep inline', () => {
    const inline = Object.entries(sources)
      .map(([f, src]) => ({ f, n: src.split('await recomputeSoStockAllocation(').length - 1 }))
      .filter((x) => x.n > 0)
      .map((x) => `${x.f.replace('../', '')}:${x.n}`)
      .sort();
    expect(inline).toEqual([
      'src/scm/lib/so-stock-allocation.ts:1', // its own comment
      'src/scm/lib/stock-allocation-job.ts:1',
      'src/scm/routes/mfg-sales-orders.ts:1',
    ]);
  });
});
