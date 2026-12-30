import { describe, expect, it } from 'vitest';
import { withRunningBalance } from './running-balance';

const time = (minute: number) => `2026-12-29T08:${String(minute).padStart(2, '0')}:00.123456+00:00`;
const mv = (minute: number, movement_type: 'IN' | 'OUT' | 'ADJUSTMENT' | 'TRANSFER', qty: number) => ({ movement_type, qty, created_at: time(minute) });
const at = (warehouse_id: string, qty: number, minute: number, item_code = 'PILLOW') => ({ item_code, warehouse_id, qty, last_movement_at: time(minute) });
const run = (rows: ReturnType<typeof mv>[], balances: ReturnType<typeof at>[] | undefined, warehouseId: string | null = null) =>
  withRunningBalance(rows, balances, 'PILLOW', warehouseId).map((r) => r.runningBalance);

describe('running balance', () => {
  it('starts from the stock on hand when older movements are not in the list', () => {
    expect(run([mv(9, 'OUT', 2), mv(8, 'OUT', 1), mv(7, 'IN', 5)], [at('kl', 638, 9)])).toEqual([638, 640, 641]);
  });

  it('gives the same answer as counting from 0 when every movement is in the list', () => {
    expect(run([mv(9, 'TRANSFER', -1), mv(8, 'ADJUSTMENT', -2), mv(7, 'OUT', 3), mv(6, 'IN', 10)], [at('kl', 4, 9)])).toEqual([4, 5, 7, 10]);
  });

  it('adds every variant and warehouse of the SKU, or only the chosen warehouse', () => {
    const balances = [at('kl', 300, 9), at('kl', 21, 8), at('pg', 165, 7), at('kl', 9, 9, 'OTHER')];
    expect(run([mv(9, 'OUT', 2)], balances)).toEqual([486]);
    expect(run([mv(9, 'OUT', 2)], balances, 'kl')).toEqual([321]);
  });

  it('adds a movement that is newer than the loaded stock on hand', () => {
    expect(run([mv(9, 'OUT', 2), mv(8, 'OUT', 1)], [at('kl', 321, 8)])).toEqual([319, 321]);
    expect(run([mv(9, 'IN', 5)], [])).toEqual([5]);
  });

  it('gives no number when the stock on hand is unknown or newer than the list', () => {
    expect(run([mv(9, 'OUT', 2), mv(8, 'IN', 5)], undefined)).toEqual([null, null]);
    expect(run([mv(8, 'IN', 5)], [at('kl', 3, 9)])).toEqual([null]);
  });
});
