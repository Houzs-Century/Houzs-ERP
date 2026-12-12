import { describe, expect, it } from 'vitest';
import { addSkippedDelivered, boardSlice, inBoardDateRange, parseBoardDateRange, splitDeliveredForOpen } from './delivery-board-slice';

const rows = [
  { id: 1, delivery_state: 'PENDING_SCHEDULE', regions: ['KL'] },
  { id: 2, delivery_state: 'DELIVERED', regions: ['KL'] },
  { id: 3, delivery_state: 'DELIVERED', regions: ['KL', 'NORTHERN'] },
  { id: 4, delivery_state: 'OVERDUE', regions: ['NORTHERN'] },
];

describe('boardSlice', () => {
  it('OPEN drops Delivered rows and counts them per region', () => {
    const s = boardSlice(rows, 'OPEN');
    expect(s.orders.map((o) => o.id)).toEqual([1, 4]);
    expect(s.deliveredByRegion).toEqual({ KL: 2, NORTHERN: 1 });
  });
  it('ALL and a single state behave as before', () => {
    expect(boardSlice(rows, 'ALL').orders).toHaveLength(4);
    expect(boardSlice(rows, 'DELIVERED').orders.map((o) => o.id)).toEqual([2, 3]);
    expect(boardSlice(rows, 'ALL').deliveredByRegion).toBeNull();
  });
});

describe('splitDeliveredForOpen / addSkippedDelivered', () => {
  it('sets status-DELIVERED orders aside only for OPEN and counts them into the badges', () => {
    const rows = [{ status: 'CONFIRMED', st: 'KL' }, { status: 'DELIVERED', st: 'KL' }, { status: 'delivered', st: 'NORTHERN' }];
    expect(splitDeliveredForOpen(rows, false).skipped).toHaveLength(0);
    const { kept, skipped } = splitDeliveredForOpen(rows, true);
    expect(kept.map((r) => r.status)).toEqual(['CONFIRMED']);
    const counts: Record<string, number> = { ALL: 1, DELIVERED: 0 };
    const byRegion: Record<string, number> = { KL: 1 };
    addSkippedDelivered(skipped, (r) => [r.st], 'ALL', counts, byRegion);
    expect(counts).toEqual({ ALL: 3, DELIVERED: 2 });
    expect(byRegion).toEqual({ KL: 2, NORTHERN: 1 });
  });
});

describe('board date range (from / to / date)', () => {
  it('reads from / to, one day, or nothing', () => {
    expect(parseBoardDateRange({})).toBeNull();
    expect(parseBoardDateRange({ from: '2026-12-01', to: '2026-12-31' })).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(parseBoardDateRange({ date: '2026-12-12' })).toEqual({ from: '2026-12-12', to: '2026-12-12' });
    expect(parseBoardDateRange({ from: '2026-12-05' })).toEqual({ from: '2026-12-05', to: null });
  });

  it('refuses a bad date or a reversed range', () => {
    expect(parseBoardDateRange({ from: '12/01/2026' })).toBe('invalid');
    expect(parseBoardDateRange({ from: '2026-12-31', to: '2026-12-01' })).toBe('invalid');
  });

  it('keeps only rows whose delivery date is inside, ends included; an undated row is out', () => {
    const r = { from: '2026-12-01', to: '2026-12-31' };
    expect(['2026-11-30', '2026-12-01', '2026-12-15T10:00:00Z', '2026-12-31', '2027-01-01', null].map((d) => inBoardDateRange(d, r))).toEqual([false, true, true, true, false, false]);
    expect(inBoardDateRange(null, null)).toBe(true);
  });
});
