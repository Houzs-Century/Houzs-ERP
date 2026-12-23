import { describe, expect, it } from 'vitest';
import type { BoardDo, SoBoardMaps } from './delivery-board-maps';
import { bandRows } from './delivery-board-window';
import { balanceUndated, countDeliveredPerDo, soRowParts } from './delivery-board-split';

const dO = (id: string, status: string, ownDate: string | null): BoardDo => ({ id, do_number: `DO-${id}`, status, ownDate } as unknown as BoardDo);
const maps = (dos: BoardDo[], delivered: number, remaining: number, drafted: number): SoBoardMaps => ({
  doByDoc: new Map([['SO-1', dos]]), deliveredByDoc: new Map([['SO-1', delivered]]),
  remainingByDoc: new Map([['SO-1', remaining]]), draftedByDoc: new Map([['SO-1', drafted]]),
} as unknown as SoBoardMaps);
const keys = (m: SoBoardMaps, status: string) => soRowParts('SO-1', status, m).map((p) => p.rowKey);

describe('the rows of one sales order (owner 2026-12-22: one row per delivery order)', () => {
  it('stays one row with no delivery order, and with one that carries everything', () => {
    expect(keys(maps([], 0, 3, 0), 'CONFIRMED')).toEqual(['SO-1']);
    expect(soRowParts('SO-1', 'CONFIRMED', maps([dO('a', 'LOADED', null)], 3, 0, 0))).toMatchObject([{ split: null, rowKey: 'SO-1' }]);
  });
  it('opens one row per delivery order, the first keeping the order number as its key', () => {
    const parts = soRowParts('SO-1', 'CONFIRMED', maps([dO('a', 'DELIVERED', null), dO('b', 'LOADED', '2026-12-30')], 3, 0, 0));
    expect(parts.map((p) => [p.rowKey, p.split, p.ownDate, p.arrived])).toEqual([['SO-1', 'do', null, true], ['SO-1#b', 'do', '2026-12-30', false]]);
  });
  it('adds a Balance row while goods are on no delivery order', () => {
    expect(keys(maps([dO('a', 'LOADED', null)], 1, 2, 0), 'CONFIRMED')).toEqual(['SO-1', 'SO-1#BALANCE']);
    expect(keys(maps([dO('a', 'DRAFT', null)], 0, 2, 2), 'CONFIRMED')).toEqual(['SO-1']);
    expect(keys(maps([dO('a', 'DELIVERED', null)], 1, 2, 0), 'DELIVERED')).toEqual(['SO-1']);
  });
  it('leaves Balance without a date while the order\'s date is still a delivery order\'s', () => {
    const undated = (dos: BoardDo[], soDate: string | null, exec: Record<string, { delivered_at: string | null; do_date: string | null }>) =>
      balanceUndated(soRowParts('SO-1', 'CONFIRMED', maps(dos, 1, 2, 0)).at(-1)!, soDate, dos, new Map(Object.entries(exec)) as unknown as SoBoardMaps['doExecById']);
    const day = { delivered_at: '2026-12-01T02:00:00Z', do_date: '2026-11-30' };
    expect(undated([dO('a', 'LOADED', null)], '2026-12-23', {})).toBe(true);
    expect(undated([dO('a', 'LOADED', '2026-12-23')], '2026-12-30', {})).toBe(false);
    expect(undated([dO('a', 'LOADED', '2026-12-23'), dO('b', 'LOADED', null)], '2026-12-30', {})).toBe(true);
    expect(undated([dO('a', 'DELIVERED', null)], '2026-12-01', { a: day })).toBe(true);
    expect(undated([dO('a', 'DELIVERED', null)], '2026-12-20', { a: day })).toBe(false);
    expect(undated([dO('a', 'LOADED', '2026-12-23')], null, {})).toBe(true);
    const whole = soRowParts('SO-1', 'CONFIRMED', maps([dO('a', 'LOADED', null)], 3, 0, 0))[0]!;
    expect(balanceUndated(whole, null, [], new Map())).toBe(false);
  });
  it('reads an undated Balance in the band of its order, once', () => {
    const row = { row_type: 'so', effective_delivery_date: null, band_date: '2026-12-23' };
    const bands = ([1, 2, 3, 4, 5] as const).filter((band) => bandRows([row], { band, page: 0 }, '2026-12-22').length > 0);
    expect(bands).toEqual([1]);
  });
  it('counts a delivered order once per delivery order, each on its own date', () => {
    const rows = [{ doc_no: 'SO-1', amended_delivery_date: '2026-12-01' }, { doc_no: 'SO-2', amended_delivery_date: null }];
    expect(countDeliveredPerDo(rows, new Map([['SO-1', [null, '2026-12-09']]])).map((r) => r.amended_delivery_date)).toEqual(['2026-12-01', '2026-12-09', null]);
  });
});
