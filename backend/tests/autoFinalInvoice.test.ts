/* The final invoice at delivery (owner 2026-09-12; docs/bugs/0830). Pinned:
     • the switch off: a delivered order is not invoiced;
     • the switch on: one sales invoice off every delivered line not yet
       billed — SENT, {co}-SI-YYMM-NNN, the order and delivery on it, the
       lines linked to the delivery lines, the revenue posted Dr AR (party
       the order's customer) / Cr each product group's sales account, the
       CREATE audit row naming the automation;
     • a second run finds the invoice and raises nothing beside it (what a
       free gift still owed, or a missed line, changes: finalInvoiceGifts.test.ts);
     • a line already billed by hand is left out; an order whose deliveries
       are all billed, or still drafts, raises nothing;
     • the picker route still converts through the same core;
     • the invoice carries the day the goods it charges for were delivered, not
       the day it is raised nor the day a free gift followed, and with no user
       to name it is the system's (owner 2026-12-21);
     • the list leaves out AutoCount's own deliveries and what was delivered
       before the books start; the daily catch-up invoices the rest, and
       leaves an order whose invoice a person cancelled alone.
   Same fake-PostgREST harness as tests/depositInvoices.test.ts. */

import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { autoFinalInvoiceForOrder, deliveredUninvoiced, invoiceDeliveredOrders, sweepDeliveredInvoices } from '../src/scm/lib/auto-final-invoice';
import { deliveryBookDay } from '../src/scm/lib/delivery-arrival';
import { createSalesInvoiceFromDoLines } from '../src/scm/lib/si-from-do';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/lib/staffCompanyScope';

const CO = 2;
const NO_LIMIT = { stopAt: Infinity, orders: Infinity };
const SO = '2990-SO-2609-001';
const acct = (code: string, name: string, type: string, over: Row = {}): Row => ({
  company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, is_active: true, special_type: null, ...over,
});
const CHART: Row[] = [
  acct('300-0000', 'ACCOUNT RECEIVEABLE', 'ASSET', { special_type: 'SDC' }),
  acct('500-0001', 'SALES OF BEDDING', 'INCOME'),
  acct('500-0003', 'SALES OF SOFA', 'INCOME'),
  acct('509-0000', 'DEPOSIT PAY BY CUSTOMER', 'INCOME'),
];
const ON = { company_id: CO, deposit_invoice_enabled: true, deposit_invoice_from: '2026-09-01' };
const yymm = (): string => { const d = new Date(Date.now() + 8 * 3600_000); return `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, '0')}`; };

const doLine = (id: string, over: Row = {}): Row => ({
  id, company_id: CO, delivery_order_id: 'do-1', item_code: 'SOFA-3S', item_group: 'sofa', description: '3-seater', description2: null, uom: 'UNIT',
  qty: 1, unit_price_sen: 200_000, unit_cost_sen: 100_000, discount_sen: 0, variants: null, line_delivery_date: null,
  gap_inches: null, divan_height_inches: null, divan_price_sen: 0, leg_height_inches: null, leg_price_sen: 0,
  custom_specials: null, line_suffix: null, special_order_price_sen: 0, line_no: 1, created_at: '2026-09-10T01:00:00Z', ...over,
});

