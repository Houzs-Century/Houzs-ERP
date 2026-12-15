import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb } from '../lib/fake-postgrest';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../lib/my-time', async (real) => ({ ...(await real<object>()), todayMyt: () => '2026-12-16' }));
import { upgradePrices } from './upgrade-prices';

type Row = Record<string, unknown>;

const row = (id: string, kind: string, ref: string, starts_on: string, changes: Row, over: Row = {}): Row =>
  ({ id, company_id: 2, kind, ref, starts_on, changes, applied_at: '2026-12-16T00:00:00Z', ...over });

const rows = (): Row[] => [
  row('a0', 'amounts', '', '2000-01-01', { sofa_tier2_delta: 10, sofa_tier3_delta: 20, bedframe_tier2_delta: 0, bedframe_tier3_delta: 0 }),
  row('s0', 'series', 'EM', '2000-01-01', { sofa_tier: 'PRICE_2', bedframe_tier: null }),
  row('c0', 'compartment', 'CNR', '2000-01-01', { tier2_delta: 30, tier3_delta: 40 }),
  row('l0', 'special', 'Latex Seat', '2000-01-01', {
    selling_price_sen: 5000, option_groups: [], compartment_prices: [{ compartment: 'CNR', sellingPriceSen: 9000 }],
  }),
  row('a1', 'amounts', '', '2026-12-16', { sofa_tier2_delta: 15, sofa_tier3_delta: 20 }),
  row('c1', 'compartment', 'CNR', '2026-12-16', { tier2_delta: null, tier3_delta: null }),
  row('l1', 'special', 'Latex Seat', '2027-02-01', { selling_price_sen: 6000 }, { applied_at: null }),
  row('other', 'amounts', '', '2026-12-16', { sofa_tier2_delta: 99 }, { company_id: 1 }),
];

let tables: Record<string, Row[]>;
let rpc: ReturnType<typeof vi.fn>;
beforeEach(() => { tables = { upgrade_price_changes: rows() }; rpc = vi.fn(async () => ({ data: true, error: null })); });

const call = (method: string, path: string, body?: unknown, perms = ['scm.config.write']) => {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('supabase', { ...fakeSb(tables), rpc } as unknown as Variables['supabase']);
    c.set('companyId', 2 as Variables['companyId']);
    c.set('user', { id: 'u1' } as unknown as Variables['user']);
    c.set('houzsUser', { id: 9, name: 'Tester', permissions_set: new Set(perms) } as unknown as Variables['houzsUser']);
    await next();
  });
  app.route('/upgrade-prices', upgradePrices);
  return app.request(path, {
    method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
};

describe('GET /upgrade-prices', () => {
  it('gives every price of each stretch between two start dates, this company only', async () => {
    const { prices } = await (await call('GET', '/upgrade-prices')).json() as { prices: Array<Row & { from: string }> };
    expect(prices.map((p) => p.from)).toEqual(['2000-01-01', '2026-12-16', '2027-02-01']);
    expect(prices.map((p) => (p.addonConfig as Row).sofaTier2Delta)).toEqual([10, 15, 15]);
    expect(prices[0]).toMatchObject({
      fabrics: [{ id: 'EM', sofaTier: 'PRICE_2', bedframeTier: null }],
      compartmentOverrides: [{ compartmentId: 'CNR', tier2Delta: 30, tier3Delta: 40 }],
      specialAddons: [{ code: 'Latex Seat', sellingPriceSen: 5000, compartmentPrices: [{ compartment: 'CNR', sellingPriceSen: 9000 }] }],
    });
    expect(prices[1]!.compartmentOverrides).toEqual([]);
    expect(prices[2]!.specialAddons).toEqual([
      { code: 'Latex Seat', sellingPriceSen: 6000, optionGroups: [], compartmentPrices: [{ compartment: 'CNR', sellingPriceSen: 9000 }] },
    ]);
  });

  it('lists what changed when: the first prices and an untouched field are not changes', async () => {
    const { changes } = await (await call('GET', '/upgrade-prices')).json() as { changes: Row[] };
    expect(changes).toEqual([
      { id: 'a1', kind: 'amounts', ref: '', startsOn: '2026-12-16', waiting: false, was: { sofaTier2Delta: 10 }, now: { sofaTier2Delta: 15 } },
      {
        id: 'c1', kind: 'compartment', ref: 'CNR', startsOn: '2026-12-16', waiting: false,
        was: { tier2Delta: 30, tier3Delta: 40 }, now: { tier2Delta: null, tier3Delta: null },
      },
      { id: 'l1', kind: 'special', ref: 'Latex Seat', startsOn: '2027-02-01', waiting: true, was: { sellingPriceSen: 5000 }, now: { sellingPriceSen: 6000 } },
    ]);
  });
});

describe('POST /upgrade-prices', () => {
  const latex = { kind: 'special', ref: 'Latex Seat', startsOn: '2026-12-17', changes: { sellingPriceSen: 7000, compartmentPrices: [{ compartment: 'L-LHF', sellingPriceSen: 8000 }] } };

  it('puts a change on a later day, in the columns of the live table', async () => {
    expect((await call('POST', '/upgrade-prices', latex)).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('fn_schedule_upgrade_price', {
      p_company: 2, p_kind: 'special', p_ref: 'Latex Seat', p_day: '2026-12-17',
      p_changes: { selling_price_sen: 7000, compartment_prices: [{ compartment: 'L(LHF)', sellingPriceSen: 8000 }] },
    });
  });

  it('refuses today and any day before it, so an order already dated keeps its price', async () => {
    for (const startsOn of ['2026-12-16', '2026-11-01']) {
      const res = await call('POST', '/upgrade-prices', { ...latex, startsOn });
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ error: 'start_date_not_later' });
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it('refuses a cost, a price that is no price, a day that is no day, and a caller without the right', async () => {
    for (const body of [
      { ...latex, startsOn: '2027-02-31' },
      { kind: 'amounts', ref: '', startsOn: '2027-01-01', changes: { sofaTier2Delta: -1 } },
      { kind: 'series', ref: 'EM', startsOn: '2027-01-01', changes: { sofaTier: 'PRICE_9' } },
    ]) expect((await call('POST', '/upgrade-prices', body)).status).toBe(400);
    await call('POST', '/upgrade-prices', { ...latex, changes: { sellingPriceSen: 1, costPriceSen: 1 } });
    expect(rpc.mock.calls.at(-1)![1].p_changes).toEqual({ selling_price_sen: 1 });
    expect((await call('POST', '/upgrade-prices', latex, [])).status).toBe(403);
  });

  it('answers not found for an item the company does not have', async () => {
    rpc.mockResolvedValueOnce({ data: false, error: null });
    expect((await call('POST', '/upgrade-prices', latex)).status).toBe(404);
  });
});

describe('DELETE /upgrade-prices/:id', () => {
  it('cancels a change that is still waiting, and nothing else', async () => {
    expect((await call('DELETE', '/upgrade-prices/l1', undefined, [])).status).toBe(403);
    expect((await call('DELETE', '/upgrade-prices/l1')).status).toBe(200);
    expect(tables.upgrade_price_changes!.map((r) => r.id)).not.toContain('l1');
    for (const id of ['a1', 'a0', 'other', 'nope']) {
      const res = await call('DELETE', `/upgrade-prices/${id}`);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: 'not_waiting' });
    }
    expect(tables.upgrade_price_changes).toHaveLength(7);
  });
});
