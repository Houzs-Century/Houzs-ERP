/* One invoice per order, raised the day the goods it charges for arrive, the
   free gift on it at RM 0 (owner 2026-12-21). Run end to end on the fake
   PostgREST: the reads, the invoice, its lines, the books, and what a later
   delivery of the gift then does. The rule itself, case by case, is
   src/scm/lib/final-invoice-plan.test.ts. */

import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { autoFinalInvoiceForOrder, deliveredUninvoiced, invoiceDeliveredOrders, sweepDeliveredInvoices } from '../src/scm/lib/auto-final-invoice';
import { doLineRemaining } from '../src/scm/lib/do-line-remaining';
import { readSoLineFreeze } from '../src/scm/lib/downstream-lock';
import { soLineFrozen } from '../src/scm/shared/so-line-freeze';
import { createSalesInvoiceFromDoLines } from '../src/scm/lib/si-from-do';
import { syncSoDeliveredFromDo } from '../src/scm/lib/so-delivery-sync';
import { soDeliverableRemaining } from '../src/scm/lib/so-deliverable-remaining';
import { soCanRaiseDo } from '../src/scm/shared/so-deliverable-states';

const CO = 1;
const SO = 'HC-SO-2612-001';
const NO_LIMIT = { stopAt: Infinity, orders: Infinity };

const soLine = (id: string, over: Row = {}): Row => ({
  id, company_id: CO, doc_no: SO, item_code: 'MAT-Q', item_group: 'mattress', description: 'Queen mattress', description2: null, uom: 'UNIT',
  qty: 1, unit_price_sen: 300_000, total_sen: 300_000, unit_cost_sen: 120_000, cancelled: false, variants: null, ...over,
});
const gift = (over: Row = {}): Row => soLine('so-gift', {
  item_code: 'PILLOW-L', item_group: 'accessory', description: 'Latex pillow', qty: 2, unit_price_sen: 0, total_sen: 0, unit_cost_sen: 3_500, ...over,
});
const doRow = (id: string, over: Row = {}): Row => ({
  id, company_id: CO, so_doc_no: SO, do_number: `HC-DO-2612-${id}`, status: 'LOADED', debtor_code: null, debtor_name: 'Larding Chen', phone: '0123456789',
  customer_delivery_date: null, delivered_at: null, customer_delivered_date: null, migrated_no_stock: false, salesperson_id: 'st-1', currency: 'MYR',
  do_date: '2026-12-04', driver_id: 'drv-1', local_total_sen: 300_000, ...over,
});
const doLine = (id: string, deliveryId: string, soItemId: string | null, over: Row = {}): Row => ({
  id, company_id: CO, delivery_order_id: deliveryId, so_item_id: soItemId, item_code: 'MAT-Q', item_group: 'mattress', description: 'Queen mattress', description2: null, uom: 'UNIT',
  qty: 1, unit_price_sen: 300_000, unit_cost_sen: 118_000, discount_sen: 0, variants: null, line_delivery_date: null, line_no: 1, created_at: '2026-12-01T01:00:00Z', ...over,
});
const giftDo = (over: Row = {}): Row => doRow('do-2', { do_date: '2026-12-17', driver_id: null, local_total_sen: 0, ...over });
const giftDoLine = (over: Row = {}): Row => doLine('di-gift', 'do-2', 'so-gift', { item_code: 'PILLOW-L', item_group: 'accessory', description: 'Latex pillow', qty: 2, unit_price_sen: 0, ...over });

function harness(o: { order?: Row; soLines?: Row[]; dos?: Row[]; doLines?: Row[]; invoices?: Row[]; siItems?: Row[]; crew?: Row[]; settings?: Row; returns?: Row[]; returnLines?: Row[]; notes?: Row[]; noteLines?: Row[] } = {}) {
  return fakeSb({
    accounts: [
      { company_id: CO, account_code: '300-0000', account_name: 'ACCOUNT RECEIVEABLE', account_type: 'ASSET', parent_code: null, is_active: true, special_type: 'SDC' },
      { company_id: CO, account_code: '500-0001', account_name: 'SALES OF BEDDING', account_type: 'INCOME', parent_code: null, is_active: true, special_type: null },
      { company_id: CO, account_code: '503-0000', account_name: 'SERVICE INCOME', account_type: 'INCOME', parent_code: null, is_active: true, special_type: null },
    ],
    companies: [{ id: CO, code: 'HOUZS', name: 'Houzs' }],
    acc_account_roles: [],
    acc_company_settings: [{ company_id: CO, deposit_invoice_enabled: true, deposit_invoice_from: '2026-09-01', books_start_date: '2026-09-01', ...o.settings }],
    acc_item_group_accounts: [
      { company_id: CO, group_code: 'MATTRESS', sales_account: '500-0001', purchase_account: '601-0001' },
      { company_id: CO, group_code: 'ACCESSORY', sales_account: '500-0001', purchase_account: '601-0001' },
      { company_id: CO, group_code: 'SERVICE', sales_account: '503-0000', purchase_account: '601-0001' },
    ],
    mfg_sales_orders: [{
      doc_no: SO, company_id: CO, status: 'READY_TO_SHIP', version: 1, edit_lease_token: null, debtor_code: null, debtor_name: 'Larding Chen', customer_id: 'cust-1',
      customer_state: 'Selangor', customer_country: 'Malaysia', total_revenue_sen: 300_000, local_total_sen: 300_000, ...o.order,
    }],
    mfg_sales_order_items: o.soLines ?? [soLine('so-main'), gift()],
    delivery_orders: o.dos ?? [doRow('do-1')],
    delivery_order_items: o.doLines ?? [doLine('di-main', 'do-1', 'so-main')],
    delivery_order_crew: o.crew ?? [],
    delivery_returns: o.returns ?? [],
    delivery_return_items: o.returnLines ?? [],
    acc_credit_notes: o.notes ?? [],
    acc_credit_note_lines: o.noteLines ?? [],
    sales_invoices: o.invoices ?? [],
    sales_invoice_items: o.siItems ?? [],
    sales_invoice_payments: [], mfg_sales_order_payments: [],
    journal_entries: [], journal_entry_lines: [], entity_audit_log: [],
  }, {}, [], ['journal_entry_lines']);
}
type Sb = ReturnType<typeof harness>;
const invoicesOf = (sb: Sb) => sb.tables.sales_invoices as Row[];
const linesOf = (sb: Sb, invoiceId: unknown) => (sb.tables.sales_invoice_items as Row[]).filter((l) => l.sales_invoice_id === invoiceId);
const raise = (sb: Sb) => autoFinalInvoiceForOrder(sb, { docNo: SO, companyId: CO, actorId: null });
const daily = (sb: Sb) => sweepDeliveredInvoices(sb, '2026-12-21', NO_LIMIT);
/** The status sync and the delivery picker read a delivery line with its delivery's status embedded. */
const embedDeliveryStatus = (sb: Sb): void => {
  const statusOf = new Map((sb.tables.delivery_orders as Row[]).map((d) => [d.id, d.status]));
  for (const l of sb.tables.delivery_order_items as Row[]) l.delivery_orders = l.parent = { status: statusOf.get(l.delivery_order_id) };
};
/** Somebody marked a delivery delivered. */
const syncStatus = async (sb: Sb): Promise<string> => {
  embedDeliveryStatus(sb);
  await syncSoDeliveredFromDo(sb as never, [SO], 'st-9');
  return String((sb.tables.mfg_sales_orders as Row[])[0]!.status);
};
const waiting = async (sb: Sb) => (await deliveredUninvoiced(sb, CO) as { orders: Array<Record<string, unknown>> }).orders;

