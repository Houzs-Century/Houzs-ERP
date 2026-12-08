import { describe, expect, test } from 'vitest';
import { suggestionsByPlate } from './RouteSuggest';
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
