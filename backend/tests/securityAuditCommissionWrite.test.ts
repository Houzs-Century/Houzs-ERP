/* Security audit ERP-09 (2026-12-15): Event Commission close / reopen / marks /
   lines are Finance's. A caller with no Title passed the accounting area's
   money-write rule and reached them with only scm.access. */
import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));
vi.mock('../src/scm/routes/acc-event-commission', async (orig) => {
  const real = await orig<Record<string, unknown>>();
  const ok = async (c: any) => c.json({ ok: true });
  return {
    ...real,
    eventCommissionHandler: ok, closeCommissionMonthHandler: ok, reopenCommissionMonthHandler: ok,
    markCommissionOrderHandler: ok, unmarkCommissionOrderHandler: ok, addCommissionLineHandler: ok, removeCommissionLineHandler: ok,
  };
});

import { accEvents } from '../src/scm/routes/acc-events';
import { commissionWriteRefusal } from '../src/scm/lib/commission-write-gate';

type U = Record<string, unknown>;
const appAs = (user: U) => {
  const app = new Hono<any>();
  app.use('*', async (c, next) => { c.set('houzsUser', user); await next(); });
  app.route('/acc-events', accEvents);
  return app;
};
const WRITES = ['/commission/close', '/commission/reopen', '/commission/marks', '/commission/marks/undo', '/commission/lines', '/commission/lines/remove'];
const post = (app: Hono<any>, path: string) => app.request(`/acc-events${path}`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } });

const noTitle = { id: 9, name: 'ZZTEST Clerk', permissions: ['scm.access'] };
const noTitlePoster = { id: 10, name: 'ZZTEST Finance', permissions: ['scm.access', 'scm.payment_voucher.post'] };
const owner = { id: 1, name: 'ZZTEST Owner', permissions: ['*'] };
const financeTitle = { id: 11, name: 'ZZTEST FM', permissions: ['scm.access'], position_name: 'Finance Manager', position_policy: null };
const salesTitle = { id: 12, name: 'ZZTEST Rep', permissions: ['scm.access'], position_name: 'Sales Executive', position_policy: null };

describe('commission writes are Finance-only', () => {
  test.each(WRITES)('no Title, only scm.access: POST %s is 403', async (path) => {
    const res = await post(appAs(noTitle), path);
    expect(res.status).toBe(403);
    expect((await res.json() as U).code).toBe('commission_write_finance_only');
  });

  test.each(WRITES)('no Title with scm.payment_voucher.post: POST %s passes', async (path) => {
    expect((await post(appAs(noTitlePoster), path)).status).toBe(200);
  });

  test('a Title that may move money, and the Owner, pass; a sales Title does not', async () => {
    expect((await post(appAs(financeTitle), '/commission/close')).status).toBe(200);
    expect((await post(appAs(owner), '/commission/close')).status).toBe(200);
    expect((await post(appAs(salesTitle), '/commission/close')).status).toBe(403);
  });

  test('reading the commission report stays open', async () => {
    expect((await appAs(noTitle).request('/acc-events/commission')).status).toBe(200);
  });

  test('no caller at all is refused', () => {
    expect(commissionWriteRefusal(undefined, true)).not.toBeNull();
  });
});
