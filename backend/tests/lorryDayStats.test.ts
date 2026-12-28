// Google against what really happened, per lorry-day (owner 2026-11-08).
import { describe, expect, it } from 'vitest';
import { dayStat, loadDayStats, loadDayStops, onSiteByBuilding, stopStats, type Stamps } from '../src/scm/lib/lorry-day-stats';

const legs = [
  { ref: 'SO-1', distanceM: 12000, durationS: 1200 },
  { ref: 'SO-2', distanceM: 8000, durationS: 900 },
  { ref: 'SO-3', distanceM: 5000, durationS: 600 },
  { ref: null, distanceM: 15000, durationS: 1500 },
];
const stamps: Record<string, Stamps> = {
  // set off 09:00, arrived 09:25, done 09:45
  'SO-1': { departedAt: '2026-11-07T01:00:00Z', arrivedAt: '2026-11-07T01:25:00Z', deliveredAt: '2026-11-07T01:45:00Z' },
  // no "on the way" tap: driven from the stop before's completion, 09:45 -> 10:05
  'SO-2': { departedAt: null, arrivedAt: '2026-11-07T02:05:00Z', deliveredAt: '2026-11-07T03:05:00Z' },
  // not finished: no figures
  'SO-3': { departedAt: '2026-11-07T03:10:00Z', arrivedAt: null, deliveredAt: null },
};

describe('each finished stop', () => {
  const stats = stopStats(legs, (r) => stamps[r] ?? null);
  it('drive time from setting off, or from the stop before when that came later; on-site from arrived to done', () => {
    expect(stats).toEqual([
      { ref: 'SO-1', driveS: 1500, onSiteS: 1200, googleS: 1200 },
      { ref: 'SO-2', driveS: 1200, onSiteS: 3600, googleS: 900 },
    ]);
  });
  it('the day compares like for like: only timed stops, never the drive home', () => {
    const d = dayStat({ date: '2026-11-07', lorryId: 'L', distanceM: 40000, durationS: 4200, legs }, stats, null);
    expect(d).toMatchObject({ googleM: 40000, googleS: 4200, gpsKm: null, stops: 3, timedStops: 2, driveS: 2700, googleTimedS: 2100, onSiteS: 4800, onSiteStops: 2 });
  });
});

describe('on-site time per building type', () => {
  it('adds per type and lorry, and an order with no type shows as Not set', () => {
    expect(onSiteByBuilding([
      { lorryId: 'L', buildingType: 'Condo', onSiteS: 3600 },
      { lorryId: 'L', buildingType: 'Condo', onSiteS: 1800 },
      { lorryId: 'L', buildingType: null, onSiteS: 600 },
      { lorryId: 'L', buildingType: 'Landed', onSiteS: null },
    ])).toEqual([
      { buildingType: 'Condo', lorryId: 'L', stops: 2, onSiteS: 5400 },
      { buildingType: 'Not set', lorryId: 'L', stops: 1, onSiteS: 600 },
    ]);
  });
});

describe('one lorry-day for the Plan vs actual card', () => {
  /** Answers each table with fixed rows and records the columns asked for. */
  function fake(tables: Record<string, unknown[]>) {
    const asked: Record<string, string> = {};
    const sb = {
      from(t: string) {
        const q = {
          select(cols: string) { asked[t] = cols; return q; },
          eq: () => q, in: () => q, or: () => q, order: () => q, limit: () => q, range: () => q, gte: () => q, lte: () => q, lt: () => q,
          maybeSingle: () => Promise.resolve({ data: tables[t]?.[0] ?? null, error: null }),
          then(ok: (v: { data: unknown[]; error: null }) => unknown) { return Promise.resolve({ data: tables[t] ?? [], error: null }).then(ok); },
        };
        return q;
      },
    };
    return { sb: sb as unknown as Parameters<typeof loadDayStops>[0], asked };
  }

  it('stops in run order with their window and taps; a stop with only a Draft DO has none; the drive home is not a stop', async () => {
    const { sb } = fake({
      lorry_day_routes: [{ legs }],
      delivery_orders: [
        { id: 'd1', so_doc_no: 'SO-1', status: 'DELIVERED', time_range: '9am-11am', departure_at: 'a', arrival_at: 'b', delivered_at: 'c' },
        { id: 'd2', so_doc_no: 'SO-2', status: 'DRAFT', time_range: '2pm-5pm', departure_at: null, arrival_at: 'x', delivered_at: null },
      ],
    });
    expect(await loadDayStops(sb, 'L', '2026-11-07')).toEqual([
      { ref: 'SO-1', googleS: 1200, timeRange: '9am-11am', departedAt: 'a', arrivedAt: 'b', deliveredAt: 'c' },
      { ref: 'SO-2', googleS: 900, timeRange: null, departedAt: null, arrivedAt: null, deliveredAt: null },
      { ref: 'SO-3', googleS: 600, timeRange: null, departedAt: null, arrivedAt: null, deliveredAt: null },
    ]);
  });

  it('the period read asks for the DOs but not their window, so its egress stays as it was', async () => {
    const { sb, asked } = fake({ lorry_day_routes: [{ lorry_id: 'L', route_date: '2026-11-07', distance_m: 1, duration_s: 1, legs }], delivery_orders: [] });
    await loadDayStats(sb, '2026-11-07', '2026-11-07');
    expect(asked.delivery_orders).toContain('arrival_at');
    expect(asked.delivery_orders).not.toContain('time_range');
  });
});
