import { describe, expect, test } from 'vitest';
import { compareRows, customerDrafts, suggestionsByPlate } from './RouteSuggest';
import type { DocRowVM, LorryRunVM } from './vm';
import type { PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';

const doc = (soDocNo: string, stopNo: number, over: Partial<DocRowVM> = {}): DocRowVM => ({
  soDocNo, stopNo, rowType: 'so', status: 'scheduled', customer: soDocNo, slotLabel: '9am-6pm',
  order: { trip_id: 't1', time_range: '9am-6pm' } as unknown as PlanningOrder,
  ...over,
} as DocRowVM);

const run = (docs: DocRowVM[]): LorryRunVM => ({
  trip: { id: 't1', planned_depart_at: '2026-12-08T00:30:00Z' }, plate: 'VQE 9058', docs,
} as unknown as LorryRunVM);

const points = new Map([['FAR', { lat: 3, lng: 101.8 }], ['NEAR', { lat: 3, lng: 101.6 }], ['MID', { lat: 3, lng: 101.7 }]]);
const home = () => ({ lat: 3, lng: 101.5 });

describe('suggestionsByPlate', () => {
  test('a zig-zag run on a trip gets a shorter order, keyed by plate', () => {
    const s = suggestionsByPlate([run([doc('FAR', 1), doc('NEAR', 2), doc('MID', 3)])], points, home);
    expect(s.get('VQE9058')!.suggested.order[0]).toBe('NEAR');
  });

  test('a delivered stop, a stop on another trip and a run with no trip are never moved', () => {
    const fixed = [doc('FAR', 1, { status: 'done' }), doc('NEAR', 2, { order: { trip_id: 't2', time_range: '9am-6pm' } as unknown as PlanningOrder }), doc('MID', 3)];
    expect(suggestionsByPlate([run(fixed)], points, home).size).toBe(0);
    const noTrip = { ...run([doc('FAR', 1), doc('NEAR', 2), doc('MID', 3)]), trip: null };
    expect(suggestionsByPlate([noTrip], points, home).size).toBe(0);
  });
});

describe('compareRows', () => {
  test('distance, driving, back time, late stops and fuel, suggested marked better or worse', () => {
    const plan = (km: number, late: number) => ({ order: [], km, driveMin: Math.round((km / 35) * 60), late, etaMin: new Map(), backMin: 17 * 60 + km, lateRefs: new Set<string>() });
    const rows = compareRows(plan(100, 1), plan(80, 1));
    expect(rows.map((r) => [r.label, r.now, r.next, r.better])).toEqual([
      ['Distance', '100 km', '80.0 km', true],
      ['Driving', '2 h 51 min', '2 h 17 min', true],
      ['Back at warehouse', '6:40 PM', '6:20 PM', true],
      ['Stops after their slot', '1', '1', null],
      ['Fuel', '15.0 L · RM 50.25', '12.0 L · RM 40.20', true],
    ]);
  });
});

describe('customerDrafts', () => {
  test('one unsent message per moved stop, with its new time at the stop and slot', () => {
    const r = run([doc('FAR', 1, { phone: '012-1' }), doc('NEAR', 2, { phone: null }), doc('MID', 3)]);
    const s = suggestionsByPlate([r], points, home).get('VQE9058')!;
    const drafts = customerDrafts(r, s, '2026-12-08');
    expect(drafts.map((d) => d.ref).sort()).toEqual(s.changes.map((c) => c.ref).sort());
    const near = drafts.find((d) => d.ref === 'NEAR')!;
    expect(near.phone).toBeNull();
    expect(near.text).toMatch(/^Hi NEAR, this is Houzs delivery\. Your order NEAR on 2026-12-08 is now planned for about 9:00 AM \(your slot 9am-6pm\)\./);
  });
});
