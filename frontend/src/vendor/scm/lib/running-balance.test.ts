import { describe, expect, it } from 'vitest';
import { onHandOf, withRunningBalance } from './running-balance';

const mv = (movement_type: 'IN' | 'OUT' | 'ADJUSTMENT' | 'TRANSFER', qty: number) => ({ movement_type, qty });
const at = (warehouse_id: string, qty: number, item_code = 'PILLOW') => ({ item_code, warehouse_id, qty });
const balancesOf = (rows: Array<{ runningBalance: number | null }>) => rows.map((r) => r.runningBalance);

describe('running balance', () => {
  it('starts from the stock on hand when older movements are not in the list', () => {
    expect(balancesOf(withRunningBalance([mv('OUT', 2), mv('OUT', 1), mv('IN', 5)], 638))).toEqual([638, 640, 641]);
  });

  it('gives the same answer as counting from 0 when every movement is in the list', () => {
    expect(balancesOf(withRunningBalance([mv('TRANSFER', -1), mv('ADJUSTMENT', -2), mv('OUT', 3), mv('IN', 10)], 4))).toEqual([4, 5, 7, 10]);
  });

  it('gives no number while the stock on hand is unknown', () => {
    expect(balancesOf(withRunningBalance([mv('OUT', 2), mv('IN', 5)], null))).toEqual([null, null]);
  });
});

describe('stock on hand', () => {
  const balances = [at('kl', 300), at('kl', 21), at('pg', 165), at('kl', 9, 'OTHER')];

  it('adds every variant and warehouse, or only the chosen warehouse', () => {
    expect(onHandOf(balances, 'PILLOW', null)).toBe(486);
    expect(onHandOf(balances, 'PILLOW', 'kl')).toBe(321);
  });

  it('is unknown before the balances load, and 0 when the SKU has none', () => {
    expect(onHandOf(undefined, 'PILLOW', null)).toBeNull();
    expect(onHandOf([], 'PILLOW', null)).toBe(0);
  });
});
