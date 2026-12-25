// A charge a change request ADDS after the Delivery Order must reach that DO
// (owner 2026-12-08 「修好」). The approval used to insert the order line only, so
// the charge never reached a DO or an invoice: HC-SO-009970 (RM 150 transport,
// paid, DO RM 8,600), HC-SO-013276 (RM 350), HC-SO-2610-256 (RM 50).
import { describe, expect, it } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { AMENDMENT_CHARGE_PICK_DO, AMENDMENT_LINE_AFTER_DO, AMENDMENT_PRICE_AFTER_DO, placeAmendmentChargeLines, planAmendmentChargeAdds } from './so-amendment-charge-do';
import { applySoAmendment } from './so-revision';

const DOC = 'HC-SO-9970';
const AMD = 'amd-charge-1';

const products = (): Row[] => [
  { code: 'MATT-Q', company_id: 1, category: 'MATTRESS', base_price_sen: 860000, sell_price_sen: 860000, cost_price_sen: 300000, name: 'Queen mattress' },
  { code: 'TRANSPORTATION CHARGES', company_id: 1, category: 'SERVICE', base_price_sen: 15000, sell_price_sen: 15000, cost_price_sen: 0, name: 'Transportation charges' },
];

const doHead = (over: Partial<Row> = {}): Row => ({ id: 'do-1', company_id: 1, do_number: 'HC-DO-2611-414', so_doc_no: DOC, status: 'DELIVERED', local_total_sen: 860000, ...over });

function store(extra: Partial<Record<string, Row[]>> = {}): Record<string, Row[]> {
  return {
    mfg_products: products(),
    mfg_sales_order_items: [{
      id: 'L1', doc_no: DOC, company_id: 1, line_no: 1, item_code: 'MATT-Q', item_group: 'mattress', description: 'Queen mattress',
      qty: 1, unit_price_sen: 860000, discount_sen: 0, total_sen: 860000, total_inc_sen: 860000, balance_sen: 0,
      variants: null, remark: null, cancelled: false, warehouse_id: 'WH1', unit_cost_sen: 300000, line_cost_sen: 300000,
    }],
    delivery_orders: [doHead()],
    delivery_order_items: [{
      id: 'dol-1', company_id: 1, delivery_order_id: 'do-1', so_item_id: 'L1', line_no: 1, item_code: 'MATT-Q', item_group: 'mattress',
      qty: 1, unit_price_sen: 860000, discount_sen: 0, line_total_sen: 860000, line_cost_sen: 300000,
    }],
    sales_invoices: [],
    delivery_returns: [],
    ...extra,
  } as Record<string, Row[]>;
}

describe('planAmendmentChargeAdds — where an added charge goes', () => {
  it('an added product line is not this rule\'s business', async () => {
    expect(await planAmendmentChargeAdds(fakeSb(store()), DOC, 1, ['MATT-Q'])).toEqual({ ok: true, target: null });
  });

  it('no live Delivery Order yet: the charge waits for the first one', async () => {
    const s = store({ delivery_orders: [doHead({ status: 'CANCELLED' })] });
    expect(await planAmendmentChargeAdds(fakeSb(s), DOC, 1, ['TRANSPORTATION CHARGES'])).toEqual({ ok: true, target: null });
  });

  it('one open Delivery Order takes the charge', async () => {
    const plan = await planAmendmentChargeAdds(fakeSb(store()), DOC, 1, ['MATT-Q', 'TRANSPORTATION CHARGES']);
    expect(plan).toMatchObject({ ok: true, target: { id: 'do-1', do_number: 'HC-DO-2611-414', locked: false } });
  });

  it('a Delivery Order with a live invoice is never written: refused, saying which', async () => {
    const s = store({ sales_invoices: [{ id: 'si-1', company_id: 1, so_doc_no: DOC, delivery_order_id: 'do-1', status: 'SENT' }] });
    const plan = await planAmendmentChargeAdds(fakeSb(s), DOC, 1, ['TRANSPORTATION CHARGES']);
    expect(plan).toMatchObject({ ok: false, body: { error: 'after_do_target_locked', doNumbers: ['HC-DO-2611-414'] } });
  });

  it('two open Delivery Orders: a change request cannot pick, so it is sent to Edit after DO', async () => {
    const s = store({ delivery_orders: [doHead(), doHead({ id: 'do-2', do_number: 'HC-DO-2611-415', status: 'LOADED' })] });
    const plan = await planAmendmentChargeAdds(fakeSb(s), DOC, 1, ['TRANSPORTATION CHARGES']);
    expect(plan).toMatchObject({ ok: false, body: { error: AMENDMENT_CHARGE_PICK_DO.error } });
  });

  it('the refusal is short enough for the screen to show it (authed-fetch shows a server sentence under 200 characters)', () => {
    expect(AMENDMENT_CHARGE_PICK_DO.message.length).toBeLessThan(200);
  });

  it('another company\'s catalogue row does not make a code a charge', async () => {
    const s = store({ mfg_products: [{ code: 'TRANSPORTATION CHARGES', company_id: 2, category: 'SERVICE' }] });
    expect(await planAmendmentChargeAdds(fakeSb(s), DOC, 1, ['TRANSPORTATION CHARGES'])).toEqual({ ok: true, target: null });
  });
});

