import { describe, expect, it } from 'vitest';
import { confirmInTurn, confirmSummary } from './batch-confirm';

describe('confirmInTurn', () => {
  it('goes through the rows one after another and a refusal does not stop the rest', async () => {
    const order: string[] = [];
    const started: number[] = [];
    const out = await confirmInTurn(['A', 'B', 'C', 'D'], (r) => r, async (r) => {
      order.push(`start ${r}`);
      await Promise.resolve();
      order.push(`end ${r}`);
      if (r === 'B') throw new Error('Already billed');
      return { problem: r === 'C' ? 'Stock was not received' : null, ledgerGap: r === 'A' ? null : 'No product group.' };
    }, (n) => started.push(n));
    expect(started).toEqual([1, 2, 3, 4]);
    expect(order).toEqual(['start A', 'end A', 'start B', 'end B', 'start C', 'end C', 'start D', 'end D']);
    expect(out.done).toEqual(['A', 'D']);
    expect(out.failed).toEqual([{ doc: 'B', reason: 'Already billed' }, { doc: 'C', reason: 'Stock was not received' }]);
    expect(out.unposted).toEqual([{ doc: 'D', reason: 'No product group.' }]);
  });
});

describe('confirmSummary', () => {
  it('counts against what was ticked and names each one left behind', () => {
    expect(confirmSummary('goods receipt', { done: ['A', 'B'], failed: [], unposted: [] })).toMatchObject({ title: '2 of 2 confirmed', tone: 'info' });
    const s = confirmSummary('goods receipt', { done: ['A'], failed: [{ doc: 'B', reason: 'No lines' }], unposted: [] });
    expect(s).toMatchObject({ title: '1 of 2 confirmed', tone: 'error' });
    expect(s.body).toContain('B: No lines');
  });

  it('a confirmed one the ledger does not have still counts, and is named with its reason once', () => {
    const s = confirmSummary('invoice', { done: ['PI-1', 'PI-2'], failed: [], unposted: [{ doc: 'PI-2', reason: 'PI-2 has a line with no product group.' }] });
    expect(s).toMatchObject({ title: '2 of 2 confirmed', tone: 'error' });
    expect(s.body).toContain('Confirmed, but not in the ledger yet:\nPI-2 has a line with no product group.');
    expect(s.body).not.toContain('Not confirmed');
  });
});