/** The main goods went out on 4 December; its invoice carries the gift to follow. */
const invoicedWithGiftOwed = async (): Promise<Sb> => {
  const sb = harness();
  expect(await raise(sb)).toMatchObject({ ok: true, status: 'invoiced' });
  return sb;
};
const cancelFirst = (sb: Sb) => Object.assign(invoicesOf(sb)[0]!, { status: 'CANCELLED', updated_at: '2026-12-10T08:00:00Z' });
const sendTheGift = (sb: Sb, over: Row = {}) => {
  (sb.tables.delivery_orders as Row[]).push(giftDo(over));
  (sb.tables.delivery_order_items as Row[]).push(giftDoLine());
};

describe('the goods the order charges for have arrived and a free pillow is still owed', () => {
  test('one invoice, dated the day they arrived: the goods at their price, the pillow at RM 0 as to follow, the order untouched', async () => {
    const sb = harness();
    expect(await waiting(sb)).toEqual([{ docNo: SO, deliveredOn: '2026-12-04', deliveredSen: 300_000, leftToPerson: null }]);
    expect(await sweepDeliveredInvoices(sb, '2026-12-21', NO_LIMIT)).toMatchObject({ waiting: 1, failed: 0, invoiced: [expect.stringMatching(/^HC-SI-/)] });

    expect(invoicesOf(sb)).toHaveLength(1);
    const si = invoicesOf(sb)[0]!;
    expect(si).toMatchObject({ company_id: CO, status: 'SENT', so_doc_no: SO, invoice_date: '2026-12-04', total_sen: 300_000, line_count: 2 });
    const [main, follow] = linesOf(sb, si.id);
    expect(main).toMatchObject({ do_item_id: 'di-main', so_item_id: null, line_total_sen: 300_000, to_follow: false, line_no: 0 });
    expect(follow).toMatchObject({
      company_id: CO, do_item_id: null, so_item_id: 'so-gift', item_code: 'PILLOW-L', item_group: 'accessory', description: 'Latex pillow', qty: 2,
      unit_price_sen: 0, line_total_sen: 0, unit_cost_sen: 3_500, line_cost_sen: 7_000, to_follow: true, notes: 'To follow', line_no: 1,
    });

    const je = (sb.tables.journal_entries as Row[]).find((j) => j.source_type === 'SI')!;
    expect(je).toMatchObject({ entry_date: '2026-12-04', source_doc_no: si.invoice_number });
    const booked = (sb.tables.journal_entry_lines as Row[]).filter((l) => l.journal_entry_id === je.id && (l.debit_sen || l.credit_sen)).map((l) => [l.account_code, l.debit_sen, l.credit_sen]);
    expect(booked).toEqual([['300-0000', 300_000, 0], ['500-0001', 0, 300_000]]);
    expect((sb.tables.mfg_sales_orders as Row[])[0]!.status).toBe('READY_TO_SHIP');
  });

  test('a second run raises nothing beside it, and the pillow\'s order line can still be changed', async () => {
    const sb = await invoicedWithGiftOwed();
    expect(await raise(sb)).toEqual({ ok: true, status: 'already_invoiced' });
    expect(await waiting(sb)).toEqual([]);
    expect(invoicesOf(sb)).toHaveLength(1);
    const read = await readSoLineFreeze(sb, SO);
    if (!read.ok) throw new Error('not read');
    expect(soLineFrozen(read.freeze, 'so-main')).toBe(true);
    expect(soLineFrozen(read.freeze, 'so-gift')).toBe(false);
  });

  test('the pillow can still be converted to a delivery order: the picker counts what was delivered, not what was invoiced', async () => {
    const sb = await invoicedWithGiftOwed();
    const toDeliver = async () => {
      embedDeliveryStatus(sb);
      return [...(await soDeliverableRemaining(sb, [SO])).values()].map((l) => [l.soItemId, l.remaining]);
    };
    expect(await toDeliver()).toEqual([['so-main', 0], ['so-gift', 2]]);
    expect(soCanRaiseDo(String((sb.tables.mfg_sales_orders as Row[])[0]!.status), false)).toBe(true);
    sendTheGift(sb);
    expect(await toDeliver()).toEqual([['so-main', 0], ['so-gift', 0]]);
  });

  test('the pillow\'s own delivery later raises no invoice and waits for none; the invoice stays as it was', async () => {
    const sb = await invoicedWithGiftOwed();
    const before = JSON.stringify([invoicesOf(sb), linesOf(sb, invoicesOf(sb)[0]!.id)]);
    sendTheGift(sb, { status: 'DELIVERED', customer_delivered_date: '2026-12-17' });
    (sb.tables.mfg_sales_orders as Row[])[0]!.status = 'DELIVERED';
    expect(await raise(sb)).toEqual({ ok: true, status: 'already_invoiced' });
    expect(await waiting(sb)).toEqual([]);
    const toInvoice = await doLineRemaining(sb, ['do-1', 'do-2'], 'invoiceable');
    const returnable = await doLineRemaining(sb, ['do-2'], 'delivered');
    if (!toInvoice.ok || !returnable.ok) throw new Error('not read');
    expect(Object.fromEntries([...toInvoice.lines.values()].map((l) => [l.doItemId, l.remaining]))).toEqual({ 'di-main': 0, 'di-gift': 0 });
    expect(returnable.lines.get('di-gift')).toMatchObject({ remaining: 2 });
    expect(JSON.stringify([invoicesOf(sb), linesOf(sb, invoicesOf(sb)[0]!.id)])).toBe(before);
    expect(await createSalesInvoiceFromDoLines(sb, {
      companyId: CO, docPrefix: 'HC-', picks: [{ doItemId: 'di-gift', qty: 2 }], toFollow: [], asDraft: false, createdBy: 'u-1', actor: null,
    })).toMatchObject({ ok: false, status: 409, body: { error: 'over_remaining' } });
  });

  test('once that invoice is cancelled the order is left to a person, delivering the pillow included, and the pillow can go on the next one', async () => {
    const sb = await invoicedWithGiftOwed();
    cancelFirst(sb);
    sendTheGift(sb, { status: 'DELIVERED', customer_delivered_date: '2026-12-17' });
    expect(await syncStatus(sb)).toBe('DELIVERED');
    expect(await waiting(sb)).toEqual([expect.objectContaining({ docNo: SO, leftToPerson: 'invoice_cancelled' })]);
    expect(await daily(sb)).toMatchObject({ waiting: 0, invoiced: [] });
    expect(await invoiceDeliveredOrders(sb, CO, 'u-9', NO_LIMIT)).toMatchObject({ invoiced: [], skipped: [{ docNo: SO, why: 'invoice_cancelled' }] });
    expect(invoicesOf(sb)).toHaveLength(1);
    const rem = await doLineRemaining(sb, ['do-2'], 'invoiceable');
    if (!rem.ok) throw new Error('not read');
    expect(rem.lines.get('di-gift')).toMatchObject({ remaining: 2 });
  });

  test('delivered again after that, on the same delivery order or on a new one, the goods get a new invoice', async () => {
    const again = { status: 'DELIVERED', delivered_at: '2026-12-18T05:00:00Z', customer_delivered_date: '2026-12-18' };
    const same = await invoicedWithGiftOwed();
    cancelFirst(same);
    Object.assign((same.tables.delivery_orders as Row[])[0]!, again);
    expect(await syncStatus(same)).toBe('READY_TO_SHIP');
    const anew = await invoicedWithGiftOwed();
    cancelFirst(anew);
    (anew.tables.delivery_orders as Row[])[0]!.status = 'CANCELLED';
    expect(await waiting(anew)).toEqual([]);
    (anew.tables.delivery_orders as Row[]).push(doRow('do-9', again));
    (anew.tables.delivery_order_items as Row[]).push(doLine('di-again', 'do-9', 'so-main'));
    expect(await daily(anew)).toMatchObject({ waiting: 1, failed: 0 });
    for (const sb of [same, anew]) {
      expect(invoicesOf(sb).map((s) => [s.status, s.invoice_date, s.total_sen])).toEqual([['CANCELLED', '2026-12-04', 300_000], ['SENT', '2026-12-18', 300_000]]);
      expect(linesOf(sb, invoicesOf(sb)[1]!.id).map((l) => l.to_follow)).toEqual([false, true]);
    }
  });

  test('a pillow sent after an older invoice that never listed it gets an invoice of its own at RM 0, dated the day it arrived, that books nothing (「补开」)', async () => {
    const sb = harness({
      order: { status: 'DELIVERED' },
      dos: [doRow('do-1', { status: 'DELIVERED' }), giftDo({ status: 'DELIVERED', customer_delivered_date: '2026-12-17' })],
      doLines: [doLine('di-main', 'do-1', 'so-main'), giftDoLine()],
      invoices: [{ id: 'si-1', company_id: CO, invoice_number: 'HC-SI-2612-001', so_doc_no: SO, status: 'SENT', total_sen: 300_000, paid_sen: 0, invoice_date: '2026-12-04' }],
      siItems: [{ id: 'sii-1', company_id: CO, sales_invoice_id: 'si-1', do_item_id: 'di-main', so_item_id: null, qty: 1, line_total_sen: 300_000, to_follow: false }],
    });
    const left = async () => { const r = await doLineRemaining(sb, ['do-2'], 'invoiceable'); return r.ok ? r.lines.get('di-gift')!.remaining : r.reason; };
    expect(await left()).toBe(2);
    expect(await waiting(sb)).toEqual([{ docNo: SO, deliveredOn: '2026-12-17', deliveredSen: 0, leftToPerson: null }]);
    expect(await daily(sb)).toMatchObject({ waiting: 1, failed: 0, invoiced: [expect.stringMatching(/^HC-SI-/)] });

    const si = invoicesOf(sb)[1]!;
    expect(si).toMatchObject({ status: 'SENT', so_doc_no: SO, invoice_date: '2026-12-17', total_sen: 0, line_count: 1 });
    expect(linesOf(sb, si.id)).toEqual([expect.objectContaining({ do_item_id: 'di-gift', qty: 2, line_total_sen: 0, to_follow: false })]);
    expect(sb.tables.journal_entries).toEqual([]);
    expect(await left()).toBe(0);
    expect(await waiting(sb)).toEqual([]);
    expect(await raise(sb)).toEqual({ ok: true, status: 'already_invoiced' });
  });

  test('the gift the invoice lists to follow: its delivery needs none, shows that invoice, and keeps what it delivered beyond it to invoice', async () => {
    const sb = await invoicedWithGiftOwed();
    sendTheGift(sb, { status: 'DELIVERED', customer_delivered_date: '2026-12-17' });
    const left = async () => { const r = await doLineRemaining(sb, ['do-2'], 'invoiceable'); return r.ok ? r.lines.get('di-gift')!.remaining : r.reason; };
    expect(await left()).toBe(0);
    expect(await raise(sb)).toEqual({ ok: true, status: 'already_invoiced' });
    (sb.tables.delivery_order_items as Row[]).find((l) => l.id === 'di-gift')!.qty = 3;
    expect(await left()).toBe(1);
    expect(await raise(sb)).toMatchObject({ ok: true, status: 'invoiced', lines: 1 });
    expect(linesOf(sb, invoicesOf(sb)[1]!.id)).toEqual([expect.objectContaining({ do_item_id: 'di-gift', qty: 1, line_total_sen: 0 })]);
  });

  test('a free mattress is waited for: no invoice until it is there too', async () => {
    const sb = harness({ soLines: [soLine('so-main'), gift({ item_group: 'mattress', item_code: 'MAT-S', qty: 1 })] });
    expect(await raise(sb)).toEqual({ ok: true, status: 'not_all_delivered' });
    expect(await waiting(sb)).toEqual([]);
    sendTheGift(sb, { driver_id: 'drv-1' });
    Object.assign((sb.tables.delivery_order_items as Row[])[1]!, { item_group: 'mattress', item_code: 'MAT-S', qty: 1 });
    expect(await raise(sb)).toMatchObject({ ok: true, status: 'invoiced', lines: 2 });
    expect(invoicesOf(sb)[0]).toMatchObject({ invoice_date: '2026-12-04', total_sen: 300_000 });
    expect(linesOf(sb, invoicesOf(sb)[0]!.id).map((l) => l.to_follow)).toEqual([false, false]);
  });
});