function harness(opts: { settings?: Row[]; orderOver?: Row; doStatus?: string; doOver?: Row; extraDos?: Row[]; extraLines?: Row[]; invoices?: Row[]; siItems?: Row[] } = {}) {
  const sb = fakeSb({
    accounts: CHART.map((r) => ({ ...r })),
    companies: [{ id: CO, code: '2990', name: '2990' }],
    acc_account_roles: [],
    acc_company_settings: (opts.settings ?? []).map((r) => ({ ...r })),
    acc_item_group_accounts: [
      { company_id: CO, group_code: 'SOFA', sales_account: '500-0003', purchase_account: '601-0003' },
      { company_id: CO, group_code: 'MATTRESS', sales_account: '500-0001', purchase_account: '601-0001' },
    ],
    mfg_sales_orders: [{
      doc_no: SO, company_id: CO, status: 'DELIVERED', debtor_code: null, debtor_name: 'Larding Chen', customer_id: 'cust-larding', total_revenue_sen: 300_000, local_total_sen: 300_000, ...opts.orderOver,
    }],
    delivery_orders: [
      {
        id: 'do-1', company_id: CO, so_doc_no: SO, do_number: '2990-DO-2609-001', status: opts.doStatus ?? 'DELIVERED',
        debtor_code: null, debtor_name: 'Larding Chen', customer_delivery_date: '2026-09-10', phone: '0123456789', migrated_no_stock: false,
        salesperson_id: 'st-1', currency: 'MYR', do_date: '2026-09-10', delivered_at: '2026-08-20T03:15:00Z', customer_delivered_date: null, local_total_sen: 300_000, ...opts.doOver,
      },
      ...(opts.extraDos ?? []),
    ],
    delivery_order_items: [
      doLine('doi-1'),
      doLine('doi-2', { item_code: 'MAT-Q', item_group: 'mattress', description: 'Queen mattress', qty: 2, unit_price_sen: 50_000, unit_cost_sen: 20_000, line_no: 2 }),
      ...(opts.extraLines ?? []),
    ],
    sales_invoices: (opts.invoices ?? []).map((r) => ({ ...r })),
    sales_invoice_items: (opts.siItems ?? []).map((r) => ({ ...r })),
    sales_invoice_payments: [],
    mfg_sales_order_payments: [],
    journal_entries: [], journal_entry_lines: [],
    entity_audit_log: [],
  }, {}, [], ['journal_entry_lines']);
  return sb;
}
const sis = (sb: ReturnType<typeof harness>) => sb.tables.sales_invoices as Row[];
const jes = (sb: ReturnType<typeof harness>) => sb.tables.journal_entries as Row[];
const linesOf = (sb: ReturnType<typeof harness>, jeNo: string) => {
  const je = jes(sb).find((j) => j.je_no === jeNo)!;
  return (sb.tables.journal_entry_lines as Row[]).filter((l) => l.journal_entry_id === je.id)
    .map((l) => ({ code: l.account_code, dr: Number(l.debit_sen), cr: Number(l.credit_sen), party: l.party_code ?? null }));
};

