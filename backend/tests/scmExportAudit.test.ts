import { Hono } from 'hono';
import { describe, expect, test, vi } from 'vitest';
import { fakeSb } from '../src/scm/lib/fake-postgrest';

vi.mock('../src/db/supabase', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  getSupabaseService: () => fakeSb({}),
}));
import { exportCounts } from '../src/scm/lib/export-audit';
import { salesOrderExports } from '../src/scm/routes/sales-order-exports';
import { salesInvoiceExports } from '../src/scm/routes/sales-invoice-exports';
import { purchaseOrderExports } from '../src/scm/routes/purchase-order-exports';
import { purchaseInvoiceExports } from '../src/scm/routes/purchase-invoice-exports';
import { grnExports } from '../src/scm/routes/grn-exports';
import { deliveryOrderExports } from '../src/scm/routes/delivery-order-exports';
import { deliveryReturnExports } from '../src/scm/routes/delivery-return-exports';
import { purchaseReturnExports } from '../src/scm/routes/purchase-return-exports';

function fakeDb() {
  const audits: unknown[][] = [];
  return {
    audits,
    prepare(sql: string) {
      return {
        bind: (...args: unknown[]) => ({
          run: async () => { if (/INSERT INTO audit_events/.test(sql)) audits.push(args); return { success: true }; },
          first: async () => null,
          all: async () => ({ results: [] }),
        }),
      };
    },
  };
}

const ROUTERS = [
  ['sales_order', salesOrderExports],
  ['sales_invoice', salesInvoiceExports],
  ['purchase_order', purchaseOrderExports],
  ['purchase_invoice', purchaseInvoiceExports],
  ['grn', grnExports],
  ['delivery_order', deliveryOrderExports],
  ['delivery_return', deliveryReturnExports],
  ['purchase_return', purchaseReturnExports],
] as const;

describe('security audit ERP-17: every SCM export writes an audit row', () => {
  test('exportCounts reads the documents array and the line count', () => {
    expect(exportCounts({ grns: [1, 2], total: 2, lineCount: 5 })).toEqual({ documents: 2, lines: 5 });
    expect(exportCounts(null)).toEqual({ documents: null, lines: null });
  });

  test.each(ROUTERS)('%s', async (docType, router) => {
    const db = fakeDb();
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('user' as never, { id: 42, email: 'zztest@example.test', permissions: ['*'], permissions_set: new Set(['*']) } as never);
      c.set('supabase' as never, fakeSb({}) as never);
      c.set('companyId' as never, 1 as never);
      c.set('allowedCompanyIds' as never, [1] as never);
      await next();
    });
    app.route('/', router as unknown as Hono);
    const res = await app.request('/export/rows?status=all&q=zztest', {}, { DB: db });
    expect(res.status, await res.clone().text()).toBe(200);
    expect(db.audits).toHaveLength(1);
    const [actorId, actorEmail, action, entityType, , , meta] = db.audits[0];
    expect([actorId, actorEmail, action, entityType]).toEqual([42, 'zztest@example.test', 'scm.export', docType]);
    expect(JSON.parse(String(meta))).toMatchObject({ companyId: 1, filters: { status: 'all', q: 'zztest' } });
  });
});
