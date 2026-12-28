// Fixed on the owner's word 2026-12-08 「修好」. Production's mfg_sales_order_items
// has no m3_milli (it is a DO line column). The copy asked the SO line for it,
// so every super-admin qty / spec / price edit after a DO saved the order and
// left the DO and the invoice at the old figure (HC-SO-011342: order RM 9,989,
// DO and auto invoice RM 8,599). The audit
// trail, AutoCount queue, paid roll-up and revenue re-post are stubbed: their
// own suites cover them, this one argues about the copy alone.
import { describe, expect, test, vi } from 'vitest';

vi.mock('./entity-audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./entity-audit')>()),
  recordEntityAudit: vi.fn(async () => undefined),
}));
vi.mock('./autocount-outbox', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./autocount-outbox')>()),
  enqueueEdit: vi.fn(async () => undefined),
}));
vi.mock('./si-order-deposit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./si-order-deposit')>()),
  recomputeSiPaid: vi.fn(async () => undefined),
}));
vi.mock('./post-si-revenue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./post-si-revenue')>()),
  resyncSiRevenue: vi.fn(async () => undefined),
}));

import { fakeSb, type Row } from './fake-postgrest';
import { propagateLineEditAfterDo, type AfterDoLineDeps } from './so-after-do-lines';

const PRODUCTION_SHAPE = { mfg_sales_order_items: ['m3_milli'] };

function store(): Record<string, Row[]> {
  return {
    mfg_sales_order_items: [{
      id: 'so-line-1', company_id: 1, doc_no: 'HC-SO-1', item_code: 'BF-KING', item_group: 'bedframe',
      description: 'King frame', description2: null, uom: 'UNIT', qty: 1, unit_price_sen: 998900, discount_sen: 0,
      unit_cost_sen: 400000, variants: null, remark: null, line_delivery_date: null, line_delivery_date_overridden: false,
      gap_inches: null, divan_height_inches: null, divan_price_sen: 0, leg_height_inches: null, leg_price_sen: 0,
      custom_specials: null, line_suffix: null, special_order_price_sen: 0,
    }],
    delivery_orders: [{ id: 'do-1', company_id: 1, do_number: 'HC-DO-1', status: 'LOADED', local_total_sen: 859900 }],
    delivery_order_items: [{
      id: 'do-line-1', company_id: 1, delivery_order_id: 'do-1', so_item_id: 'so-line-1', item_code: 'BF-KING',
      item_group: 'bedframe', qty: 1, unit_price_sen: 859900, discount_sen: 0, unit_cost_sen: 400000,
      line_total_sen: 859900, line_cost_sen: 400000, m3_milli: 1850,
    }],
    sales_invoices: [{ id: 'si-1', company_id: 1, invoice_number: 'HC-SI-1', status: 'PAID', discount_sen: 0, tax_sen: 0, local_total_sen: 859900 }],
    sales_invoice_items: [{
      id: 'si-line-1', company_id: 1, sales_invoice_id: 'si-1', do_item_id: 'do-line-1', item_code: 'BF-KING',
      item_group: 'bedframe', qty: 1, unit_price_sen: 859900, discount_sen: 0, tax_sen: 0, unit_cost_sen: 400000,
      line_total_sen: 859900, line_cost_sen: 400000,
    }],
  };
}

const deps = (): AfterDoLineDeps => ({
  resyncInventoryForDo: vi.fn(async () => undefined),
  restampDoActualCost: vi.fn(async () => undefined),
  performedBy: 'test',
  env: null,
});

describe('propagateLineEditAfterDo — on the production table shape', () => {
  test('the DO line and the invoice billing it take the order line\'s new price', async () => {
    const tables = store();
    const sb = fakeSb(tables, PRODUCTION_SHAPE);
    const d = deps();
    const r = await propagateLineEditAfterDo(sb, { companyId: 1, actor: null, soDocNo: 'HC-SO-1' }, {
      soItemId: 'so-line-1',
      doLine: { id: 'do-line-1', delivery_order_id: 'do-1', qty: 1 },
      target: { id: 'do-1', do_number: 'HC-DO-1', status: 'LOADED', locked: true },
      siLines: [{ id: 'si-line-1', sales_invoice_id: 'si-1', qty: 1, tax_sen: 0, invoice_number: 'HC-SI-1', invoice_status: 'PAID' }],
      setSiQty: null,
      deps: d,
    });

    expect(r).toEqual({ doCopyFailed: [], siCopyFailed: [] });
    expect(tables.delivery_order_items[0]).toMatchObject({ unit_price_sen: 998900, line_total_sen: 998900, m3_milli: 1850 });
    expect(tables.delivery_orders[0].local_total_sen).toBe(998900);
    expect(d.resyncInventoryForDo).toHaveBeenCalledWith(sb, 'do-1', 'test', 'do-line-1');
    expect(tables.sales_invoice_items[0]).toMatchObject({ unit_price_sen: 998900, line_total_sen: 998900 });
    expect(tables.sales_invoices[0].local_total_sen).toBe(998900);
  });

  test('a postage DO that got a courier order after the check keeps its line, and the answer names it', async () => {
    const tables = store();
    Object.assign(tables.delivery_orders[0]!, { delivery_type: 'POSTAGE', courier_order_ref: 'HC-DO-1' });
    tables.mfg_sales_order_items[0]!.qty = 3;
    const d = deps();
    const r = await propagateLineEditAfterDo(fakeSb(tables, PRODUCTION_SHAPE), { companyId: 1, actor: null, soDocNo: 'HC-SO-1' }, {
      soItemId: 'so-line-1', doLine: { id: 'do-line-1', delivery_order_id: 'do-1', qty: 1 },
      target: { id: 'do-1', do_number: 'HC-DO-1', status: 'LOADED', locked: false }, siLines: [], setSiQty: null, deps: d,
    });
    expect(r.doCopyFailed).toEqual(['HC-DO-1']);
    expect(tables.delivery_order_items[0]!.qty).toBe(1);
    expect(d.resyncInventoryForDo).not.toHaveBeenCalled();
  });
});