describe('a delivery is marked delivered while something is still owed', () => {
  const synced = async (o: Parameters<typeof harness>[0]) => {
    const sb = harness(o);
    return { sb, status: await syncStatus(sb) };
  };
  const delivered = { status: 'DELIVERED', customer_delivered_date: '2026-12-05' };

  test('only the pillow: the invoice is raised there and then, and the order goes on waiting for the pillow', async () => {
    for (const from of ['READY_TO_SHIP', 'SHIPPED']) {
      const { sb, status } = await synced({ order: { status: from }, dos: [doRow('do-1', delivered)] });
      expect(status).toBe('READY_TO_SHIP');
      expect(invoicesOf(sb)).toEqual([expect.objectContaining({ status: 'SENT', total_sen: 300_000, invoice_date: '2026-12-05', created_by: 'st-9' })]);
    }
  });

  test('goods it charges for: no invoice yet', async () => {
    const { sb, status } = await synced({ soLines: [soLine('so-main'), soLine('so-bed', { item_group: 'bedframe', item_code: 'BED-Q' }), gift()], dos: [doRow('do-1', delivered)] });
    expect(status).toBe('READY_TO_SHIP');
    expect(invoicesOf(sb)).toHaveLength(0);
  });

  test('nothing is marked delivered: no invoice from here, the daily run looks again', async () => {
    const { sb } = await synced({ dos: [doRow('do-1')] });
    expect(invoicesOf(sb)).toHaveLength(0);
    expect((await waiting(sb)).map((o) => o.docNo)).toEqual([SO]);
  });

  test('goods it charges for are on a delivery still to come: the order turns delivered, the invoice waits for their day', async () => {
    const { sb, status } = await synced({
      order: { total_revenue_sen: 400_000, local_total_sen: 400_000 },
      soLines: [soLine('so-main'), soLine('so-bed', { item_group: 'mattress', item_code: 'MAT-S', unit_price_sen: 100_000, total_sen: 100_000 })],
      dos: [doRow('do-1', { customer_delivery_date: '2999-01-01' }), doRow('do-2', { ...delivered, local_total_sen: 100_000 })],
      doLines: [doLine('di-main', 'do-1', 'so-main'), doLine('di-bed', 'do-2', 'so-bed', { item_code: 'MAT-S', unit_price_sen: 100_000 })],
    });
    expect(status).toBe('DELIVERED');
    expect(await daily(sb)).toMatchObject({ waiting: 0, invoiced: [] });
    expect(invoicesOf(sb)).toHaveLength(0);
    (sb.tables.delivery_orders as Row[])[0]!.customer_delivery_date = '2026-12-12';
    expect(await daily(sb)).toMatchObject({ waiting: 1, failed: 0 });
    expect(invoicesOf(sb)).toEqual([expect.objectContaining({ total_sen: 400_000, invoice_date: '2026-12-12' })]);
  });

  test('the delivery charges another amount than the order, or an invoice is being drafted: the order turns delivered and a person invoices it', async () => {
    const only = { soLines: [soLine('so-main')], dos: [doRow('do-1', delivered)] };
    const dearer = await synced({ ...only, order: { total_revenue_sen: 310_000, local_total_sen: 310_000 } });
    expect(dearer.status).toBe('DELIVERED');
    expect(invoicesOf(dearer.sb)).toHaveLength(0);
    expect(await waiting(dearer.sb)).toEqual([expect.objectContaining({ docNo: SO, leftToPerson: 'delivery_price_differs_from_order' })]);
    const drafted = await synced({ ...only, invoices: [{ id: 'si-0', company_id: CO, invoice_number: 'HC-SI-2612-001', so_doc_no: SO, status: 'DRAFT', total_sen: 300_000, paid_sen: 0 }] });
    expect(drafted.status).toBe('DELIVERED');
    expect(await waiting(drafted.sb)).toEqual([expect.objectContaining({ docNo: SO, leftToPerson: 'invoice_drafted' })]);
    expect(await invoiceDeliveredOrders(drafted.sb, CO, 'u-9', NO_LIMIT)).toMatchObject({ invoiced: [], skipped: [{ docNo: SO, why: 'invoice_drafted' }] });
    expect(invoicesOf(drafted.sb)).toHaveLength(1);
  });

  test('nothing is owed: the order is delivered and invoiced as before', async () => {
    const { sb, status } = await synced({ soLines: [soLine('so-main')], dos: [doRow('do-1', delivered)] });
    expect(status).toBe('DELIVERED');
    expect(invoicesOf(sb)).toHaveLength(1);
    expect(linesOf(sb, invoicesOf(sb)[0]!.id)).toHaveLength(1);
  });
});

