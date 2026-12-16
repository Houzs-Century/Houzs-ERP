import { describe, expect, test } from 'vitest';
import { attentionRowsOf, availabilityOf, fleetSplitOf, gpsLeftAt, departLineOf, progressRowsOf, boardMapHeight } from './control-room';
import type { FleetDocRow, LorryRun } from './board-data';

const rollup = (drops: number) => ({ drops, delivered: 0, onTheWay: 0, late: 0, totalSen: 0, withPod: 0 });
const doc = (soDocNo: string, over: Partial<FleetDocRow> = {}) => ({ key: soDocNo, soDocNo, late: false, lateReason: null, ...over }) as FleetDocRow;

describe('Last Mile control room model', () => {
  test('fleet split counts a lorry with no drops apart from the ones on a run', () => {
    const runs = [
      { status: 'ON_THE_WAY', rollup: rollup(4) },
      { status: 'COMPLETED', rollup: rollup(2) },
      { status: 'NOT_DEPARTED', rollup: rollup(3) },
      { status: 'NOT_DEPARTED', rollup: rollup(0) },
    ] as Pick<LorryRun, 'status' | 'rollup'>[];
    expect(fleetSplitOf(runs)).toEqual({ onTheWay: 1, completed: 1, notDeparted: 1, noJobs: 1, total: 4 });
  });

  test('attention lists late drops first, then at-risk ones, and skips the rest', () => {
    const runs = [{
      plate: 'ABC 1',
      docs: [doc('SO-1'), doc('SO-2'), doc('SO-3', { late: true, lateReason: 'Slot ended 12:00 PM' })],
    }];
    const rows = attentionRowsOf(runs, new Map([['SO-2', 'eta' as const]]));
    expect(rows.map((r) => [r.doc.soDocNo, r.kind, r.plate])).toEqual([['SO-3', 'late', 'ABC 1'], ['SO-2', 'at-risk', 'ABC 1']]);
    expect(rows[0].why).toBe('Slot ended 12:00 PM');
    expect(rows[1].why).toBe('Live ETA is after its slot');
  });

  test('a late drop is not listed twice when it is also flagged at risk', () => {
    const runs = [{ plate: 'ABC 1', docs: [doc('SO-3', { late: true })] }];
    expect(attentionRowsOf(runs, new Map([['SO-3', 'next-slot' as const]]))).toHaveLength(1);
  });

  test('availability: idle own lorries, drivers on no trip, and who is on leave that day', () => {
    const a = availabilityOf({
      runs: [
        { plate: 'OWN 1', isInternal: true, rollup: rollup(0) },
        { plate: 'OWN 2', isInternal: true, rollup: rollup(5) },
        { plate: 'OUT 9', isInternal: false, rollup: rollup(0) },
      ],
      trips: [{ driver: { id: 'd1' } }, { driver: null }],
      drivers: [
        { id: 'd1', name: 'Driver One', active: true },
        { id: 'd2', name: 'Driver Two', active: true },
        { id: 'd3', name: 'Driver Three', active: true },
        { id: 'd4', name: 'Driver Gone', active: false },
      ],
      helpers: [{ id: 'h1', name: 'Helper One' }],
      leave: [
        { driverId: 'd3', helperId: null, startDate: '2026-12-01', endDate: '2026-12-20', reason: 'MC' },
        { driverId: null, helperId: 'h1', startDate: '2026-12-16', endDate: '2026-12-16', reason: null },
      ],
      date: '2026-12-15',
    });
    expect(a.idlePlates).toEqual(['OWN 1']);
    expect(a.freeDrivers).toEqual(['Driver Two']);
    expect(a.onLeave).toEqual([{ key: 'd:d3', name: 'Driver Three', role: 'Driver', note: 'on leave — MC' }]);
  });
});

describe('gpsLeftAt', () => {
  const fix = (lat: number, at: string) => ({ lat, lng: 101.5, recorded_at: at });

  test('is the first fix more than 500 m from where the day began', () => {
    expect(gpsLeftAt([fix(3, '08:00'), fix(3.002, '08:05'), fix(3.01, '08:10'), fix(3.05, '08:20')])).toBe('08:10');
  });

  test('is null for a lorry that stayed put or has no fixes', () => {
    expect(gpsLeftAt([fix(3, '08:00'), fix(3.001, '09:00'), fix(3, '10:00')])).toBeNull();
    expect(gpsLeftAt([])).toBeNull();
  });
});

test('departLineOf prefers the Depart tap, then the GPS time flagged as no tap, then the plan', () => {
  const at = '2026-12-15T00:35:00Z';
  expect(departLineOf({ actualAt: at, gpsLeftAt: at, plannedAt: at })).toEqual({ text: 'Left 8:35 AM', noTap: false });
  expect(departLineOf({ actualAt: null, gpsLeftAt: at, plannedAt: at })).toEqual({ text: 'GPS left 8:35 AM · no Depart tap', noTap: true });
  expect(departLineOf({ actualAt: null, gpsLeftAt: null, plannedAt: at })).toEqual({ text: 'Plan 8:35 AM', noTap: false });
  expect(departLineOf({ actualAt: null, gpsLeftAt: null, plannedAt: null })).toBeNull();
});

test('progressRowsOf lists only lorries with drops, late ones first and then the least finished', () => {
  const run = (plate: string, delivered: number, drops: number, late: number) => ({
    plate, status: 'ON_THE_WAY' as const, rollup: { drops, delivered, onTheWay: 0, late, totalSen: 0, withPod: 0 },
  });
  const rows = progressRowsOf([run('AAA 1', 4, 4, 0), run('BBB 2', 1, 4, 0), run('CCC 3', 3, 4, 1), run('DDD 4', 0, 0, 0)], (p) => p.replace(' ', ''), (k) => `#${k}`);
  expect(rows.map((r) => [r.plateKey, r.pct, r.late, r.color])).toEqual([['CCC3', 75, 1, '#CCC3'], ['BBB2', 25, 0, '#BBB2'], ['AAA1', 100, 0, '#AAA1']]);
});

test('boardMapHeight follows the column beside the map, within its limits', () => {
  expect(boardMapHeight(null)).toBe(520);
  expect(boardMapHeight(400)).toBe(520);
  expect(boardMapHeight(900)).toBe(864);
  expect(boardMapHeight(2000)).toBe(960);
});
