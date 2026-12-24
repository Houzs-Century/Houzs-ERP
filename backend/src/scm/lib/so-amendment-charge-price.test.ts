// A charge's price cut after the Delivery Order goes through an SO Amendment and,
// once approved, reaches every DO carrying it (owner 2026-12-10). HC-SO-011733:
// STORAGE 4 x RM 150 carried by HC-DO-2612-117 and HC-DO-2612-122; Edit after DO
// refused "split over more than one Delivery Order line" and an amendment refused
// the line as already on a DO, so the customer's RM 75 could not be recorded.
import { beforeEach, describe, expect, it } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { planChargePriceAmendment } from './so-amendment-charge-price';
import { applySoAmendment } from './so-revision';
import { resetWritebackFlagCache } from './autocount-writeback-flag';

const DOC = 'HC-SO-011733';
const AMD = 'amd-storage-1';

const soLine = (id: string, code: string, group: string, qty: number, unit: number): Row => ({
  id, doc_no: DOC, company_id: 1, line_no: id === 'L1' ? 1 : 2, item_code: code, item_group: group, description: code,
  qty, unit_price_sen: unit, discount_sen: 0, total_sen: qty * unit, total_inc_sen: qty * unit, balance_sen: 0,
  variants: null, remark: null, cancelled: false, warehouse_id: 'WH1', unit_cost_sen: 0, line_cost_sen: 0,
});
const doLine = (id: string, doId: string, soItemId: string, code: string, qty: number, unit: number): Row => ({
  id, company_id: 1, delivery_order_id: doId, so_item_id: soItemId, line_no: soItemId === 'L1' ? 1 : 2, item_code: code,
  qty, unit_price_sen: unit, discount_sen: 0, line_total_sen: qty * unit, line_cost_sen: 0,
});

function store(extra: Partial<Record<string, Row[]>> = {}): Record<string, Row[]> {
  return {
    mfg_products: [
      { code: 'MATT-Q', company_id: 1, category: 'MATTRESS', base_price_sen: 699000, sell_price_sen: 699000, cost_price_sen: 300000, name: 'Queen mattress' },
      { code: 'STORAGE', company_id: 1, category: 'SERVICE', base_price_sen: 15000, sell_price_sen: 15000, cost_price_sen: 0, name: 'Storage' },
    ],
    mfg_sales_order_items: [soLine('L1', 'MATT-Q', 'mattress', 1, 699000), soLine('L2', 'STORAGE', 'service', 4, 15000)],
    delivery_orders: [
      { id: 'do-117', company_id: 1, do_number: 'HC-DO-2612-117', so_doc_no: DOC, status: 'DRAFT', local_total_sen: 759000 },
      { id: 'do-122', company_id: 1, do_number: 'HC-DO-2612-122', so_doc_no: DOC, status: 'DELIVERED', local_total_sen: 759000 },
    ],
    delivery_order_items: [
      doLine('d117-1', 'do-117', 'L1', 'MATT-Q', 1, 699000), doLine('d117-2', 'do-117', 'L2', 'STORAGE', 4, 15000),
      doLine('d122-1', 'do-122', 'L1', 'MATT-Q', 1, 699000), doLine('d122-2', 'do-122', 'L2', 'STORAGE', 4, 15000),
    ],
    sales_invoices: [],
    delivery_returns: [],
    ...extra,
  } as Record<string, Row[]>;
}

const FROZEN = new Set(['L1', 'L2']);
const priceTo = (id: string, code: string, qty: number, unit: number) =>
  ({ salesOrderItemId: id, changeType: 'SPEC', newItemCode: code, newVariants: null, newQty: qty, newUnitPriceSen: unit });

describe('planChargePriceAmendment — which delivered lines may change by amendment', () => {
  it('a storage price cut on a line two DOs carry: allowed, both DO lines named', async () => {
    const plan = await planChargePriceAmendment(fakeSb(store()), DOC, 1, [priceTo('L2', 'STORAGE', 4, 7500)], FROZEN);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect([...plan.ids]).toEqual(['L2']);
    expect(plan.lines[0].doLines.map((d) => d.id).sort()).toEqual(['d117-2', 'd122-2']);
  });

  it('a qty change on the charge is not a price change: left to the freeze refusal', async () => {
    const plan = await planChargePriceAmendment(fakeSb(store()), DOC, 1, [priceTo('L2', 'STORAGE', 2, 15000)], FROZEN);
    expect(plan).toMatchObject({ ok: true });
    expect(plan.ok && plan.ids.size).toBe(0);
  });

  it('a delivered PRODUCT line\'s price is not a charge: left to the freeze refusal', async () => {
    const plan = await planChargePriceAmendment(fakeSb(store()), DOC, 1, [priceTo('L1', 'MATT-Q', 1, 500000)], FROZEN);
    expect(plan.ok && plan.ids.size).toBe(0);
  });

  it('a DO carrying the charge has a live invoice: refused, naming it', async () => {
    const s = store({ sales_invoices: [{ id: 'si-1', company_id: 1, so_doc_no: DOC, delivery_order_id: 'do-122', status: 'SENT' }] });
    const plan = await planChargePriceAmendment(fakeSb(s), DOC, 1, [priceTo('L2', 'STORAGE', 4, 7500)], FROZEN);
    expect(plan).toMatchObject({ ok: false, body: { error: 'after_do_target_locked', doNumbers: ['HC-DO-2612-122'] } });
  });

  it('invoiced without a DO: refused', async () => {
    const s = store({ sales_invoices: [{ id: 'si-1', company_id: 1, so_doc_no: DOC, delivery_order_id: null, status: 'SENT' }] });
    const plan = await planChargePriceAmendment(fakeSb(s), DOC, 1, [priceTo('L2', 'STORAGE', 4, 7500)], FROZEN);
    expect(plan).toMatchObject({ ok: false, body: { error: 'after_do_invoiced' } });
  });
});

