/* Security audit ERP-22 (2026-12-15): the accounting guard was mounted on
   "/payment-audit-log/*", a path nothing serves, so /entity-audit-log served a
   payment voucher's trail (payee, total, account) to any SCM user. */
import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../src/scm/middleware/auth', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); },
}));

import { fakeSb } from '../src/scm/lib/fake-postgrest';
import { scm } from '../src/scm/index';
import { FINANCE_AUDIT_ENTITY_TYPES } from '../src/scm/lib/entity-audit';

const warehouseOnly = {
  id: 21, name: 'ZZTEST Store', permissions: ['scm.access'], permissions_set: new Set(['scm.access']),
  scm_l2_configured: true, page_access: { 'scm.warehouse.inventory': 'edit', 'scm.procurement.grn': 'view' },
};
const finance = { ...warehouseOnly, id: 22, page_access: { 'scm.finance.accounting': 'view', 'scm.procurement.grn': 'view' } };

const call = (user: Record<string, unknown>, path: string) => {
  const app = new Hono<any>();
  app.use('*', async (c, next) => {
    c.set('user', user); c.set('houzsUser', user); c.set('companyId', 1);
    c.set('supabase', fakeSb({ entity_audit_log: [] }));
    await next();
  });
  app.route('/', scm);
  return app.request(path, {}, {});
};

describe("the books' audit trails need the accounting area", () => {
  test.each(FINANCE_AUDIT_ENTITY_TYPES)('%s: a warehouse-only user gets 403', async (t) => {
    expect((await call(warehouseOnly, `/entity-audit-log/${t}/00000000-0000-0000-0000-000000000001`)).status).toBe(403);
  });

  test('a finance user reads a payment voucher trail', async () => {
    expect((await call(finance, '/entity-audit-log/PAYMENT_VOUCHER/00000000-0000-0000-0000-000000000001')).status).toBe(200);
  });

  test('other trails are unchanged: a GRN trail is still read without the accounting area', async () => {
    expect((await call(warehouseOnly, '/entity-audit-log/GRN/00000000-0000-0000-0000-000000000001')).status).toBe(200);
  });
});