describe('has it arrived', () => {
  test('a local delivery: its day has passed with a driver, or on its crew; marked delivered needs neither', async () => {
    const only = (over: Row, crew: Row[] = []) => harness({ dos: [doRow('do-1', over)], crew });
    expect(await raise(only({ driver_id: null }))).toEqual({ ok: true, status: 'nothing_to_invoice' });
    expect(await raise(only({ driver_id: null }, [{ do_id: 'do-1', company_id: CO, driver_1_name: 'Ali' }]))).toMatchObject({ status: 'invoiced' });
    expect(await raise(only({ driver_id: null, status: 'DELIVERED' }))).toMatchObject({ status: 'invoiced' });
    expect(await raise(only({ driver_id: null, customer_delivered_date: '2026-12-05' }))).toMatchObject({ status: 'invoiced' });
    expect(await raise(only({ do_date: '2999-01-01' }))).toEqual({ ok: true, status: 'nothing_to_invoice' });
  });

  test('a delivery order opened before the day the delivery is planned for: the invoice waits for that day and carries it', async () => {
    const sb = harness({ dos: [doRow('do-1', { customer_delivery_date: '2999-01-01' })] });
    expect(await raise(sb)).toEqual({ ok: true, status: 'nothing_to_invoice' });
    expect(await daily(sb)).toMatchObject({ waiting: 0, invoiced: [] });
    (sb.tables.delivery_orders as Row[])[0]!.customer_delivery_date = '2026-12-06';
    expect(await daily(sb)).toMatchObject({ waiting: 1, failed: 0 });
    expect(invoicesOf(sb)).toEqual([expect.objectContaining({ invoice_date: '2026-12-06', total_sen: 300_000 })]);
  });

  test('East Malaysia and Singapore: only once it is marked, whatever its date and driver say', async () => {
    for (const order of [{ customer_state: 'Sabah' }, { customer_state: null, customer_country: 'Singapore' }]) {
      expect(await raise(harness({ order }))).toEqual({ ok: true, status: 'nothing_to_invoice' });
      const marked = harness({ order, dos: [doRow('do-1', { customer_delivered_date: '2026-12-12' })] });
      expect(await raise(marked)).toMatchObject({ status: 'invoiced' });
      expect(invoicesOf(marked)[0]).toMatchObject({ invoice_date: '2026-12-12' });
    }
  });

  test('one delivery marked turns the order delivered, not the other: that one still needs its own mark, or a driver and its day, and Finance sees it waiting', async () => {
    const other = (order: Row, over: Row) => harness({
      order: { status: 'DELIVERED', total_revenue_sen: 400_000, local_total_sen: 400_000, ...order },
      soLines: [soLine('so-main'), soLine('so-two', { item_code: 'MAT-S', unit_price_sen: 100_000, total_sen: 100_000 })],
      dos: [doRow('do-1', { customer_delivery_date: '2026-12-18', ...over }), doRow('do-2', { status: 'DELIVERED', customer_delivered_date: '2026-12-16', local_total_sen: 100_000 })],
      doLines: [doLine('di-main', 'do-1', 'so-main'), doLine('di-two', 'do-2', 'so-two', { item_code: 'MAT-S', unit_price_sen: 100_000 })],
    });
    for (const [order, over] of [[{ customer_state: 'Sabah' }, {}], [{}, { driver_id: null }]] as const) {
      expect(await waiting(other(order, { ...over, customer_delivery_date: '2999-01-01' }))).toEqual([]);
      const sb = other(order, over);
      expect(await daily(sb)).toMatchObject({ waiting: 1, invoiced: [], failed: 0 });
      expect(await waiting(sb)).toEqual([expect.objectContaining({ docNo: SO, deliveredSen: 400_000, leftToPerson: 'delivery_not_marked' })]);
      Object.assign((sb.tables.delivery_orders as Row[])[0]!, { status: 'DELIVERED', customer_delivered_date: '2026-12-20' });
      expect(await daily(sb)).toMatchObject({ waiting: 1, failed: 0 });
      expect(invoicesOf(sb)).toEqual([expect.objectContaining({ total_sen: 400_000, invoice_date: '2026-12-20' })]);
    }
    expect(await raise(other({}, {}))).toMatchObject({ status: 'invoiced', lines: 2 });
    const noneMarked = other({}, { driver_id: null });
    Object.assign((noneMarked.tables.delivery_orders as Row[])[1]!, { status: 'LOADED', customer_delivered_date: null });
    expect(await raise(noneMarked)).toMatchObject({ status: 'invoiced', lines: 2 });
  });

  test('a delivery of free pillows alone, or of a charge nobody carries, needs no driver', async () => {
    const both = harness({
      order: { status: 'SHIPPED', total_revenue_sen: 315_000, local_total_sen: 315_000 },
      soLines: [soLine('so-main'), gift(), soLine('so-fee', { item_code: 'SVC-DELIVERY', item_group: 'service', description: 'Delivery', total_sen: 15_000 })],
      dos: [doRow('do-1'), giftDo(), doRow('do-3', { do_date: '2026-12-10', driver_id: null, local_total_sen: 15_000 })],
      doLines: [doLine('di-main', 'do-1', 'so-main'), giftDoLine(), doLine('di-fee', 'do-3', 'so-fee', { item_code: 'SVC-DELIVERY', item_group: 'service', unit_price_sen: 15_000 })],
    });
    expect(await raise(both)).toMatchObject({ status: 'invoiced', lines: 3 });
    expect(invoicesOf(both)[0]).toMatchObject({ total_sen: 315_000, invoice_date: '2026-12-10' });
    expect(linesOf(both, invoicesOf(both)[0]!.id).some((l) => l.to_follow)).toBe(false);
  });
});

