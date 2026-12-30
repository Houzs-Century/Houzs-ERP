/* A phone reports the position of a trip only for the trip's own crew. An office user who opened the driver page
 * used to be taken for the driver of the first running trip, and their own position was saved as the driver's. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import type { SupabaseClient, User } from '@supabase/supabase-js';

import { fakeSb } from '../lib/fake-postgrest';
import type { Env, Variables } from '../env';

vi.mock('../middleware/auth', async (original) => ({
  ...(await original<object>()),
  supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}));

const { trips } = await import('./trips');

const OFFICE = { id: 1, name: 'Office', position_name: 'Logistics Executive', permissions: ['scm.access'] };
const OWNER = { id: 2, name: 'Owner', position_name: 'Director', permissions: ['*'] };
const DRIVER = { id: 3, name: 'Ali', position_name: 'Driver', permissions: ['scm.access'] };
const OTHER_DRIVER = { id: 4, name: 'Bala', position_name: 'Driver', permissions: ['scm.access'] };
const OFFICE_WHO_DRIVES = { id: 5, name: 'Chong', position_name: 'Logistics Executive', permissions: ['scm.access'] };

let tables: Record<string, Array<Record<string, unknown>>>;

beforeEach(() => {
  const trip = (id: string, driver_id: string, status = 'IN_PROGRESS') => ({
    id, trip_no: id, status, company_id: 1, driver_id, helper_1_id: null, helper_2_id: null, lorry_id: null, trip_date: '2026-12-30',
  });
  tables = {
    trips: [trip('t-ali', 'd-ali'), trip('t-bala', 'd-bala'), trip('t-chong', 'd-chong')],
    drivers: [
      { id: 'd-ali', user_id: 3, name: 'Ali', vehicle: null, full_name: null },
      { id: 'd-bala', user_id: 4, name: 'Bala', vehicle: null, full_name: null },
      { id: 'd-chong', user_id: 5, name: 'Chong', vehicle: null, full_name: null },
    ],
    helpers: [],
    lorries: [],
    trip_locations: [],
  };
});

function app(user: object) {
  const a = new Hono<{ Bindings: Env; Variables: Variables }>();
  a.use('*', async (c, next) => {
    c.set('user', { id: 'u' } as unknown as User);
    c.set('companyId', 1 as Variables['companyId']);
    c.set('allowedCompanyIds', [1] as Variables['allowedCompanyIds']);
    c.set('supabase', fakeSb(tables) as unknown as SupabaseClient);
    c.set('houzsUser', user as Variables['houzsUser']);
    await next();
  });
  a.route('/trips', trips);
  return a;
}

const ping = (user: object, trip: string) => app(user).request(`/trips/${trip}/location`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lat: 3.1, lng: 101.6, accuracy: 10 }),
});
const listed = async (user: object, query: string) => {
  const res = await app(user).request(`/trips?status=IN_PROGRESS${query}`);
  return ((await res.json()) as { trips: Array<{ id: string }> }).trips.map((t) => t.id).sort();
};

describe('a trip position comes from its own crew only', () => {
  it.each([['office', OFFICE], ['owner', OWNER], ['another driver', OTHER_DRIVER]])('%s is refused and nothing is saved', async (_n, user) => {
    expect((await ping(user, 't-ali')).status).toBe(403);
    expect(tables.trip_locations).toHaveLength(0);
  });

  it.each([['the driver', DRIVER, 't-ali'], ['an office person driving that trip', OFFICE_WHO_DRIVES, 't-chong']])('%s is saved', async (_n, user, trip) => {
    const res = await ping(user, trip);
    expect(await res.json()).toMatchObject({ ok: true, accepted: true });
    expect(tables.trip_locations).toHaveLength(1);
  });
});

describe('GET /trips?mine=1', () => {
  it('gives an office user none, and their board still has every trip', async () => {
    expect(await listed(OFFICE, '&mine=1')).toEqual([]);
    expect(await listed(OWNER, '&mine=1')).toEqual([]);
    expect(await listed(OFFICE, '')).toEqual(['t-ali', 't-bala', 't-chong']);
  });

  it('gives a driver their own trip', async () => {
    expect(await listed(DRIVER, '&mine=1')).toEqual(['t-ali']);
    expect(await listed(OFFICE_WHO_DRIVES, '&mine=1')).toEqual(['t-chong']);
  });
});
