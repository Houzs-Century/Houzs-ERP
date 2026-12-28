import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';

const execute = vi.fn();
vi.mock('../../db/client', () => ({ getDb: () => ({ execute }) }));

import type { Env, Variables } from '../env';
import { dayRoomHandler, lorryDaysOff, setsByDoc } from './delivery-day-room';

const BALAKONG = '11111111-1111-4111-8111-111111111111';
type Row = Record<string, unknown>;

function fakeDb(tables: Record<string, Row[]>, failing: string | null) {
  const eqs: Array<[string, string, unknown]> = [];
  const from = (table: string) => {
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'gte', 'lte', 'in', 'neq', 'order', 'or', 'is']) q[m] = () => q;
    q.eq = (col: string, v: unknown) => { eqs.push([table, col, v]); return q; };
    q.then = (ok: (r: unknown) => unknown) => Promise.resolve(
      table === failing ? { data: null, error: { message: `${table} is down` } } : { data: tables[table] ?? [], error: null },
    ).then(ok);
    return q;
  };
  return { sb: { from }, eqs };
}

function ask(body: unknown, tables: Record<string, Row[]>, opts: { allowed: number[]; failing: string | null }) {
  const db = fakeDb(tables, opts.failing);
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    const set = c.set as unknown as (k: string, v: unknown) => void;
    set.call(c, 'supabase', db.sb);
    set.call(c, 'companyId', 1);
    set.call(c, 'allowedCompanyIds', opts.allowed);
    await next();
  });
  app.post('/', (c) => dayRoomHandler(c));
  return { res: app.request('/', { method: 'POST', body: JSON.stringify(body) }), eqs: db.eqs };
}

const LORRY = { id: 'L1', plate: 'TST 1', warehouse_id: BALAKONG, warehouse_ids: [BALAKONG], active: true, is_internal: true, max_sets: 10, max_revenue_sen: null, capacity_layer: 'SETS' };
const ASK = { soDocNos: ['SO-A', 'SO-B'], from: '2026-12-29', to: '2027-01-10' };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-28T04:00:00Z')); execute.mockReset(); execute.mockResolvedValue([]); });
afterEach(() => { vi.useRealTimers(); });

describe('setsByDoc', () => {
  it('a bed with its mattress is one set, a sofa is another, and an order with no furniture is left out', () => {
    expect(setsByDoc([
      { doc_no: 'A', category: 'BEDFRAME', qty: '1' },
      { doc_no: 'A', category: 'MATTRESS', qty: '2' },
      { doc_no: 'A', category: 'SOFA', qty: '1' },
      { doc_no: 'B', category: 'ACCESSORIES', qty: '4' },
    ])).toEqual({ A: 3 });
  });
});

describe('lorryDaysOff', () => {
  const range = ['2026-12-29', '2027-01-10', '2026-12-28'] as const;
  it('a workshop booking takes only its own days', () => {
    const windows = [{ lorryId: 'L1', from: '2026-12-28', to: '2026-12-30' }, { lorryId: 'L2', from: '2026-12-29', to: '2026-12-29' }];
    expect(lorryDaysOff({ id: 'L1', dispatchable: false }, windows, ...range)).toEqual([{ from: '2026-12-28', to: '2026-12-30' }]);
  });
  it('a lorry grounded today with no end date is off for the whole range', () => {
    expect(lorryDaysOff({ id: 'L1', dispatchable: false }, [], ...range)).toEqual([{ from: '2026-12-29', to: '2027-01-10' }]);
    expect(lorryDaysOff({ id: 'L1', dispatchable: false }, [{ lorryId: 'L1', from: '2026-12-20', to: '2026-12-28' }], ...range)).toEqual([{ from: '2026-12-29', to: '2027-01-10' }]);
  });
  it('a lorry on the road with nothing booked has no day off', () => {
    expect(lorryDaysOff({ id: 'L1', dispatchable: true }, [], ...range)).toEqual([]);
  });
});

describe('POST /delivery-zones/day-room', () => {
  it('returns sets, lorries, leave of in-house drivers and locked days', async () => {
    execute.mockResolvedValue([{ doc_no: 'SO-A', category: 'MATTRESS', qty: '2' }]);
    const { res, eqs } = ask(ASK, {
      lorries: [LORRY],
      drivers: [{ id: 'D1', name: 'Driver One', vehicle: 'TST1' }],
      driver_leave: [{ driver_id: 'D1', helper_id: null, start_date: '2026-12-30', end_date: '2026-12-31', reason: null }, { driver_id: 'D9', helper_id: null, start_date: '2026-12-30', end_date: '2026-12-30', reason: null }],
      delivery_day_locks: [{ warehouse_id: null, delivery_date: '2027-01-01' }],
    }, { allowed: [1, 2], failing: null });
    const reply = await res;
    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual({
      from: ASK.from, to: ASK.to,
      sets: { 'SO-A': 2 },
      lorries: [{ plate: 'TST 1', warehouseIds: [BALAKONG], maxSets: 10, maxRevenueSen: null, layer: 'SETS', off: [] }],
      drivers: 1,
      leave: [{ driverId: 'D1', name: 'Driver One', from: '2026-12-30', to: '2026-12-31' }],
      locks: [{ warehouseId: null, date: '2027-01-01' }],
    });
    expect(eqs).toContainEqual(['delivery_day_locks', 'company_id', 1]);
  });

  it('a lorry linked to one company\'s record of a building serves the other company\'s record too', async () => {
    const twin = '22222222-2222-4222-8222-222222222222';
    const reply = await ask(ASK, {
      lorries: [LORRY],
      warehouses: [{ id: BALAKONG, name: 'BALAKONG WAREHOUSE' }, { id: twin, name: 'Balakong Warehouse ' }, { id: 'p', name: 'PENANG WAREHOUSE' }],
    }, { allowed: [1, 2], failing: null }).res;
    expect((await reply.json() as { lorries: Array<{ warehouseIds: string[] }> }).lorries[0]?.warehouseIds).toEqual([BALAKONG, twin]);
  });

  it('reads no order when the caller may see no company', async () => {
    const reply = await ask(ASK, { lorries: [LORRY] }, { allowed: [], failing: null }).res;
    expect((await reply.json() as { sets: unknown }).sets).toEqual({});
    expect(execute).not.toHaveBeenCalled();
  });

  it('a failed read is an error, never an empty answer', async () => {
    const reply = await ask(ASK, { lorries: [LORRY] }, { allowed: [1], failing: 'delivery_day_locks' }).res;
    expect(reply.status).toBe(500);
  });

  it('refuses a range that runs backwards or is too long', async () => {
    expect((await ask({ ...ASK, to: '2026-12-01' }, {}, { allowed: [1], failing: null }).res).status).toBe(400);
    expect((await ask({ ...ASK, to: '2028-12-01' }, {}, { allowed: [1], failing: null }).res).status).toBe(400);
  });
});