describe('anything charged that has no invoice yet is billed', () => {
  const paper = (id: string, over: Row = {}): Row => ({ id, company_id: CO, invoice_number: `HC-SI-2612-9${id.slice(-1)}`, so_doc_no: SO, status: 'SENT', total_sen: 0, paid_sen: 0, ...over });

  test('the pillow was invoiced first, at RM 0: the goods still get theirs, and so they do when that invoice was cancelled', async () => {
    const pillowFirst = (over: Row = {}) => harness({
      order: { status: 'SHIPPED' }, dos: [doRow('do-1'), giftDo()], doLines: [doLine('di-main', 'do-1', 'so-main'), giftDoLine()],
      invoices: [paper('si-0', over)], siItems: [{ id: 'sii-0', company_id: CO, sales_invoice_id: 'si-0', do_item_id: 'di-gift', so_item_id: null, qty: 2, line_total_sen: 0, to_follow: false }],
    });
    const undone = pillowFirst({ status: 'CANCELLED', updated_at: '2026-12-18T08:00:00Z' });
    expect(await raise(undone)).toMatchObject({ status: 'invoiced', lines: 2 });
    expect(invoicesOf(undone)[1]).toMatchObject({ total_sen: 300_000, invoice_date: '2026-12-04' });
    const sb = pillowFirst();
    expect(await waiting(sb)).toEqual([{ docNo: SO, deliveredOn: '2026-12-04', deliveredSen: 300_000, leftToPerson: null }]);
    expect(await sweepDeliveredInvoices(sb, '2026-12-21', NO_LIMIT)).toMatchObject({ waiting: 1, failed: 0, invoiced: [expect.any(String)] });
    const raised = invoicesOf(sb)[1]!;
    expect(raised).toMatchObject({ total_sen: 300_000, invoice_date: '2026-12-04', line_count: 1 });
    expect(await waiting(sb)).toEqual([]);
  });

  test('a delivery charge the first invoice missed gets one of its own, for its own amount', async () => {
    const missed = (over: Row = {}) => harness({
      order: { status: 'DELIVERED', total_revenue_sen: 315_000, local_total_sen: 315_000, ...over },
      soLines: [soLine('so-main'), soLine('so-fee', { item_code: 'SVC-DELIVERY', item_group: 'service', description: 'Delivery', unit_price_sen: 15_000, total_sen: 15_000 })],
      dos: [doRow('do-1'), doRow('do-3', { do_date: '2026-12-10', local_total_sen: 15_000 })],
      doLines: [doLine('di-main', 'do-1', 'so-main'), doLine('di-fee', 'do-3', 'so-fee', { item_code: 'SVC-DELIVERY', item_group: 'service', description: 'Delivery', unit_price_sen: 15_000 })],
      invoices: [paper('si-1', { total_sen: 300_000 })],
      siItems: [{ id: 'sii-1', company_id: CO, sales_invoice_id: 'si-1', do_item_id: 'di-main', so_item_id: null, qty: 1, line_total_sen: 300_000, to_follow: false }],
    });
    const sb = missed();
    expect(await waiting(sb)).toEqual([{ docNo: SO, deliveredOn: '2026-12-10', deliveredSen: 15_000, leftToPerson: null }]);
    expect(await raise(sb)).toMatchObject({ status: 'invoiced', lines: 1 });
    expect(invoicesOf(sb)[1]).toMatchObject({ total_sen: 15_000, invoice_date: '2026-12-10' });

    const repriced = missed({ total_revenue_sen: 305_000, local_total_sen: 305_000 });
    expect(await raise(repriced)).toEqual({ ok: true, status: 'delivery_price_differs_from_order' });
    expect(await waiting(repriced)).toEqual([expect.objectContaining({ docNo: SO, leftToPerson: 'delivery_price_differs_from_order' })]);
    expect(await sweepDeliveredInvoices(repriced, '2026-12-21', NO_LIMIT)).toMatchObject({ waiting: 1, invoiced: [], failed: 0 });
  });

  test('not what AutoCount delivered, not what was delivered before the books start, not another company\'s', async () => {
    const theirs = harness({
      order: { status: 'DELIVERED' }, dos: [doRow('do-1', { migrated_no_stock: true, status: 'DELIVERED' }), giftDo()], doLines: [doLine('di-main', 'do-1', 'so-main'), giftDoLine()],
      invoices: [paper('si-0')], siItems: [{ id: 'sii-0', company_id: CO, sales_invoice_id: 'si-0', do_item_id: 'di-gift', so_item_id: null, qty: 2, line_total_sen: 0, to_follow: false }],
    });
    expect(await raise(theirs)).toEqual({ ok: true, status: 'already_invoiced' });
    expect(await waiting(theirs)).toEqual([]);

    const early = harness({ dos: [doRow('do-1', { do_date: '2026-08-20' })] });
    expect(await raise(early)).toEqual({ ok: true, status: 'before_books' });
    expect(await waiting(early)).toEqual([]);

    const feeSince = harness({
      order: { status: 'DELIVERED', total_revenue_sen: 315_000, local_total_sen: 315_000 },
      soLines: [soLine('so-main'), soLine('so-fee', { item_code: 'SVC-DELIVERY', item_group: 'service', unit_price_sen: 15_000, total_sen: 15_000 })],
      dos: [doRow('do-1', { do_date: '2026-08-20', status: 'DELIVERED', migrated_no_stock: true }), doRow('do-3', { do_date: '2026-12-10', local_total_sen: 15_000 })],
      doLines: [doLine('di-main', 'do-1', 'so-main'), doLine('di-fee', 'do-3', 'so-fee', { item_code: 'SVC-DELIVERY', item_group: 'service', unit_price_sen: 15_000 })],
    });
    expect(await raise(feeSince)).toMatchObject({ status: 'invoiced', lines: 1 });
    expect(invoicesOf(feeSince)[0]).toMatchObject({ total_sen: 15_000, invoice_date: '2026-12-10' });

    const elsewhere = harness({ invoices: [paper('si-0', { company_id: 2, total_sen: 300_000 })] });
    expect(await raise(elsewhere)).toMatchObject({ status: 'invoiced' });
    expect(await autoFinalInvoiceForOrder(harness(), { docNo: SO, companyId: 2, actorId: null })).toMatchObject({ ok: true, status: 'switched_off' });
  });

  test('no RM 0 invoice for goods billed on another order\'s invoice, or sent again at RM 0 after a return; their gift gets one', async () => {
    const billedOn = (soDocNo: string, more: Parameters<typeof harness>[0]) => harness({
      order: { status: 'DELIVERED' }, invoices: [paper('si-1', { so_doc_no: soDocNo, total_sen: 300_000 })],
      siItems: [{ id: 'sii-1', company_id: CO, sales_invoice_id: 'si-1', do_item_id: 'di-main', so_item_id: null, qty: 1, line_total_sen: 300_000, to_follow: false }], ...more,
    });
    const merged = billedOn('HC-SO-2612-777', { dos: [doRow('do-1'), giftDo()], doLines: [doLine('di-main', 'do-1', 'so-main'), giftDoLine()] });
    const replaced = billedOn(SO, {
      soLines: [soLine('so-main')], dos: [doRow('do-1'), doRow('do-2', { do_date: '2026-12-17', local_total_sen: 0 })],
      doLines: [doLine('di-main', 'do-1', 'so-main'), doLine('di-again', 'do-2', 'so-main', { unit_price_sen: 0 })],
      returns: [{ id: 'dr-1', company_id: CO, status: 'RECEIVED' }], returnLines: [{ id: 'dri-1', company_id: CO, delivery_return_id: 'dr-1', do_item_id: 'di-main', qty_returned: 1 }],
    });
    expect(await raise(replaced)).toEqual({ ok: true, status: 'already_invoiced' });
    expect(await waiting(replaced)).toEqual([]);
    expect(invoicesOf(replaced)).toHaveLength(1);
    expect(await raise(merged)).toMatchObject({ ok: true, status: 'invoiced', lines: 1 });
    expect(invoicesOf(merged)[1]).toMatchObject({ so_doc_no: SO, total_sen: 0 });
    expect(linesOf(merged, invoicesOf(merged)[1]!.id).map((l) => l.do_item_id)).toEqual(['di-gift']);
  });

  test('goods sent again for ones that came back: charged once those are credited, not before, and not when AutoCount sold them', async () => {
    const sentAgain = (o: Parameters<typeof harness>[0]) => harness({
      order: { status: 'DELIVERED' }, soLines: [soLine('so-main')], dos: [doRow('do-1'), doRow('do-2', { do_date: '2026-12-17' })],
      doLines: [doLine('di-main', 'do-1', 'so-main'), doLine('di-again', 'do-2', 'so-main')],
      invoices: [paper('si-1', { total_sen: 300_000 })],
      siItems: [{ id: 'sii-1', company_id: CO, sales_invoice_id: 'si-1', do_item_id: 'di-main', so_item_id: null, qty: 1, line_total_sen: 300_000, to_follow: false }],
      returns: [{ id: 'dr-1', company_id: CO, status: 'RECEIVED' }], returnLines: [{ id: 'dri-1', company_id: CO, delivery_return_id: 'dr-1', do_item_id: 'di-main', qty_returned: 1 }], ...o,
    });
    const credited = (status: string, amount_sen: number, over: Parameters<typeof harness>[0] = {}) => sentAgain({
      notes: [{ id: 'cn-1', company_id: CO, status, so_doc_no: SO, delivery_return_id: 'dr-1' }], noteLines: [{ id: 'cnl-1', company_id: CO, note_id: 'cn-1', delivery_return_item_id: 'dri-1', qty: 1, amount_sen }], ...over,
    });
    for (const sb of [sentAgain({}), credited('DRAFT', 300_000), credited('CANCELLED', 300_000)]) {
      expect(await raise(sb)).toEqual({ ok: true, status: 'already_invoiced' });
      expect(await waiting(sb)).toEqual([]);
    }
    const inFull = credited('POSTED', 300_000);
    expect(await daily(inFull)).toMatchObject({ waiting: 1, failed: 0 });
    expect(invoicesOf(inFull)[1]).toMatchObject({ total_sen: 300_000, invoice_date: '2026-12-17', line_count: 1 });
    expect(await waiting(inFull)).toEqual([]);
    const asked = [expect.objectContaining({ docNo: SO, leftToPerson: 'delivery_price_differs_from_order' })];
    expect(await waiting(credited('POSTED', 280_000))).toEqual(asked);
    const freeOfCharge = { dos: [doRow('do-1'), doRow('do-2', { do_date: '2026-12-17', local_total_sen: 0 })], doLines: [doLine('di-main', 'do-1', 'so-main'), doLine('di-again', 'do-2', 'so-main', { unit_price_sen: 0 })] };
    expect(await waiting(sentAgain(freeOfCharge))).toEqual([]);
    expect(await waiting(credited('POSTED', 300_000, freeOfCharge))).toEqual(asked);
    const soldByAutoCount = sentAgain({ dos: [doRow('do-1', { do_date: '2026-08-20', status: 'DELIVERED', migrated_no_stock: true }), doRow('do-2', { do_date: '2026-12-17' })], invoices: [], siItems: [] });
    expect(await raise(soldByAutoCount)).toEqual({ ok: true, status: 'before_books' });
  });

  test('two mattresses invoiced, one credited for good, the other exchanged without a credit note: closing the order does not bill the replacement', async () => {
    const sb = harness({
      order: { status: 'CLOSED', total_revenue_sen: 600_000, local_total_sen: 600_000 }, soLines: [soLine('so-main', { qty: 2, total_sen: 600_000 })],
      dos: [doRow('do-1', { local_total_sen: 600_000 }), doRow('do-2', { do_date: '2026-12-17' })],
      doLines: [doLine('di-main', 'do-1', 'so-main', { qty: 2 }), doLine('di-again', 'do-2', 'so-main')],
      invoices: [paper('si-1', { total_sen: 600_000 })],
      siItems: [{ id: 'sii-1', company_id: CO, sales_invoice_id: 'si-1', do_item_id: 'di-main', so_item_id: null, qty: 2, line_total_sen: 600_000, to_follow: false }],
      returns: [{ id: 'dr-1', company_id: CO, status: 'RECEIVED' }, { id: 'dr-2', company_id: CO, status: 'RECEIVED' }],
      returnLines: ['1', '2'].map((n) => ({ id: `dri-${n}`, company_id: CO, delivery_return_id: `dr-${n}`, do_item_id: 'di-main', qty_returned: 1 })),
      notes: [{ id: 'cn-1', company_id: CO, status: 'POSTED', so_doc_no: SO, delivery_return_id: 'dr-1' }],
      noteLines: [{ id: 'cnl-1', company_id: CO, note_id: 'cn-1', delivery_return_item_id: 'dri-1', qty: 1, amount_sen: 300_000 }],
    });
    expect(await daily(sb)).toMatchObject({ waiting: 1, invoiced: [], failed: 0 });
    expect(await waiting(sb)).toEqual([expect.objectContaining({ docNo: SO, leftToPerson: 'delivery_price_differs_from_order' })]);
  });

  test('a cancelled invoice typed without its delivery holds the order for a person, until the goods are marked delivered after it; a delivered date still to come is no such mark', async () => {
    const typed = (over: Row, do_item_id: string | null = null) => harness({
      dos: [doRow('do-1', over)], invoices: [paper('si-0', { status: 'CANCELLED', total_sen: 300_000, updated_at: '2026-12-10T08:00:00Z' })],
      siItems: [{ id: 'sii-0', company_id: CO, sales_invoice_id: 'si-0', do_item_id, so_item_id: null, qty: 1, line_total_sen: 300_000, to_follow: false }],
    });
    const sb = typed({});
    expect(await raise(sb)).toEqual({ ok: true, status: 'invoice_cancelled' });
    expect(await waiting(sb)).toEqual([expect.objectContaining({ docNo: SO, leftToPerson: 'invoice_cancelled' })]);
    expect(await raise(typed({ status: 'DELIVERED', delivered_at: '2026-12-12T03:00:00Z' }))).toMatchObject({ status: 'invoiced' });
    expect(await raise(typed({ customer_delivered_date: '2099-01-05' }))).toEqual({ ok: true, status: 'invoice_cancelled' });
    expect(await raise(typed({}, 'di-of-a-cancelled-delivery'))).toMatchObject({ status: 'invoiced' });
  });

  test('a read that fails raises nothing', async () => {
    const sb = harness();
    const failing = new Proxy(sb, { get: (t, k) => (k === 'from'
      ? (table: string) => (table === 'mfg_sales_order_items' ? failedRead() : t.from(table))
      : Reflect.get(t, k)) });
    const failedRead = () => { const q: Record<string, unknown> = {}; for (const m of ['select', 'eq', 'filter', 'in', 'order', 'range']) q[m] = () => q; q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: 'timeout' } }).then(ok); return q; };
    expect(await autoFinalInvoiceForOrder(failing, { docNo: SO, companyId: CO, actorId: null })).toEqual({ ok: false, status: 'read_failed', reason: 'order lines: timeout' });
    expect(await deliveredUninvoiced(failing, CO)).toEqual({ ok: false, reason: 'order lines: timeout' });
    expect(invoicesOf(sb)).toHaveLength(0);
  });
});
