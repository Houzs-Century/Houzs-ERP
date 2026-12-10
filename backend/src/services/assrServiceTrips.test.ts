import { describe, expect, test, vi } from 'vitest';
import type { Env } from '../types';

type Row = Record<string, unknown>;

const tables: Record<string, Row[]> = {
  trip_stops: [
    { assr_case_id: 7, stop_type: 'PICKUP', trip_id: 't1', assr_leg_id: null },
    { assr_case_id: 7, stop_type: 'PICKUP', trip_id: 't2', assr_leg_id: 31 },
    { assr_case_id: 7, stop_type: 'DELIVERY', trip_id: 't3', assr_leg_id: null },
    { assr_case_id: 99, stop_type: 'INSPECTION', trip_id: 't2', assr_leg_id: null },
  ],
  trips: [
    { id: 't1', trip_no: 'TRP-1', trip_date: '2026-12-01', status: 'COMPLETED', driver_id: 'd1', helper_1_id: 'h1', helper_2_id: null, lorry_id: 'l1' },
    { id: 't2', trip_no: 'TRP-2', trip_date: '2026-12-10', status: 'PLANNED', driver_id: 'd2', helper_1_id: null, helper_2_id: null, lorry_id: 'l2' },
    { id: 't3', trip_no: 'TRP-3', trip_date: '2026-12-15', status: 'CANCELLED', driver_id: 'd1', helper_1_id: null, helper_2_id: null, lorry_id: 'l1' },
  ],
  drivers: [{ id: 'd1', name: 'Driver A', ic_number: 'IC-A', phone: '000' }, { id: 'd2', name: 'Driver C', ic_number: 'IC-C', phone: '111' }],
  helpers: [{ id: 'h1', name: 'Helper B' }],
  lorries: [{ id: 'l1', plate: 'ABC 1234' }, { id: 'l2', plate: 'XYZ 9' }],
};

vi.mock('../db/supabase', () => ({
  isSupabaseConfigured: () => true,
  getSupabaseService: () => ({
    from: (table: string) => {
      let rows = [...(tables[table] ?? [])];
      const q = {
        select: () => q,
        order: () => q,
        range: () => q,
        in: (col: string, vs: unknown[]) => { rows = rows.filter((r) => vs.includes(r[col])); return q; },
        then: <T,>(f: (v: { data: Row[]; error: null }) => T) => Promise.resolve({ data: rows, error: null }).then(f),
      };
      return q;
    },
  }),
}));

const { attachServiceTrips, serviceTripStatus } = await import('./assrServiceTrips');

function env(legs: Row[] | Error): Env {
  return {
    DB: {
      prepare: () => ({
        bind: () => ({
          all: async () => { if (legs instanceof Error) throw legs; return { results: legs }; },
        }),
      }),
    },
  } as unknown as Env;
}

describe('attachServiceTrips', () => {
  test('each arranged trip carries its own crew; a repeat pickup never shows the first pickup driver', async () => {
    const c: Row = {
      id: 7,
      customer_pickup_at: '2026-11-30', sched_pickup_date: '2026-12-01', actual_pickup_at: '2026-12-01',
      do_date: '2026-12-15',
    };
    await attachServiceTrips(env([
      { id: 31, leg_type: 'customer_pickup', seq: 2, requested_date: '2026-12-09', sched_date: '2026-12-10', actual_date: null, cancelled_at: null, time_range: '2pm-4pm' },
    ]), c);
    const trips = c.service_trips as Array<Record<string, unknown>>;
    expect(trips.map((t) => [t.leg_type, t.seq, t.status, t.trip_no, t.driver, t.lorry, t.helpers])).toEqual([
      ['customer_pickup', 1, 'completed', 'TRP-1', 'Driver A', 'ABC 1234', ['Helper B']],
      ['customer_pickup', 2, 'scheduled', 'TRP-2', 'Driver C', 'XYZ 9', []],
      ['delivery', 1, 'pending', null, null, null, []],
    ]);
    expect(trips[1].time_range).toBe('2pm-4pm');
    expect(JSON.stringify(trips)).not.toContain('IC-');
  });

  test('a leg nobody arranged is left out; a case with nothing has no trips', async () => {
    const c: Row = { id: 500 };
    await attachServiceTrips(env([]), c);
    expect(c.service_trips).toEqual([]);
  });

  test('a failed extra-leg read still returns the first trips', async () => {
    const c: Row = { id: 7, inspection_visit_at: '2026-12-02 10:00:00' };
    await attachServiceTrips(env(new Error('no such table: assr_case_legs')), c);
    const trips = c.service_trips as Array<Record<string, unknown>>;
    expect(trips.map((t) => [t.leg_type, t.requested_date])).toContainEqual(['inspection', '2026-12-02']);
  });
});

describe('serviceTripStatus', () => {
  test('done beats cancelled beats scheduled', () => {
    expect(serviceTripStatus({ actual_date: '2026-12-01', cancelled_at: '2026-11-30', sched_date: null, trip_no: null })).toBe('completed');
    expect(serviceTripStatus({ actual_date: null, cancelled_at: '2026-11-30', sched_date: '2026-11-29', trip_no: null })).toBe('cancelled');
    expect(serviceTripStatus({ actual_date: null, cancelled_at: null, sched_date: null, trip_no: 'TRP-9' })).toBe('scheduled');
    expect(serviceTripStatus({ actual_date: null, cancelled_at: null, sched_date: null, trip_no: null })).toBe('pending');
  });
});
