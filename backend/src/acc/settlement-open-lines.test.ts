import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { fakeSb, type Row } from '../scm/lib/fake-postgrest';
import type { Env, Variables } from '../scm/env';
import { loadPayableBatches } from './bank';
import { loadOpenLinesByBatch } from './settlement-open-lines';

vi.mock('../scm/lib/houzs-perms', () => ({ hasHouzsPerm: () => true }));
const { payoutList } = await import('../scm/routes/accounting-payouts');

const CEILING = 1000;
const DONE = { bucket: 'MATCHED', confirmed_at: '2026-06-09T00:00:00Z' };
const OPEN = { bucket: 'NEEDS_CONFIRM', confirmed_at: null };
const ASIDE = { bucket: 'IGNORED', confirmed_at: null };

const linesOf = (groups: Array<[count: number, companyId: number, batchId: number, state: Row]>): Row[] => {
  let id = 0;
  return groups.flatMap(([count, company_id, batch_id, state]) =>
    Array.from({ length: count }, () => ({ id: ++id, company_id, batch_id, ...state })));
};

const report = (id: number, company_id: number, day: string): Row =>
  ({ id, company_id, acquirer_code: 'PBB', file_name: `report-${id}.csv`, period_from: day, period_to: day, net_sen: 100, stated_net_sen: null });
const advice = (id: number, company_id: number): Row =>
  ({ id, company_id, acquirer_code: 'PBB', file_name: `advice-${id}.pdf`, advice_date: '2026-06-10', net_sen: 100 });
const adviceDay = (id: number, company_id: number, payout_id: number, batch_id: number, settled_on: string): Row =>
  ({ id, company_id, payout_id, batch_id, settled_on, net_sen: 100, charge_sen: 0 });

const world = (rows: Row[]) => fakeSb({
  accounts: [], acc_account_roles: [], acc_acquirers: [], acc_settlement_receipts: [],
  acc_settlement_batches: [report(1, 1, '2026-06-01'), report(2, 1, '2026-06-02'), report(3, 1, '2026-06-03'), report(4, 2, '2026-06-02')],
  acc_settlement_payouts: [advice(21, 1), advice(22, 1), advice(23, 2)],
  acc_settlement_payout_batches: [adviceDay(31, 1, 21, 2, '2026-06-02'), adviceDay(32, 1, 22, 3, '2026-06-03'), adviceDay(33, 2, 23, 4, '2026-06-02')],
  acc_settlement_rows: rows,
}, {}, [], [], CEILING);

const LATE_OPEN_LINES = linesOf([[1100, 1, 1, DONE], [1100, 2, 4, DONE], [5, 1, 3, DONE], [4, 1, 3, ASIDE], [3, 1, 2, OPEN]]);

const payoutsOf = async (sb: ReturnType<typeof world>, companyId: number) => {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('companyId', companyId);
    c.set('supabase', sb as unknown as Variables['supabase']);
    await next();
  });
  app.get('/payouts', payoutList);
  const res = await app.request('/payouts');
  expect(res.status).toBe(200);
  const { payouts } = await res.json() as {
    payouts: Array<{ id: number; status: { readyToReceive: boolean; days: Array<{ state: string; reportOpenLines: number }> } }>;
  };
  return new Map(payouts.map((p) => [p.id, { ready: p.status.readyToReceive, state: p.status.days[0]!.state, open: p.status.days[0]!.reportOpenLines }]));
};

describe('undecided merchant report lines past the 1,000-row reply', () => {
  it('the payout screen says a report still has lines to decide', async () => {
    const sb = world(LATE_OPEN_LINES);
    const houzs = await payoutsOf(sb, 1);
    expect(houzs.get(21)).toEqual({ ready: false, state: 'REPORT_NOT_RECONCILED', open: 3 });
    expect(houzs.get(22)).toEqual({ ready: true, state: 'AGREES', open: 0 });
    expect((await payoutsOf(sb, 2)).get(23)).toEqual({ ready: true, state: 'AGREES', open: 0 });
  });

  it('the bank side is not offered a report with lines to decide', async () => {
    const sb = world(LATE_OPEN_LINES);
    const offered = async (companyId: number) => {
      const r = await loadPayableBatches(sb, companyId);
      return r.ok ? r.batches.map((b) => [b.id, b.outstandingSen]) : r.reason;
    };
    expect(await offered(1)).toEqual([[1, 100], [3, 100]]);
    expect(await offered(2)).toEqual([[4, 100]]);
  });

  it('counts every undecided line when there are more than 1,000, one company at a time', async () => {
    const sb = world(linesOf([[700, 1, 1, OPEN], [600, 2, 4, OPEN], [650, 1, 2, { bucket: 'UNMATCHED', confirmed_at: null }], [9, 1, 2, DONE], [1, 1, 3, { bucket: 'MATCHED', confirmed_at: null }]]));
    const houzs = await loadOpenLinesByBatch(sb, 1);
    expect(houzs.ok && [...houzs.openByBatch]).toEqual([[1, 700], [2, 650], [3, 1]]);
    const other = await loadOpenLinesByBatch(sb, 2);
    expect(other.ok && [...other.openByBatch]).toEqual([[4, 600]]);
  });
});
