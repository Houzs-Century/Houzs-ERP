import { beforeEach, describe, expect, test, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { compareRows, customerDrafts, reorderableRuns, savingText, suggestionsByPlate, useRouteSuggestions } from './RouteSuggest';
import type { FleetDocRow, LorryRun } from './board-data';
import type { PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock('../../../vendor/scm/lib/authed-fetch', () => ({ authedFetch }));

const doc = (soDocNo: string, stopNo: number, over: Partial<FleetDocRow> = {}): FleetDocRow => ({
  soDocNo, stopNo, rowType: 'so', status: 'scheduled', customer: soDocNo, slotLabel: '9am-6pm',
  order: { trip_id: 't1', time_range: '9am-6pm' } as unknown as PlanningOrder,
  ...over,
} as FleetDocRow);

const run = (docs: FleetDocRow[]): LorryRun => ({
  trip: { id: 't1', planned_depart_at: '2026-12-08T00:30:00Z' }, plate: 'VQE 9058', docs,
} as unknown as LorryRun);

const points = new Map([['FAR', { lat: 3, lng: 101.8 }], ['NEAR', { lat: 3, lng: 101.6 }], ['MID', { lat: 3, lng: 101.7 }]]);
const home = () => ({ lat: 3, lng: 101.5 });
const estimated = (runs: LorryRun[], pts: typeof points) => {
  const list = reorderableRuns(runs, pts, home);
  return suggestionsByPlate(list, new Map(list.map((r) => [r.plateKey, 'no road data'])));
};
const zigzag = () => [run([doc('FAR', 1), doc('NEAR', 2), doc('MID', 3)])];

describe('suggestionsByPlate', () => {
  test('a zig-zag run on a trip gets a shorter order, keyed by plate', () => {
    const s = estimated([run([doc('FAR', 1), doc('NEAR', 2), doc('MID', 3)])], points);
    expect(s.get('VQE9058')!.suggested.order[0]).toBe('NEAR');
  });

  test('a delivered stop, a stop on another trip and a run with no trip are never moved', () => {
    const fixed = [doc('FAR', 1, { status: 'done' }), doc('NEAR', 2, { order: { trip_id: 't2', time_range: '9am-6pm' } as unknown as PlanningOrder }), doc('MID', 3)];
    expect(estimated([run(fixed)], points).size).toBe(0);
    const noTrip = { ...run([doc('FAR', 1), doc('NEAR', 2), doc('MID', 3)]), trip: null };
    expect(estimated([noTrip], points).size).toBe(0);
  });
});

describe('compareRows', () => {
  test('distance, driving, back time, late stops and fuel, suggested marked better or worse', () => {
    const plan = (km: number, late: number) => ({ order: [], km, driveMin: Math.round((km / 35) * 60), late, etaMin: new Map(), backMin: 17 * 60 + km, lateRefs: new Set<string>() });
    const rows = compareRows(plan(100, 1), plan(80, 1), null);
    expect(rows.map((r) => [r.label, r.now, r.next, r.better])).toEqual([
      ['Distance', '100 km', '80.0 km', true],
      ['Driving', '2 h 51 min', '2 h 17 min', true],
      ['Back at warehouse', '6:40 PM', '6:20 PM', true],
      ['Stops after their slot', '1', '1', null],
      ['Fuel', '15.0 L · RM 50.25', '12.0 L · RM 40.20', true],
    ]);
    expect(rows.every((r) => r.driven === '–')).toBe(true);
  });

  test('driven so far: km, late stops and fuel from the real order; no driving time or trip home yet', () => {
    const plan = (km: number) => ({ order: [], km, driveMin: 60, late: 0, etaMin: new Map(), backMin: 1000, lateRefs: new Set<string>() });
    const driven = { order: ['B', 'A'], km: 40, atMin: new Map([['B', 615], ['A', 690]]), lateRefs: new Set(['B']) };
    expect(compareRows(plan(100), plan(80), driven).map((r) => [r.label, r.driven])).toEqual([
      ['Distance', '40.0 km'], ['Driving', '–'], ['Back at warehouse', '–'], ['Stops after their slot', '1'], ['Fuel', '6.0 L · RM 20.10'],
    ]);
  });
});

describe('driven column from the board', () => {
  test('a stop the crew already reached shows in the driven run; one not reached does not', () => {
    const pts = new Map([...points, ['X', { lat: 3, lng: 101.52 }]]);
    const r = run([doc('X', 1, { status: 'done', arrivedAt: '2026-12-09T02:10:00Z' }), doc('FAR', 2), doc('NEAR', 3), doc('MID', 4)]);
    const s = estimated([r], pts).get('VQE9058')!;
    expect(s.driven?.order).toEqual(['X']);
    expect(s.driven?.atMin.get('X')).toBe(10 * 60 + 10);
    const none = estimated([run([doc('FAR', 1), doc('NEAR', 2), doc('MID', 3)])], points).get('VQE9058')!;
    expect(none.driven).toBeNull();
  });
});

describe('customerDrafts', () => {
  test('one unsent message per moved stop, with its new time at the stop and slot', () => {
    const r = run([doc('FAR', 1, { phone: '012-1' }), doc('NEAR', 2, { phone: null }), doc('MID', 3)]);
    const s = estimated([r], points).get('VQE9058')!;
    const drafts = customerDrafts(r, s, '2026-12-08');
    expect(drafts.map((d) => d.ref).sort()).toEqual(s.changes.map((c) => c.ref).sort());
    const near = drafts.find((d) => d.ref === 'NEAR')!;
    expect(near.phone).toBeNull();
    expect(near.text).toMatch(/^Hi NEAR, this is Houzs delivery\. Your order NEAR on 2026-12-08 is now planned for about 9:00 AM \(your slot 9am-6pm\)\./);
  });
});

describe('useRouteSuggestions', () => {
  beforeEach(() => { authedFetch.mockReset(); });
  const render = (runs: LorryRun[], pts = points) => {
    const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    return renderHook((p: { runs: LorryRun[] }) => useRouteSuggestions(p.runs, pts, home), { wrapper, initialProps: { runs } });
  };
  const sent = () => authedFetch.mock.calls.map(([, init]) => (JSON.parse(init.body) as { points: Array<{ lat: number; lng: number }> }).points);
  const road = (ps: Array<{ lng: number }>) => ({ metres: ps.map((a) => ps.map((b) => Math.abs(a.lng - b.lng) * 200_000)) });

  test('shows road km once the road distances arrive, and nothing before that', async () => {
    authedFetch.mockImplementation(async (_url: string, init: { body: string }) => road(JSON.parse(init.body).points));
    const { result } = render(zigzag());
    expect(result.current.size).toBe(0);
    await waitFor(() => expect(result.current.size).toBe(1));
    const s = result.current.get('VQE9058')!;
    expect(s.byRoad).toBe(true);
    expect(s.current.km).toBeCloseTo(160, 5);
    expect(s.suggested.km).toBeCloseTo(120, 5);
  });

  test('the free limit reached: the straight-line figure, marked as an estimate', async () => {
    authedFetch.mockResolvedValue({ metres: null, reason: 'road data paused: free Google limit reached' });
    const { result } = render(zigzag());
    await waitFor(() => expect(result.current.size).toBe(1));
    const s = result.current.get('VQE9058')!;
    expect([s.byRoad, s.current.km]).toEqual([false, estimated(zigzag(), points).get('VQE9058')!.current.km]);
    expect(savingText({ km: 4.24, byRoad: false })).toBe('4.2 km less (estimate)');
  });

  test('an estimate carries why there is no road figure, and road km carries none', async () => {
    authedFetch.mockResolvedValue({ metres: null, reason: 'road data paused: free Google limit reached' });
    const capped = render(zigzag());
    await waitFor(() => expect(capped.result.current.get('VQE9058')?.estimateWhy).toBe('road data paused: free Google limit reached'));
    authedFetch.mockImplementation(async (_url: string, init: { body: string }) => road(JSON.parse(init.body).points));
    const byRoad = render(zigzag());
    await waitFor(() => expect(byRoad.result.current.size).toBe(1));
    expect(byRoad.result.current.get('VQE9058')!.estimateWhy).toBeNull();
  });

  test('a failed request falls back to the estimate', async () => {
    authedFetch.mockRejectedValue(new Error('500'));
    const { result } = render(zigzag());
    await waitFor(() => expect(result.current.get('VQE9058')?.byRoad).toBe(false));
    expect(result.current.get('VQE9058')!.estimateWhy).toBe('the road distance could not be read');
  });

  test('a run that cannot change is never asked about, and a new stop order is not asked again', async () => {
    authedFetch.mockImplementation(async (_url: string, init: { body: string }) => road(JSON.parse(init.body).points));
    const { result, rerender } = render(zigzag());
    await waitFor(() => expect(result.current.size).toBe(1));
    rerender({ runs: [run([doc('NEAR', 1), doc('FAR', 2), doc('MID', 3)])] });
    rerender({ runs: [run([doc('FAR', 1), doc('NEAR', 2, { status: 'done' })])] });
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toHaveLength(4);
  });

  test('more than 10 places: the estimate, with no request', async () => {
    const many = Array.from({ length: 10 }, (_, i) => [`S${i}`, { lat: 3, lng: 101.6 + ((i * 7) % 10) / 20 }] as const);
    const { result } = render([run(many.map(([ref], i) => doc(ref, i + 1)))], new Map(many));
    await waitFor(() => expect(result.current.get('VQE9058')?.byRoad).toBe(false));
    expect(result.current.get('VQE9058')!.estimateWhy).toBe('more than 10 places on this run');
    expect(authedFetch).not.toHaveBeenCalled();
  });
});

describe('a day already gone', () => {
  test('spends no road lookup and shows the estimate', async () => {
    authedFetch.mockReset();
    const gone = run([doc('FAR', 1), doc('NEAR', 2), doc('MID', 3)]);
    gone.trip = { ...gone.trip!, trip_date: '2020-01-01' };
    const runs = [gone];
    const client = new QueryClient();
    const { result } = renderHook(() => useRouteSuggestions(runs, points, home), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });
    await waitFor(() => expect(result.current.get('VQE9058')!.byRoad).toBe(false));
    expect(result.current.get('VQE9058')!.estimateWhy).toBe('this day has passed');
    expect(authedFetch).not.toHaveBeenCalled();
  });
});
