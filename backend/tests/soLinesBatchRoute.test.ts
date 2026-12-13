// GET /mfg-sales-orders/lines-batch (2990's commission report, owner 2026-12-10
// 「加载很慢」) must be registered before GET /:docNo. Behind it, the single-order
// route takes "lines-batch" as a doc number and answers 404, and the report
// quietly falls back to one read per order: slow again, with no error.
import { describe, expect, test } from 'vitest';
import routesSrc from '../src/scm/routes/mfg-sales-orders.ts?raw';

describe('the batch lines route', () => {
  test('is registered before GET /:docNo', () => {
    const batch = routesSrc.indexOf("mfgSalesOrders.get('/lines-batch'");
    const single = routesSrc.indexOf("mfgSalesOrders.get('/:docNo'");
    expect(batch).toBeGreaterThan(0);
    expect(batch).toBeLessThan(single);
  });
});
