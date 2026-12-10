import { describe, expect, test } from 'vitest';
import type { PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';
import type { PlanStop } from '../../../vendor/scm/lib/route-suggest';
import { atRiskDocs, bestInsertion, moveOptions, serverPosition, sourceRecord } from './replan';
import type { DocRowVM, LorryRunVM } from './vm';

const home = { lat: 3.0, lng: 101.5 };
const stop = (ref: string, lng: number, timeRange = '9am-6pm'): PlanStop => ({ ref, lat: 3.0, lng, timeRange, stopNo: null, movable: true });

const doc = (soDocNo: string, over: Partial<DocRowVM> = {}): DocRowVM => ({
  key: `so:${soDocNo}`, order: { row_type: 'so', time_range: '9am-6pm' } as unknown as PlanningOrder,
  rowType: 'so', soDocNo, customer: soDocNo, amountSen: 500_000, stopNo: 1, status: 'scheduled', latestLiveDoId: `do-${soDocNo}`,
  ...over,
} as DocRowVM);
const run = (id: string, plate: string, docs: DocRowVM[], over: Partial<LorryRunVM> = {}): LorryRunVM => ({
  trip: { id, status: 'PLANNED', planned_depart_at: null, stops: docs.map((d) => ({ stop_no: d.stopNo })) } as unknown as LorryRunVM['trip'],
  lorryId: `l-${id}`, isInternal: true, plate, docs, ...over,
} as LorryRunVM);

describe('bestInsertion', () => {
  test('puts the stop where the run passes it, not at the end', () => {
    const r = bestInsertion(home, home, [stop('A', 101.6), stop('C', 101.8)], stop('B', 101.7), 8 * 60);
    expect(r.index).toBe(1);
    expect(r.plan.order).toEqual(['A', 'B', 'C']);
  });
  test('the moved stop on time beats fewer km', () => {
    // B's slot closes 9:10; only going there first (from 8:00) makes it.
    const r = bestInsertion(home, home, [stop('A', 101.55)], stop('B', 101.7, '9am-9:10am'), 8 * 60);
    expect(r.plan.lateRefs.has('B')).toBe(false);
    expect(r.index).toBe(0);
  });
});

describe('serverPosition', () => {
  test('counts every stop of the trip below the stop it goes in front of; null = last', () => {
    expect(serverPosition([1, 2, 3, 4], 3)).toBe(3);
    expect(serverPosition([1, 2, 3, 4], null)).toBe(5);
  });
});

describe('moveOptions', () => {
  const pointByRef = new Map([['X', { lat: 3, lng: 101.7 }], ['A', { lat: 3, lng: 101.6 }], ['C', { lat: 3, lng: 101.8 }], ['F', { lat: 3, lng: 102.4 }]]);
  const ctx = (caps: Record<string, { max_revenue_sen: number; capacity_layer: string }> = {}) => ({
    pointByRef, homeOf: () => home, vehicles: [], now: new Date('2026-08-13T00:00:00Z'),
    capacityOf: (id: string | null) => (id ? caps[id] ?? null : null),
  });
  const source = run('t-src', 'SRC 1', [doc('X')]);
  const near = run('t-near', 'NEAR 1', [doc('A', { stopNo: 1 }), doc('C', { stopNo: 2 })]);
  const far = run('t-far', 'FAR 1', [doc('F', { stopNo: 1 })]);

  test('lists other open own runs, the one that adds least first, with the place the server takes', () => {
    const o = moveOptions(source, doc('X'), [source, far, near], ctx());
    expect(o.map((x) => x.run.plate)).toEqual(['NEAR 1', 'FAR 1']);
    expect(o[0]!.position).toBe(2);
    expect(o[0]!.revenueChecked).toBe(false);
  });

  test('leaves out the source run, 3PL runs, closed runs and runs with a stop the map cannot place', () => {
    const tpl = run('t-3pl', '3PL 1', [], { isInternal: false });
    const closed = run('t-done', 'DONE 1', [], { trip: { id: 't-done', status: 'COMPLETED', planned_depart_at: null, stops: [] } as unknown as LorryRunVM['trip'] });
    const lost = run('t-lost', 'LOST 1', [doc('NOWHERE')]);
    expect(moveOptions(source, doc('X'), [source, tpl, closed, lost], ctx())).toEqual([]);
  });

  test('a run over its order value limit (REVENUE layer) goes last', () => {
    const o = moveOptions(source, doc('X'), [near, far], ctx({ 'l-t-near': { max_revenue_sen: 1_000_000, capacity_layer: 'REVENUE' } }));
    expect(o.map((x) => x.run.plate)).toEqual(['FAR 1', 'NEAR 1']);
    expect(o[1]!.revenueSen).toBe(1_500_000);
  });
});

describe('atRiskDocs and sourceRecord', () => {
  test('only open SO stops with a live DO that the live ETA puts after the slot', () => {
    const r = run('t', 'P', [doc('A'), doc('B'), doc('C', { status: 'done' }), doc('D', { latestLiveDoId: null })]);
    const eta = new Map([['A', { at: new Date(), lateMin: 20 }], ['B', { at: new Date(), lateMin: 0 }], ['C', { at: new Date(), lateMin: 5 }], ['D', { at: new Date(), lateMin: 5 }]]);
    expect(atRiskDocs(r, eta).map((d) => d.soDocNo)).toEqual(['A']);
  });
  test('the record keeps the open order before and the same without the moved stop', () => {
    const r = run('t', 'P', [doc('A'), doc('X'), doc('C')]);
    const pts = new Map([['A', { lat: 3, lng: 101.6 }], ['X', { lat: 3, lng: 102.4 }], ['C', { lat: 3, lng: 101.8 }]]);
    const rec = sourceRecord(r, doc('X'), { pointByRef: pts, homeOf: () => home, vehicles: [], now: new Date('2026-08-13T00:00:00Z') });
    expect(rec.beforeOrder).toEqual(['A', 'X', 'C']);
    expect(rec.afterOrder).toEqual(['A', 'C']);
    expect(rec.kmAfter).toBeLessThan(rec.kmBefore);
  });
});