describe('applySoAmendment — approving the storage price cut', () => {
  const amendmentStore = (line: Partial<Row>, extra: Partial<Record<string, Row[]>> = {}) => {
    const s = store(extra);
    s.so_amendments = [{ id: AMD, so_doc_no: DOC, status: 'SO_PENDING', header_changes: null, amendment_no: `${DOC}/A1`, requested_by: null, reason: 'customer pays RM 75 a month only', created_at: '2026-12-08T08:40:00.000Z' }];
    s.so_amendment_lines = [{
      id: 'al-1', amendment_id: AMD, sales_order_item_id: 'L2', change_type: 'SPEC', new_item_code: 'STORAGE',
      new_variants: null, new_qty: 4, new_unit_price_sen: 7500, zero_price_intended: false, new_remark: null, new_discount_sen: null, old_snapshot: null,
      ...line,
    }];
    s.mfg_sales_orders = [{
      doc_no: DOC, company_id: 1, revision: 1, version: 3, status: 'DELIVERED', linked_ac_docno: null, customer_state: null,
      cross_category_source_doc_no: null, so_date: '2026-12-01', created_at: '2026-12-01T01:00:00.000Z', processing_date: '2026-12-01',
      edit_lease_token: 'lease-1', edit_lease_expires_at: '2099-01-01T00:00:00.000Z',
    }];
    return s;
  };
  const approve = (s: Record<string, Row[]>) => applySoAmendment(fakeSb(s), AMD, 'user-approver', undefined,
    { soVersion: 3, leaseToken: 'lease-1' }, { approvedByUserId: 'user-approver', approvalPermission: 'scm.amendment.approve_delivery' });

  it('the order line and BOTH Delivery Order lines take RM 75, and each DO is re-totalled', async () => {
    const s = amendmentStore({});
    await approve(s);

    expect(s.mfg_sales_order_items.find((l) => l.id === 'L2')).toMatchObject({ unit_price_sen: 7500, total_sen: 30000 });
    for (const id of ['d117-2', 'd122-2']) {
      expect(s.delivery_order_items.find((l) => l.id === id)).toMatchObject({ unit_price_sen: 7500, line_total_sen: 30000 });
    }
    for (const d of s.delivery_orders) expect(d.local_total_sen).toBe(729000);
  });

  it('AutoCount: each DO AutoCount already holds gets an edit queued carrying the new price', async () => {
    resetWritebackFlagCache();
    const s = amendmentStore({});
    s.app_config = [{ key: 'scm.autocount_writeback', value: '1' }];
    s.autocount_outbox = [];
    for (const d of s.delivery_orders) Object.assign(d, { linked_ac_docno: `AC-${String(d.do_number)}`, do_date: '2026-12-01', debtor_name: 'Customer' });
    s.delivery_order_items.forEach((l, i) => { l.linked_ac_dtlkey = 900 + i; });
    await approve(s);
    const doEdits = s.autocount_outbox.filter((o) => o.op === 'edit' && o.doc_type === 'DO');
    expect(doEdits.map((o) => o.doc_no).sort()).toEqual(['HC-DO-2612-117', 'HC-DO-2612-122']);
    for (const o of doEdits) {
      const lines = (o.payload as { body: { Lines: Array<Record<string, unknown>> } }).body.Lines;
      expect(lines.find((l) => l.Qty === 4)).toMatchObject({ UnitPrice: 75 });
    }
    resetWritebackFlagCache();
  });

  it('a delivered PRODUCT line\'s price is still refused, and nothing is written', async () => {
    const s = amendmentStore({ sales_order_item_id: 'L1', new_item_code: 'MATT-Q', new_qty: 1, new_unit_price_sen: 500000 });
    await expect(approve(s)).rejects.toThrow();
    expect(s.delivery_order_items.find((l) => l.id === 'd122-1')).toMatchObject({ unit_price_sen: 699000 });
  });

  it('an invoice issued since the request: the approval refuses, the DOs untouched', async () => {
    const s = amendmentStore({}, { sales_invoices: [{ id: 'si-1', company_id: 1, so_doc_no: DOC, delivery_order_id: 'do-122', status: 'SENT' }] });
    await expect(approve(s)).rejects.toMatchObject({ name: 'AmendmentChargeDoRefusal', body: { error: 'after_do_target_locked' } });
    expect(s.delivery_order_items.find((l) => l.id === 'd122-2')).toMatchObject({ unit_price_sen: 15000 });
  });
});
