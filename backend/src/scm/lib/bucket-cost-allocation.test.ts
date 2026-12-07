import { describe, it, expect } from 'vitest';
import { allocateAcrossBuckets, allocateBucketCost, rescueUnmatchedLines } from './bucket-cost-allocation';


const sum = (m: Map<string, { lineCostSen: number }>) =>
  [...m.values()].reduce((s, v) => s + v.lineCostSen, 0);

describe('allocateBucketCost — the shares always sum to the bucket', () => {
  it('a sub-sen unit cost no longer INVENTS money (B5, the doubling direction)', () => {
    const got = allocateBucketCost([{ id: 'a', qty: 100 }], 50);
    expect(sum(got)).toBe(50);
    expect(got.get('a')!.lineCostSen).toBe(50);
  });

  it('a sub-sen unit cost no longer DESTROYS money (the quieter direction)', () => {
    const got = allocateBucketCost([{ id: 'a', qty: 100 }], 40);
    expect(sum(got)).toBe(40);
    expect(got.get('a')!.lineCostSen).toBe(40);
  });

  it('splits across lines and the remainder lands on the last one', () => {
    const got = allocateBucketCost(
      [{ id: 'a', qty: 1 }, { id: 'b', qty: 1 }, { id: 'c', qty: 1 }], 100,
    );
    expect(sum(got)).toBe(100);
    expect(got.get('c')!.lineCostSen).toBe(34);
  });

  it('splits by QUANTITY, not per line', () => {
    const got = allocateBucketCost([{ id: 'a', qty: 1 }, { id: 'b', qty: 3 }], 400);
    expect(sum(got)).toBe(400);
    expect(got.get('a')!.lineCostSen).toBe(100);
    expect(got.get('b')!.lineCostSen).toBe(300);
  });

  it('an exact whole-sen split is unchanged — the common case must not move', () => {
    const got = allocateBucketCost([{ id: 'a', qty: 2 }, { id: 'b', qty: 2 }], 1000);
    expect(sum(got)).toBe(1000);
    expect(got.get('a')!.lineCostSen).toBe(500);
    expect(got.get('a')!.unitCostSen).toBe(250);
  });

  it('a line with no quantity gets nothing, and does not eat the remainder', () => {
    const got = allocateBucketCost([{ id: 'a', qty: 0 }, { id: 'b', qty: 5 }], 999);
    expect(sum(got)).toBe(999);
    expect(got.get('a')!.lineCostSen).toBe(0);
    expect(got.get('b')!.lineCostSen).toBe(999);
  });

  it('a bucket with no quantity anywhere allocates nothing rather than inventing a basis', () => {
    const got = allocateBucketCost([{ id: 'a', qty: 0 }], 500);
    expect(sum(got)).toBe(0);
  });

  it('zero cost stays zero across many lines', () => {
    const got = allocateBucketCost([{ id: 'a', qty: 7 }, { id: 'b', qty: 3 }], 0);
    expect(sum(got)).toBe(0);
  });

  it('the unit cost is DERIVED from the share, and may round — the share does not', () => {
    const got = allocateBucketCost([{ id: 'a', qty: 3 }], 10);
    expect(got.get('a')!.lineCostSen).toBe(10);
    expect(got.get('a')!.unitCostSen).toBe(3);
  });
});

describe('rescueUnmatchedLines: a line whose spec changed after the ship still finds its OUT', () => {
  const buckets = new Map([
    ['KL::JAGER-(K)::gap=8"::', { net_qty: 1, net_cost: 30500 }],
    ['KL::PIL::::', { net_qty: 2, net_cost: 4000 }],
  ]);
  const key = (it: { k: string }) => it.k;

  it('maps the one unmatched line to the one unclaimed bucket of the same warehouse and item', () => {
    const items = [{ id: 'a', qty: 1, k: 'KL::JAGER-(K)::gap=12"::' }, { id: 'b', qty: 2, k: 'KL::PIL::::' }];
    const rescued = rescueUnmatchedLines(items, buckets, key);
    expect([...rescued]).toEqual([['a', 'KL::JAGER-(K)::gap=8"::']]);
    const alloc = allocateAcrossBuckets(items, buckets, (it) => rescued.get(it.id) ?? key(it));
    expect(alloc.get('a')).toEqual({ lineCostSen: 30500, unitCostSen: 30500 });
  });

  it('leaves it alone when the quantity differs', () => {
    expect(rescueUnmatchedLines([{ id: 'a', qty: 2, k: 'KL::JAGER-(K)::gap=12"::' }], buckets, key).size).toBe(0);
  });

  it('leaves it alone when two lines of the item are unmatched', () => {
    const items = [{ id: 'a', qty: 1, k: 'KL::JAGER-(K)::x::' }, { id: 'c', qty: 1, k: 'KL::JAGER-(K)::y::' }];
    expect(rescueUnmatchedLines(items, buckets, key).size).toBe(0);
  });

  it('never takes a bucket another line already matched, nor one in another warehouse', () => {
    const items = [{ id: 'a', qty: 1, k: 'PG::JAGER-(K)::gap=12"::' }];
    expect(rescueUnmatchedLines(items, buckets, key).size).toBe(0);
  });
});