describe('placeAmendmentChargeLines — the added charge lands on the DO', () => {
  it('puts the charge line on the DO and re-totals it; a product line stays off', async () => {
    const s = store();
    s.mfg_sales_order_items.push(
      { id: 'L2', doc_no: DOC, company_id: 1, line_no: 2, item_code: 'TRANSPORTATION CHARGES', item_group: 'service', qty: 1, unit_price_sen: 15000, discount_sen: 0, unit_cost_sen: 0 },
      { id: 'L3', doc_no: DOC, company_id: 1, line_no: 3, item_code: 'MATT-Q', item_group: 'mattress', qty: 1, unit_price_sen: 860000, discount_sen: 0, unit_cost_sen: 300000 },
    );
    const target = { id: 'do-1', do_number: 'HC-DO-2611-414', status: 'DELIVERED', locked: false };
    const placed = await placeAmendmentChargeLines(fakeSb(s), { companyId: 1, actor: null, soDocNo: DOC }, ['L2', 'L3'], target);

    expect(placed).toHaveLength(1);
    const onDo = s.delivery_order_items.filter((l) => l.delivery_order_id === 'do-1');
    expect(onDo.map((l) => l.so_item_id)).toEqual(['L1', 'L2']);
    expect(onDo[1]).toMatchObject({ item_code: 'TRANSPORTATION CHARGES', qty: 1, unit_price_sen: 15000, line_total_sen: 15000, company_id: 1 });
    expect(s.delivery_orders[0].local_total_sen).toBe(875000);
  });
});

describe('applySoAmendment — approving a charge added after the DO', () => {
  const amendmentStore = (extra: Partial<Record<string, Row[]>> = {}) => {
    const s = store(extra);
    s.so_amendments = [{ id: AMD, so_doc_no: DOC, status: 'SO_PENDING', header_changes: null, amendment_no: `${DOC}/A1`, requested_by: null, reason: 'customer asked for transport', created_at: '2026-11-30T09:27:00.000Z' }];
    s.so_amendment_lines = [{
      id: 'al-1', amendment_id: AMD, sales_order_item_id: null, change_type: 'ADD', new_item_code: 'TRANSPORTATION CHARGES',
      new_variants: null, new_qty: 1, new_unit_price_sen: 15000, zero_price_intended: false, new_remark: null, new_discount_sen: null, old_snapshot: null,
    }];
    s.mfg_sales_orders = [{
      doc_no: DOC, company_id: 1, revision: 1, version: 3, status: 'SHIPPED', linked_ac_docno: null, customer_state: null,
      cross_category_source_doc_no: null, so_date: '2026-11-30', created_at: '2026-11-30T01:00:00.000Z', processing_date: '2026-11-30',
      edit_lease_token: 'lease-1', edit_lease_expires_at: '2099-01-01T00:00:00.000Z',
    }];
    return s;
  };
  const approve = (s: Record<string, Row[]>) => applySoAmendment(fakeSb(s), AMD, 'user-approver', undefined,
    { soVersion: 3, leaseToken: 'lease-1' }, { approvedByUserId: 'user-approver', approvalPermission: 'scm.amendment.approve_delivery' });

  it('the approved transport charge is on the order AND on its Delivery Order', async () => {
    const s = amendmentStore();
    const applied = await approve(s);

    const charge = s.mfg_sales_order_items.find((l) => l.item_code === 'TRANSPORTATION CHARGES');
    expect(charge).toBeDefined();
    expect(applied.addedLineIds).toEqual([charge!.id]);
    const doLine = s.delivery_order_items.find((l) => l.so_item_id === charge!.id);
    expect(doLine).toMatchObject({ delivery_order_id: 'do-1', item_code: 'TRANSPORTATION CHARGES', unit_price_sen: 15000 });
    expect(s.delivery_orders[0].local_total_sen).toBe(875000);
  });

  it('an invoice issued since the request: the approval refuses, the DO untouched', async () => {
    const s = amendmentStore({ sales_invoices: [{ id: 'si-1', company_id: 1, so_doc_no: DOC, delivery_order_id: 'do-1', status: 'SENT' }] });
    await expect(approve(s)).rejects.toMatchObject({ name: 'AmendmentRefusal', body: { error: 'after_do_target_locked' } });
    expect(s.delivery_order_items).toHaveLength(1);
  });

  const frozen = (over: Row, header: Row = {}) => {
    const s = amendmentStore();
    Object.assign(s.so_amendments[0], header);
    Object.assign(s.so_amendment_lines[0], { sales_order_item_id: 'L1', change_type: 'SPEC', new_item_code: 'MATT-Q', new_unit_price_sen: 800000, ...over });
    return s;
  };

  it('a price request on a delivered line is refused in words that say what to do instead', async () => {
    await expect(approve(frozen({}, { lane: 'PRICE' }))).rejects.toMatchObject({
      name: 'AmendmentRefusal', body: { error: 'so_line_frozen', message: AMENDMENT_PRICE_AFTER_DO },
    });
  });

  it('any other change to a delivered line is refused the same way', async () => {
    await expect(approve(frozen({ new_qty: 2 }, { lane: 'LINES' }))).rejects.toMatchObject({
      name: 'AmendmentRefusal', body: { error: 'so_line_frozen', message: AMENDMENT_LINE_AFTER_DO },
    });
  });

  it('a customer or address change after the Delivery Order is refused in words', async () => {
    const s = amendmentStore();
    s.so_amendments[0]!.header_changes = { phone: '0123456789', address1: '1 Jalan Contoh' };
    await expect(approve(s)).rejects.toMatchObject({ name: 'AmendmentRefusal', body: { error: 'so_identity_locked' } });
  });

  it('each sentence is short enough for the screen to show it', () => {
    for (const m of [AMENDMENT_PRICE_AFTER_DO, AMENDMENT_LINE_AFTER_DO]) expect(m.length).toBeLessThan(200);
  });
});