describe('the final invoice at delivery', () => {
  test('the switch off: a delivered order is not invoiced', async () => {
    const sb = harness();
    expect(await autoFinalInvoiceForOrder(sb, { docNo: SO, companyId: CO, actorId: 'u-1' })).toEqual({ ok: true, status: 'switched_off' });
    expect(sis(sb)).toHaveLength(0);
    expect(await autoFinalInvoiceForOrder(sb, { docNo: SO, companyId: null, actorId: 'u-1' })).toEqual({ ok: true, status: 'no_company' });
  });

  test('the switch on: one SENT invoice off both delivered lines, revenue Dr AR (the customer) / Cr per group, the audit row names the automation', async () => {
    const sb = harness({ settings: [ON] });
    const r = await autoFinalInvoiceForOrder(sb, { docNo: SO, companyId: CO, actorId: 'u-1' });
    expect(r).toEqual({ ok: true, status: 'invoiced', invoiceNumber: `2990-SI-${yymm()}-001`, revenue: 'posted', lines: 2 });
    expect(sis(sb)).toHaveLength(1);
    const si = sis(sb)[0]!;
    expect(si).toMatchObject({
      company_id: CO, status: 'SENT', so_doc_no: SO, delivery_order_id: 'do-1', debtor_name: 'Larding Chen', created_by: 'u-1',
      total_sen: 300_000, subtotal_sen: 300_000, line_count: 2, mattress_sofa_sen: 300_000,
    });
    const items = (sb.tables.sales_invoice_items as Row[]).map((i) => [i.do_item_id, i.item_group, i.qty, i.line_total_sen, i.company_id]);
    expect(items).toEqual([['doi-1', 'sofa', 1, 200_000, CO], ['doi-2', 'mattress', 2, 100_000, CO]]);
    const je = jes(sb).find((j) => j.source_type === 'SI')!;
    expect(je).toMatchObject({ source_doc_no: si.invoice_number, company_id: CO });
    expect(linesOf(sb, String(je.je_no))).toEqual([
      { code: '300-0000', dr: 300_000, cr: 0, party: 'cust-larding' },
      { code: '500-0003', dr: 0, cr: 200_000, party: null },
      { code: '500-0001', dr: 0, cr: 100_000, party: null },
    ]);
    const audit = (sb.tables.entity_audit_log as Row[]).find((a) => a.action === 'CREATE');
    expect(audit).toMatchObject({ entity_type: 'SALES_INVOICE', entity_id: si.id });
    expect(String(audit?.note)).toContain('Auto: final invoice at delivery');
  });

  test('a second run finds the invoice and raises nothing beside it; one a person cancelled is not raised again, by the hook or the button', async () => {
    const sb = harness({ settings: [ON] });
    await autoFinalInvoiceForOrder(sb, { docNo: SO, companyId: CO, actorId: 'u-1' });
    expect(await autoFinalInvoiceForOrder(sb, { docNo: SO, companyId: CO, actorId: 'u-1' })).toEqual({ ok: true, status: 'already_invoiced' });
    expect(sis(sb)).toHaveLength(1);
    Object.assign(sis(sb)[0]!, { status: 'CANCELLED', updated_at: '2026-09-02T02:00:00Z' });
    expect(await autoFinalInvoiceForOrder(sb, { docNo: SO, companyId: CO, actorId: 'u-1' })).toEqual({ ok: true, status: 'invoice_cancelled' });
    expect(await invoiceDeliveredOrders(sb, CO, 'u-9', NO_LIMIT)).toEqual({ ok: true, invoiced: [], skipped: [{ docNo: SO, why: 'invoice_cancelled' }], left: 0 });
    expect(sis(sb)).toHaveLength(1);
  });

  test('a line already billed by hand is left out; nothing to bill, or deliveries still drafts, raise nothing', async () => {
    /* doi-1 was invoiced by the picker earlier (a live invoice on ANOTHER
       order's paperwork would block; here the earlier invoice is on no order
       so only the line's remaining is in play). */
    const partial = harness({
      settings: [ON],
      invoices: [{ id: 'si-0', company_id: CO, invoice_number: '2990-SI-2608-001', so_doc_no: null, status: 'SENT', total_sen: 200_000, paid_sen: 0 }],
      siItems: [{ id: 'sii-0', sales_invoice_id: 'si-0', do_item_id: 'doi-1', qty: 1, line_total_sen: 200_000 }],
    });
    const r = await autoFinalInvoiceForOrder(partial, { docNo: SO, companyId: CO, actorId: 'u-1' });
    expect(r).toMatchObject({ ok: true, status: 'invoiced', lines: 1 });
    const raised = sis(partial).find((s) => s.so_doc_no === SO)!;
    expect(raised.total_sen).toBe(100_000);
    expect((partial.tables.sales_invoice_items as Row[]).filter((i) => i.sales_invoice_id === raised.id).map((i) => i.do_item_id)).toEqual(['doi-2']);

    const billed = harness({
      settings: [ON],
      invoices: [{ id: 'si-0', company_id: CO, invoice_number: '2990-SI-2608-001', so_doc_no: null, status: 'SENT', total_sen: 300_000, paid_sen: 0 }],
      siItems: [
        { id: 'sii-0', sales_invoice_id: 'si-0', do_item_id: 'doi-1', qty: 1, line_total_sen: 200_000 },
        { id: 'sii-1', sales_invoice_id: 'si-0', do_item_id: 'doi-2', qty: 2, line_total_sen: 100_000 },
      ],
    });
    expect(await autoFinalInvoiceForOrder(billed, { docNo: SO, companyId: CO, actorId: 'u-1' })).toEqual({ ok: true, status: 'already_invoiced' });

    const draft = harness({ settings: [ON], doStatus: 'DRAFT' });
    expect(await autoFinalInvoiceForOrder(draft, { docNo: SO, companyId: CO, actorId: 'u-1' })).toEqual({ ok: true, status: 'nothing_to_invoice' });
    expect(sis(draft)).toHaveLength(0);
  });

  test('the backlog: a delivered order with no invoice is invoiced on the day its goods left; an invoiced one is not in it; the switch off skips (docs/bugs/0832)', async () => {
    const sb = harness({ settings: [ON] });
    const backlog = await deliveredUninvoiced(sb, CO);
    expect(backlog).toEqual({ ok: true, orders: [{ docNo: SO, deliveredOn: '2026-08-20', deliveredSen: 300_000, leftToPerson: null }] });
    const r = await invoiceDeliveredOrders(sb, CO, 'u-9', NO_LIMIT);
    expect(r).toEqual({ ok: true, invoiced: [`2990-SI-${yymm()}-001`], skipped: [], left: 0 });
    expect(sis(sb)[0]).toMatchObject({ invoice_date: '2026-08-20', created_by: 'u-9', status: 'SENT' });
    expect(jes(sb).find((j) => j.source_type === 'SI')).toMatchObject({ entry_date: '2026-08-20' });
    expect(await deliveredUninvoiced(sb, CO)).toEqual({ ok: true, orders: [] });
    expect(await invoiceDeliveredOrders(sb, CO, 'u-9', NO_LIMIT)).toEqual({ ok: true, invoiced: [], skipped: [], left: 0 });
    const off = harness();
    expect(await invoiceDeliveredOrders(off, CO, 'u-9', NO_LIMIT)).toEqual({ ok: true, invoiced: [], skipped: [{ docNo: SO, why: 'switched_off' }], left: 0 });
    expect(sis(off)).toHaveLength(0);
  });

  test('the day a delivery counts on: marked delivered, else the later of its date and the promised one, never a day to come (owner 2026-12-21)', () => {
    const day = (over: Partial<Parameters<typeof deliveryBookDay>[0]>) =>
      deliveryBookDay({ do_date: null, customer_delivery_date: null, delivered_at: null, customer_delivered_date: null, ...over }, '2026-12-21');
    expect(day({ do_date: '2026-11-01', customer_delivery_date: '2026-11-02', delivered_at: '2026-11-09T17:30:00Z', customer_delivered_date: '2026-11-08' })).toBe('2026-11-08');
    expect(day({ do_date: '2026-11-01', customer_delivery_date: '2026-11-02', delivered_at: '2026-11-09T17:30:00Z' })).toBe('2026-11-10');
    expect(day({ do_date: '2026-11-01', customer_delivery_date: '2026-11-20' })).toBe('2026-11-20');
    expect(day({ do_date: '2026-11-25', customer_delivery_date: '2026-11-20' })).toBe('2026-11-25');
    expect(day({ do_date: '2026-11-25', customer_delivery_date: '2027-01-05' })).toBe('2026-12-21');
    expect(day({})).toBeNull();
  });

  test('the automatic invoice carries the delivery day whenever it is raised, and is the system\'s when no user raised it', async () => {
    const sb = harness({ settings: [ON], doOver: { delivered_at: '2026-10-08T17:30:00Z' } });
    expect(await autoFinalInvoiceForOrder(sb, { docNo: SO, companyId: CO, actorId: null })).toMatchObject({ ok: true, status: 'invoiced' });
    expect(sis(sb)[0]).toMatchObject({ invoice_date: '2026-10-09', created_by: SCM_SYSTEM_STAFF_ID });
    expect(jes(sb).find((j) => j.source_type === 'SI')).toMatchObject({ entry_date: '2026-10-09' });
  });

  test('two deliveries: the invoice takes the day of the last one it bills, not of one already billed', async () => {
    const second = { id: 'do-2', company_id: CO, so_doc_no: SO, do_number: '2990-DO-2610-002', status: 'DELIVERED', debtor_code: null, debtor_name: 'Larding Chen', migrated_no_stock: false,
      do_date: '2026-10-15', customer_delivery_date: '2026-10-15', delivered_at: '2026-10-16T03:00:00Z', customer_delivered_date: null, currency: 'MYR' };
    const lines = [doLine('doi-9', { delivery_order_id: 'do-2', line_no: 1 })];
    const orderOver = { total_revenue_sen: 500_000, local_total_sen: 500_000 };
    const both = harness({ settings: [ON], orderOver, doOver: { delivered_at: '2026-10-02T03:00:00Z' }, extraDos: [second], extraLines: lines });
    await autoFinalInvoiceForOrder(both, { docNo: SO, companyId: CO, actorId: 'u-1' });
    expect(sis(both)[0]).toMatchObject({ invoice_date: '2026-10-16' });
    const billed = harness({
      settings: [ON], orderOver, doOver: { delivered_at: '2026-10-02T03:00:00Z' }, extraDos: [second], extraLines: lines,
      invoices: [{ id: 'si-0', company_id: CO, invoice_number: '2990-SI-2610-001', so_doc_no: null, status: 'SENT', total_sen: 200_000, paid_sen: 0 }],
      siItems: [{ id: 'sii-0', sales_invoice_id: 'si-0', do_item_id: 'doi-9', qty: 1, line_total_sen: 200_000 }],
    });
    await autoFinalInvoiceForOrder(billed, { docNo: SO, companyId: CO, actorId: 'u-1' });
    expect(sis(billed).find((s) => s.so_doc_no === SO)).toMatchObject({ invoice_date: '2026-10-02' });
  });

  test('a free gift delivered later goes on the invoice, and the invoice keeps the day of the goods it charges for', async () => {
    const gift = { id: 'do-2', company_id: CO, so_doc_no: SO, do_number: '2990-DO-2612-002', status: 'DELIVERED', debtor_code: null, debtor_name: 'Larding Chen', migrated_no_stock: false,
      do_date: '2026-12-10', customer_delivery_date: '2026-12-10', delivered_at: null, customer_delivered_date: null, currency: 'MYR', local_total_sen: 0 };
    const sb = harness({
      settings: [ON], doOver: { delivered_at: '2026-11-14T03:00:00Z' }, extraDos: [gift],
      extraLines: [doLine('doi-9', { delivery_order_id: 'do-2', item_code: 'MP-K', item_group: 'accessory', unit_price_sen: 0, unit_cost_sen: 0, line_no: 1 })],
    });
    expect(await deliveredUninvoiced(sb, CO)).toEqual({ ok: true, orders: [{ docNo: SO, deliveredOn: '2026-11-14', deliveredSen: 300_000, leftToPerson: null }] });
    expect(await autoFinalInvoiceForOrder(sb, { docNo: SO, companyId: CO, actorId: null })).toMatchObject({ ok: true, status: 'invoiced', lines: 3 });
    expect(sis(sb)[0]).toMatchObject({ invoice_date: '2026-11-14', total_sen: 300_000, line_count: 3 });
  });

  test('goods delivered before the books start are left to AutoCount: not listed, not invoiced', async () => {
    const books = { ...ON, books_start_date: '2026-09-01' };
    const before = harness({ settings: [books] });
    expect(await deliveredUninvoiced(before, CO)).toEqual({ ok: true, orders: [] });
    expect(await autoFinalInvoiceForOrder(before, { docNo: SO, companyId: CO, actorId: 'u-1' })).toEqual({ ok: true, status: 'before_books' });
    expect(sis(before)).toHaveLength(0);
    const after = harness({ settings: [books], doOver: { delivered_at: '2026-09-01T02:00:00Z' } });
    expect(await autoFinalInvoiceForOrder(after, { docNo: SO, companyId: CO, actorId: 'u-1' })).toMatchObject({ ok: true, status: 'invoiced' });
  });

  test('the list leaves out an order AutoCount delivered, one with no delivery to bill, and puts what charges money first, each oldest delivery first', async () => {
    expect(await deliveredUninvoiced(harness({ settings: [ON], doOver: { migrated_no_stock: true } }), CO)).toEqual({ ok: true, orders: [] });
    expect(await deliveredUninvoiced(harness({ settings: [ON], doStatus: 'CANCELLED' }), CO)).toEqual({ ok: true, orders: [] });
    const sb = harness({ settings: [ON], doOver: { delivered_at: '2026-10-20T03:00:00Z' }, extraDos: [
      { id: 'do-8', company_id: CO, so_doc_no: '2990-SO-2609-008', status: 'DELIVERED', migrated_no_stock: false, do_date: '2026-10-03', customer_delivery_date: null, delivered_at: null, customer_delivered_date: null },
    ], extraLines: [doLine('doi-8', { delivery_order_id: 'do-8', unit_price_sen: 0 })] });
    (sb.tables.mfg_sales_orders as Row[]).push({ doc_no: '2990-SO-2609-008', company_id: CO, status: 'DELIVERED' });
    expect(await deliveredUninvoiced(sb, CO)).toEqual({ ok: true, orders: [
      { docNo: SO, deliveredOn: '2026-10-20', deliveredSen: 300_000, leftToPerson: null },
      { docNo: '2990-SO-2609-008', deliveredOn: '2026-10-03', deliveredSen: 0, leftToPerson: null },
    ] });
  });

  test('an order whose deliveries charge another amount than it does is listed as such; AutoCount\'s own deliveries count toward the amount', async () => {
    const listed = async (sb: ReturnType<typeof harness>) => (await deliveredUninvoiced(sb, CO) as { orders: unknown[] }).orders;
    const at = { docNo: SO, deliveredOn: '2026-08-20', deliveredSen: 300_000, leftToPerson: 'delivery_price_differs_from_order' };
    expect(await listed(harness({ settings: [ON], orderOver: { total_revenue_sen: 0, local_total_sen: 0 } }))).toEqual([at]);
    expect(await listed(harness({ settings: [ON], orderOver: { total_revenue_sen: 290_000, local_total_sen: 290_000 } }))).toEqual([at]);
    const theirs = { id: 'do-0', company_id: CO, so_doc_no: SO, status: 'DELIVERED', migrated_no_stock: true, do_date: '2026-06-01', customer_delivery_date: null, delivered_at: null, customer_delivered_date: null, local_total_sen: 200_000 };
    const theirLines = [doLine('doi-0', { delivery_order_id: 'do-0' })];
    expect(await listed(harness({ settings: [ON], orderOver: { total_revenue_sen: 500_000, local_total_sen: 500_000 }, extraDos: [theirs], extraLines: theirLines }))).toEqual([{ ...at, deliveredSen: 500_000, leftToPerson: null }]);
  });

  test('Invoice them now skips an order whose deliveries charge another amount than it does, and says why', async () => {
    const sb = harness({ settings: [ON], orderOver: { total_revenue_sen: 0, local_total_sen: 0 } });
    expect(await invoiceDeliveredOrders(sb, CO, 'u-9', NO_LIMIT)).toEqual({ ok: true, invoiced: [], skipped: [{ docNo: SO, why: 'delivery_price_differs_from_order' }], left: 0 });
    expect(sis(sb)).toHaveLength(0);
  });

  describe('the daily catch-up', () => {
    const NOW = '2026-12-21';

    test('raises the invoice a delivered order never got, as the system, on its delivery day; the next run has nothing to do', async () => {
      const sb = harness({ settings: [ON], doOver: { delivered_at: '2026-11-28T03:00:00Z' } });
      expect(await sweepDeliveredInvoices(sb, NOW, NO_LIMIT)).toEqual({ companies: 1, waiting: 1, invoiced: [`2990-SI-${yymm()}-001`], failed: 0 });
      expect(sis(sb)[0]).toMatchObject({ invoice_date: '2026-11-28', created_by: SCM_SYSTEM_STAFF_ID });
      expect(await sweepDeliveredInvoices(sb, NOW, NO_LIMIT)).toEqual({ companies: 1, waiting: 0, invoiced: [], failed: 0 });
    });

    test('leaves an order whose invoice a person cancelled, a company not on deposit invoices, and one on the delivery flow', async () => {
      const cancelled = harness({
        settings: [ON],
        invoices: [{ id: 'si-0', company_id: CO, invoice_number: '2990-SI-2610-001', so_doc_no: SO, status: 'CANCELLED', total_sen: 300_000, paid_sen: 0, updated_at: '2026-10-02T02:00:00Z' }],
        siItems: [{ id: 'sii-0', sales_invoice_id: 'si-0', do_item_id: 'doi-1', qty: 1, line_total_sen: 200_000 }, { id: 'sii-1', sales_invoice_id: 'si-0', do_item_id: 'doi-2', qty: 2, line_total_sen: 100_000 }],
      });
      expect(await sweepDeliveredInvoices(cancelled, NOW, NO_LIMIT)).toEqual({ companies: 1, waiting: 0, invoiced: [], failed: 0 });
      expect(await sweepDeliveredInvoices(harness(), NOW, NO_LIMIT)).toEqual({ companies: 0, waiting: 0, invoiced: [], failed: 0 });
      const onFlow = harness({ settings: [{ ...ON, delivery_invoice_flow_enabled: true, delivery_invoice_flow_from: '2026-12-01' }] });
      expect(await sweepDeliveredInvoices(onFlow, NOW, NO_LIMIT)).toEqual({ companies: 0, waiting: 0, invoiced: [], failed: 0 });
      expect(sis(onFlow)).toHaveLength(0);
    });

    test('leaves an order whose deliveries charge another amount than it does, until the price is put right', async () => {
      const sb = harness({ settings: [ON], orderOver: { total_revenue_sen: 0, local_total_sen: 0 } });
      expect(await sweepDeliveredInvoices(sb, NOW, NO_LIMIT)).toEqual({ companies: 1, waiting: 1, invoiced: [], failed: 0 });
      expect(sis(sb)).toHaveLength(0);
      Object.assign((sb.tables.mfg_sales_orders as Row[])[0]!, { total_revenue_sen: 300_000, local_total_sen: 300_000 });
      expect((await sweepDeliveredInvoices(sb, NOW, NO_LIMIT)).invoiced).toHaveLength(1);
      expect(sis(sb)[0]).toMatchObject({ total_sen: 300_000 });
    });

    test('starts nothing once its time is up, nor past the number it may raise: what is left waits for tomorrow', async () => {
      const sb = harness({ settings: [ON], extraDos: [2, 3].map((n) => ({
        id: `do-${n}`, company_id: CO, so_doc_no: `2990-SO-2609-00${n}`, do_number: `2990-DO-2609-00${n}`, status: 'DELIVERED', debtor_code: null, debtor_name: 'Larding Chen', migrated_no_stock: false,
        do_date: `2026-10-0${n}`, customer_delivery_date: null, delivered_at: null, customer_delivered_date: null, currency: 'MYR', local_total_sen: 200_000,
      })), extraLines: [2, 3].map((n) => doLine(`doi-${n}0`, { delivery_order_id: `do-${n}` })) });
      for (const n of [2, 3]) (sb.tables.mfg_sales_orders as Row[]).push({ doc_no: `2990-SO-2609-00${n}`, company_id: CO, status: 'DELIVERED', total_revenue_sen: 200_000, local_total_sen: 200_000 });
      expect(await sweepDeliveredInvoices(sb, NOW, { stopAt: Date.now() - 1, orders: 9 })).toEqual({ companies: 1, waiting: 3, invoiced: [], failed: 0 });
      expect(await invoiceDeliveredOrders(sb, CO, 'u-9', { stopAt: Date.now() - 1, orders: 9 })).toEqual({ ok: true, invoiced: [], skipped: [], left: 3 });
      expect(sis(sb)).toHaveLength(0);
      expect(await sweepDeliveredInvoices(sb, NOW, { stopAt: Infinity, orders: 2 })).toMatchObject({ waiting: 3, failed: 0 });
      expect(sis(sb).map((s) => s.so_doc_no)).toEqual([SO, '2990-SO-2609-002']);
      expect(await sweepDeliveredInvoices(sb, NOW, { stopAt: Infinity, orders: 2 })).toMatchObject({ waiting: 1, failed: 0 });
      expect(sis(sb).map((s) => s.so_doc_no)).toEqual([SO, '2990-SO-2609-002', '2990-SO-2609-003']);
    });

    test('an invoice raised but not in the books counts as failed, and Invoice them now names it', async () => {
      const unbound = () => { const sb = harness({ settings: [ON] }); sb.tables.acc_item_group_accounts = []; return sb; };
      expect(await sweepDeliveredInvoices(unbound(), NOW, NO_LIMIT)).toEqual({ companies: 1, waiting: 1, invoiced: [], failed: 1 });
      const r = await invoiceDeliveredOrders(unbound(), CO, 'u-9', NO_LIMIT);
      expect(r).toEqual({ ok: true, invoiced: [], skipped: [{ docNo: SO, why: expect.stringMatching(/^2990-SI-\d{4}-001 is raised but not in the books: group_unbound$/) }], left: 0 });
    });

    test('RM 0 is right for free goods only: an order that costs money, whose delivery lines lost their price, is left to a person', async () => {
      const unpriced = (sen: number) => {
        const sb = harness({ settings: [ON], orderOver: { total_revenue_sen: sen, local_total_sen: sen }, doOver: { local_total_sen: sen } });
        for (const l of sb.tables.delivery_order_items as Row[]) l.unit_price_sen = 0;
        return sb;
      };
      expect(await sweepDeliveredInvoices(unpriced(0), NOW, NO_LIMIT)).toEqual({ companies: 1, waiting: 1, invoiced: [`2990-SI-${yymm()}-001`], failed: 0 });
      const lost = unpriced(300_000);
      expect(await sweepDeliveredInvoices(lost, NOW, NO_LIMIT)).toEqual({ companies: 1, waiting: 1, invoiced: [], failed: 0 });
      expect(await invoiceDeliveredOrders(lost, CO, 'u-9', NO_LIMIT)).toMatchObject({ invoiced: [], skipped: [{ docNo: SO, why: 'delivery_price_differs_from_order' }] });
      expect(sis(lost)).toHaveLength(0);
    });
  });

  test('the picker path converts through the same core: a refused pick names its reason, a good pick raises the invoice', async () => {
    const sb = harness();
    const over = await createSalesInvoiceFromDoLines(sb, {
      companyId: CO, docPrefix: '2990-', picks: [{ doItemId: 'doi-1', qty: 5 }], toFollow: [], asDraft: false, createdBy: 'u-1', actor: { id: 7, name: 'Chew' },
    });
    expect(over).toMatchObject({ ok: false, status: 409, body: { error: 'over_remaining', doItemId: 'doi-1', remaining: 1, requested: 5 } });
    expect(sis(sb)).toHaveLength(0);
    const none = await createSalesInvoiceFromDoLines(sb, { companyId: CO, docPrefix: '2990-', picks: [], toFollow: [], asDraft: false, createdBy: 'u-1', actor: null });
    expect(none).toMatchObject({ ok: false, status: 400, body: { error: 'picks_required' } });
    const draft = await createSalesInvoiceFromDoLines(sb, {
      companyId: CO, docPrefix: '2990-', picks: [{ doItemId: 'doi-2', qty: 1 }], toFollow: [], asDraft: true, createdBy: 'u-1', actor: { id: 7, name: 'Chew' },
    });
    expect(draft).toMatchObject({ ok: true, status: 201, body: { revenue: { posted: false, status: 'draft' }, creditApplied: 0 } });
    expect(sis(sb)[0]).toMatchObject({ status: 'DRAFT', total_sen: 50_000, line_count: 1 });
    expect(jes(sb)).toHaveLength(0);
  });
});
