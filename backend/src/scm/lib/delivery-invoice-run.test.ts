import { beforeEach, describe, expect, it, vi } from 'vitest';

const loadDeliveryInvoiceFlow = vi.fn();
vi.mock('./delivery-invoice-settings', async (orig) => ({ ...(await orig<Record<string, unknown>>()), loadDeliveryInvoiceFlow: (...a: unknown[]) => loadDeliveryInvoiceFlow(...a) }));
const doLineRemaining = vi.fn();
vi.mock('./do-line-remaining', () => ({ doLineRemaining: (...a: unknown[]) => doLineRemaining(...a) }));
const createSalesInvoiceFromDoLines = vi.fn();
vi.mock('./si-from-do', () => ({ createSalesInvoiceFromDoLines: (...a: unknown[]) => createSalesInvoiceFromDoLines(...a) }));
vi.mock('./doc-no', () => ({ companyCodeById: async () => '2990' }));

import { holdStateOf, runDeliveryInvoiceForDo, runDeliveryInvoiceForOrder, sweepDeliveryInvoices } from './delivery-invoice-run';
import { SCM_SYSTEM_STAFF_ID } from './staffCompanyScope';

type Q = { table: string; filters: Array<[string, string, unknown]> };

function fakeSb(rows: Record<string, unknown>, failing: string | null = null) {
  const queries: Q[] = [];
  return {
    queries,
    from(table: string) {
      const q: Q = { table, filters: [] };
      queries.push(q);
      const b: Record<string, unknown> = {};
      const keep = (name: string) => (...args: unknown[]) => { if (['eq', 'neq', 'in', 'gte'].includes(name)) q.filters.push([name, String(args[0]), args[1]]); return b; };
      for (const m of ['select', 'eq', 'neq', 'in', 'gte', 'order', 'limit', 'range']) b[m] = keep(m);
      const answer = () => (table === failing ? { data: null, error: { message: 'timeout' } } : { data: rows[table] ?? null, error: null });
      b.maybeSingle = async () => { const a = answer(); return { ...a, data: Array.isArray(a.data) ? a.data[0] ?? null : a.data }; };
      b.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(answer()).then(res, rej);
      return b;
    },
  };
}

const ON = { ok: true, settings: { enabled: true, fromDate: '2026-12-15' } };
const order = (over: Record<string, unknown> = {}) => ({
  mfg_sales_orders: { doc_no: '2990-SO-2612-001' },
  mfg_sales_order_items: [
    { id: 'so-a', item_group: 'sofa', qty: 1, total_sen: 100000, cancelled: false },
    { id: 'so-gift', item_group: 'accessory', qty: 1, total_sen: 0, cancelled: false },
  ],
  delivery_orders: [
    { id: 'do-1', status: 'DELIVERED', delivered_at: '2026-12-18T03:00:00Z', customer_delivered_date: '2026-12-18', pod_r2_key: 'p/1.jpg', pod_photo_keys: ['p/1.jpg'] },
  ],
  delivery_order_items: [{ id: 'di-a', delivery_order_id: 'do-1', so_item_id: 'so-a', qty: 1 }],
  delivery_return_items: [],
  delivery_issues: [],
  sales_invoices: [],
  sales_invoice_items: [],
  ...over,
});
const remaining = (lines: Array<{ doItemId: string; deliveryOrderId: string; remaining: number; cancelledInvoiceIds?: string[] }>) =>
  ({ ok: true, lines: new Map(lines.map((l) => [l.doItemId, { cancelledInvoiceIds: [], invoiced: 0, ...l }])) });

beforeEach(() => {
  vi.clearAllMocks();
  loadDeliveryInvoiceFlow.mockResolvedValue(ON);
  doLineRemaining.mockResolvedValue(remaining([{ doItemId: 'di-a', deliveryOrderId: 'do-1', remaining: 1 }]));
  createSalesInvoiceFromDoLines.mockResolvedValue({ ok: true, status: 201, body: { id: 'si-1', invoiceNumber: '2990-SI-2612-010', revenue: { posted: true, status: 'posted' } } });
});

describe('holdStateOf', () => {
  it('holds while any Problem is unsettled, and reads the latest settling', () => {
    expect(holdStateOf([{ delivery_order_id: 'd', holds_invoice: true, resolution: null, resolved_at: null }]))
      .toEqual({ openHold: true, settledBy: null, settledDay: null });
    expect(holdStateOf([
      { delivery_order_id: 'd', holds_invoice: true, resolution: 'counted', resolved_at: '2026-12-18T01:00:00Z' },
      { delivery_order_id: 'd', holds_invoice: true, resolution: 'case_closed', resolved_at: '2026-12-21T17:00:00Z' },
      { delivery_order_id: 'd', holds_invoice: false, resolution: null, resolved_at: null },
    ])).toEqual({ openHold: false, settledBy: 'case_closed', settledDay: '2026-12-22' });
  });
});

describe('runDeliveryInvoiceForOrder', () => {
  it('does nothing while the switch is off', async () => {
    loadDeliveryInvoiceFlow.mockResolvedValue({ ok: true, settings: { enabled: false, fromDate: null } });
    const sb = fakeSb(order());
    expect(await runDeliveryInvoiceForOrder(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null })).toEqual({ ok: true, status: 'flow_off' });
    expect(sb.queries).toHaveLength(0);
  });

  it('invoices the order when its last priced line is delivered with a photo; the RM 0 gift does not hold it and is on the invoice as to follow', async () => {
    const sb = fakeSb(order());
    const r = await runDeliveryInvoiceForOrder(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null });
    expect(r).toEqual({ ok: true, status: 'invoiced', invoiceNumber: '2990-SI-2612-010', invoiceDate: '2026-12-18', doIds: ['do-1'], lines: 2, revenue: 'posted' });
    expect(createSalesInvoiceFromDoLines).toHaveBeenCalledWith(sb, expect.objectContaining({
      companyId: 2, picks: [{ doItemId: 'di-a', qty: 1 }], toFollow: [{ soItemId: 'so-gift', qty: 1 }], asDraft: false, createdBy: SCM_SYSTEM_STAFF_ID, invoiceDate: '2026-12-18',
    }));
    for (const q of sb.queries) expect(q.filters).toContainEqual(['eq', 'company_id', 2]);
    expect(sb.queries.map((q) => q.table)).not.toContain('entity_audit_log');
  });

  it('waits while a delivery has no photo', async () => {
    const sb = fakeSb(order({ delivery_orders: [{ id: 'do-1', status: 'DELIVERED', delivered_at: '2026-12-18T03:00:00Z', customer_delivered_date: '2026-12-18', pod_r2_key: null, pod_photo_keys: [] }] }));
    expect(await runDeliveryInvoiceForOrder(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null })).toEqual({ ok: true, status: 'nothing_new' });
    expect(createSalesInvoiceFromDoLines).not.toHaveBeenCalled();
  });

  it('holds an order whose driver pressed Problem until Operation settles it', async () => {
    const sb = fakeSb(order({ delivery_issues: [{ delivery_order_id: 'do-1', holds_invoice: true, resolution: null, resolved_at: null }] }));
    expect(await runDeliveryInvoiceForOrder(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null })).toEqual({ ok: true, status: 'held' });
    expect(createSalesInvoiceFromDoLines).not.toHaveBeenCalled();
  });

  it('dates a delivery settled by its service case on the day the case was completed', async () => {
    const sb = fakeSb(order({
      delivery_orders: [{ id: 'do-1', status: 'DELIVERED', delivered_at: '2026-12-18T03:00:00Z', customer_delivered_date: '2026-12-18', pod_r2_key: null, pod_photo_keys: null }],
      delivery_issues: [{ delivery_order_id: 'do-1', holds_invoice: true, resolution: 'case_closed', resolved_at: '2026-12-23T02:00:00Z' }],
    }));
    const r = await runDeliveryInvoiceForOrder(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null });
    expect(r).toMatchObject({ ok: true, status: 'invoiced', invoiceDate: '2026-12-23' });
  });

  it('leaves an order delivered before the start day alone', async () => {
    const sb = fakeSb(order({ delivery_orders: [{ id: 'do-1', status: 'DELIVERED', delivered_at: '2026-12-10T03:00:00Z', customer_delivered_date: '2026-12-10', pod_r2_key: 'p/1.jpg', pod_photo_keys: ['p/1.jpg'] }] }));
    expect(await runDeliveryInvoiceForOrder(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null })).toEqual({ ok: true, status: 'flow_off' });
  });

  it('waits for the rest of the order', async () => {
    const sb = fakeSb(order({ mfg_sales_order_items: [{ id: 'so-a', qty: 1, total_sen: 100000, cancelled: false }, { id: 'so-b', qty: 2, total_sen: 50000, cancelled: false }] }));
    expect(await runDeliveryInvoiceForOrder(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null })).toEqual({ ok: true, status: 'not_all_delivered' });
  });

  it('does not raise a second, RM 0 invoice for a gift sent after the order was invoiced', async () => {
    const sb = fakeSb(order({
      delivery_orders: [
        { id: 'do-1', status: 'DELIVERED', delivered_at: '2026-12-18T03:00:00Z', customer_delivered_date: '2026-12-18', pod_r2_key: 'p/1.jpg', pod_photo_keys: ['p/1.jpg'] },
        { id: 'do-2', status: 'DELIVERED', delivered_at: '2026-12-19T03:00:00Z', customer_delivered_date: '2026-12-19', pod_r2_key: 'p/2.jpg', pod_photo_keys: ['p/2.jpg'] },
      ],
      delivery_order_items: [
        { id: 'di-a', delivery_order_id: 'do-1', so_item_id: 'so-a', qty: 1 },
        { id: 'di-g', delivery_order_id: 'do-2', so_item_id: 'so-gift', qty: 1 },
      ],
      sales_invoices: [{ status: 'POSTED' }],
    }));
    doLineRemaining.mockResolvedValue(remaining([{ doItemId: 'di-g', deliveryOrderId: 'do-2', remaining: 1 }]));
    expect(await runDeliveryInvoiceForOrder(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null })).toEqual({ ok: true, status: 'free_only' });
    expect(createSalesInvoiceFromDoLines).not.toHaveBeenCalled();
  });

  it('lists as to follow only what no invoice carries: not a gift delivered with the goods, nor one an earlier invoice lists', async () => {
    const withGift = fakeSb(order({
      delivery_order_items: [
        { id: 'di-a', delivery_order_id: 'do-1', so_item_id: 'so-a', qty: 1 },
        { id: 'di-g', delivery_order_id: 'do-1', so_item_id: 'so-gift', qty: 1 },
      ],
    }));
    doLineRemaining.mockResolvedValue(remaining([
      { doItemId: 'di-a', deliveryOrderId: 'do-1', remaining: 1 }, { doItemId: 'di-g', deliveryOrderId: 'do-1', remaining: 1 },
    ]));
    expect(await runDeliveryInvoiceForOrder(withGift, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null })).toMatchObject({ status: 'invoiced', lines: 2 });
    expect(createSalesInvoiceFromDoLines).toHaveBeenLastCalledWith(withGift, expect.objectContaining({ toFollow: [] }));

    const listedBefore = fakeSb(order({
      sales_invoices: [{ id: 'si-1', status: 'SENT' }],
      sales_invoice_items: [{ so_item_id: 'so-gift', sales_invoice_id: 'si-1', qty: 1 }],
    }));
    doLineRemaining.mockResolvedValue(remaining([{ doItemId: 'di-a', deliveryOrderId: 'do-1', remaining: 1 }]));
    expect(await runDeliveryInvoiceForOrder(listedBefore, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null })).toMatchObject({ status: 'invoiced', lines: 1 });
    expect(createSalesInvoiceFromDoLines).toHaveBeenLastCalledWith(listedBefore, expect.objectContaining({ toFollow: [] }));
  });

  it('waits for a free mattress, which is no small gift (owner 2026-12-21)', async () => {
    const sb = fakeSb(order({ mfg_sales_order_items: [
      { id: 'so-a', item_group: 'sofa', qty: 1, total_sen: 100000, cancelled: false }, { id: 'so-m', item_group: 'mattress', qty: 1, total_sen: 0, cancelled: false },
    ] }));
    expect(await runDeliveryInvoiceForOrder(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null })).toEqual({ ok: true, status: 'not_all_delivered' });
  });

  it('says why when the invoice is refused', async () => {
    createSalesInvoiceFromDoLines.mockResolvedValue({ ok: false, status: 409, body: { error: 'month_locked' } });
    const sb = fakeSb(order());
    expect(await runDeliveryInvoiceForOrder(sb, { docNo: '2990-SO-2612-001', companyId: 2, actorId: null })).toEqual({ ok: false, status: 'refused', reason: 'month_locked' });
  });
});

describe('an invoice of the order was cancelled', () => {
  const ORDER = { docNo: '2990-SO-2612-001', companyId: 2, actorId: null };
  const cancelledAt = (at: string, updatedAt = at) => ({
    sales_invoices: [{ id: 'si-9', status: 'CANCELLED', updated_at: updatedAt }],
    entity_audit_log: [{ entity_id: 'si-9', created_at: at }],
  });
  const delivered = (id: string, day: string) => ({
    id, status: 'DELIVERED', delivered_at: `${day}T03:00:00Z`, customer_delivered_date: day, pod_r2_key: `p/${id}.jpg`, pod_photo_keys: [`p/${id}.jpg`],
  });
  beforeEach(() => {
    doLineRemaining.mockResolvedValue(remaining([{ doItemId: 'di-a', deliveryOrderId: 'do-1', remaining: 1, cancelledInvoiceIds: ['si-9'] }]));
  });

  it('is not raised again by the next run: Finance bills the goods', async () => {
    const sb = fakeSb(order(cancelledAt('2026-12-18T09:00:00Z')));
    expect(await runDeliveryInvoiceForOrder(sb, ORDER)).toEqual({ ok: true, status: 'invoice_cancelled' });
    expect(createSalesInvoiceFromDoLines).not.toHaveBeenCalled();
    for (const q of sb.queries) expect(q.filters).toContainEqual(['eq', 'company_id', 2]);
    expect(sb.queries.find((q) => q.table === 'entity_audit_log')!.filters).toEqual([
      ['eq', 'entity_type', 'SALES_INVOICE'], ['eq', 'action', 'CANCEL'], ['eq', 'company_id', 2], ['in', 'entity_id', ['si-9']],
    ]);
  });

  it('is raised once the delivery was undone and delivered again, whatever touched the invoice since', async () => {
    const sb = fakeSb(order({ delivery_orders: [delivered('do-1', '2026-12-20')], ...cancelledAt('2026-12-19T09:00:00Z', '2026-12-25T00:00:00Z') }));
    expect(await runDeliveryInvoiceForOrder(sb, ORDER)).toMatchObject({ ok: true, status: 'invoiced', invoiceDate: '2026-12-20' });
  });

  it('counts the last of several cancels', async () => {
    const sb = fakeSb(order({
      delivery_orders: [delivered('do-1', '2026-12-20')], sales_invoices: cancelledAt('2026-12-21T09:00:00Z').sales_invoices,
      entity_audit_log: [{ entity_id: 'si-9', created_at: '2026-12-21T09:00:00Z' }, { entity_id: 'si-9', created_at: '2026-12-19T09:00:00Z' }],
    }));
    expect(await runDeliveryInvoiceForOrder(sb, ORDER)).toEqual({ ok: true, status: 'invoice_cancelled' });
  });

  it('goes by the invoice itself when its cancel is not in the history', async () => {
    const after = fakeSb(order({ ...cancelledAt('2026-12-18T09:00:00Z'), entity_audit_log: [] }));
    expect(await runDeliveryInvoiceForOrder(after, ORDER)).toEqual({ ok: true, status: 'invoice_cancelled' });
    const before = fakeSb(order({ ...cancelledAt('2026-12-17T09:00:00Z'), entity_audit_log: [] }));
    expect(await runDeliveryInvoiceForOrder(before, ORDER)).toMatchObject({ ok: true, status: 'invoiced' });
  });

  it('is raised when Operation settled the delivery\'s Problem after the cancel', async () => {
    const settled = { delivery_issues: [{ delivery_order_id: 'do-1', holds_invoice: true, resolution: 'counted', resolved_at: '2026-12-19T02:00:00Z' }] };
    const sb = fakeSb(order({ ...settled, ...cancelledAt('2026-12-18T09:00:00Z') }));
    expect(await runDeliveryInvoiceForOrder(sb, ORDER)).toMatchObject({ ok: true, status: 'invoiced' });
  });

  it('a new delivery with a priced line raises one invoice for both', async () => {
    doLineRemaining.mockResolvedValue(remaining([
      { doItemId: 'di-a', deliveryOrderId: 'do-1', remaining: 1, cancelledInvoiceIds: ['si-9'] },
      { doItemId: 'di-b', deliveryOrderId: 'do-2', remaining: 1 },
    ]));
    const sb = fakeSb(order({
      mfg_sales_order_items: [{ id: 'so-a', qty: 1, total_sen: 100000, cancelled: false }, { id: 'so-b', qty: 1, total_sen: 50000, cancelled: false }],
      delivery_orders: [delivered('do-1', '2026-12-18'), delivered('do-2', '2026-12-20')],
      delivery_order_items: [{ id: 'di-a', delivery_order_id: 'do-1', so_item_id: 'so-a', qty: 1 }, { id: 'di-b', delivery_order_id: 'do-2', so_item_id: 'so-b', qty: 1 }],
      ...cancelledAt('2026-12-19T09:00:00Z'),
    }));
    expect(await runDeliveryInvoiceForOrder(sb, ORDER)).toMatchObject({ ok: true, status: 'invoiced', doIds: ['do-1', 'do-2'], lines: 2, invoiceDate: '2026-12-20' });
  });

  it('a free gift delivered later does not bring it back', async () => {
    doLineRemaining.mockResolvedValue(remaining([
      { doItemId: 'di-a', deliveryOrderId: 'do-1', remaining: 1, cancelledInvoiceIds: ['si-9'] },
      { doItemId: 'di-g', deliveryOrderId: 'do-2', remaining: 1 },
    ]));
    const sb = fakeSb(order({
      delivery_orders: [delivered('do-1', '2026-12-18'), delivered('do-2', '2026-12-20')],
      delivery_order_items: [{ id: 'di-a', delivery_order_id: 'do-1', so_item_id: 'so-a', qty: 1 }, { id: 'di-g', delivery_order_id: 'do-2', so_item_id: 'so-gift', qty: 1 }],
      ...cancelledAt('2026-12-19T09:00:00Z'),
    }));
    expect(await runDeliveryInvoiceForOrder(sb, ORDER)).toEqual({ ok: true, status: 'invoice_cancelled' });
    expect(createSalesInvoiceFromDoLines).not.toHaveBeenCalled();
  });

  it('raises nothing when the cancel cannot be read or the invoice is not the company\'s', async () => {
    const unread = fakeSb(order(cancelledAt('2026-12-18T09:00:00Z')), 'entity_audit_log');
    expect(await runDeliveryInvoiceForOrder(unread, ORDER)).toEqual({ ok: false, status: 'read_failed', reason: 'cancelled invoices: timeout' });
    const elsewhere = fakeSb(order({ sales_invoices: [], entity_audit_log: [] }));
    expect(await runDeliveryInvoiceForOrder(elsewhere, ORDER)).toMatchObject({ ok: false, status: 'read_failed' });
    expect(createSalesInvoiceFromDoLines).not.toHaveBeenCalled();
  });
});

describe('runDeliveryInvoiceForDo', () => {
  it('runs the order the delivery belongs to, in the delivery\'s own company', async () => {
    const base = order();
    const sb = fakeSb({ ...base, delivery_orders: (base.delivery_orders as Array<Record<string, unknown>>).map((d) => ({ ...d, so_doc_no: '2990-SO-2612-001', company_id: 2 })) });
    const r = await runDeliveryInvoiceForDo(sb, 'do-1', null);
    expect(r).toMatchObject({ ok: true, status: 'invoiced' });
    expect(sb.queries.filter((q) => q.table !== 'delivery_orders' || !q.filters.some(([op, col]) => op === 'eq' && col === 'id'))
      .every((q) => q.filters.some(([op, col, v]) => op === 'eq' && col === 'company_id' && v === 2))).toBe(true);
  });

  it('a delivery that cannot be read raises nothing and is logged', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const b: Record<string, unknown> = {};
    b.select = () => b;
    b.eq = () => b;
    b.maybeSingle = async () => ({ data: null, error: { message: 'timeout' } });
    const sb = { from: () => b };
    expect(await runDeliveryInvoiceForDo(sb as unknown as Parameters<typeof runDeliveryInvoiceForDo>[0], 'do-1', null)).toBeNull();
    expect(createSalesInvoiceFromDoLines).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe('sweepDeliveryInvoices', () => {
  it('runs only companies whose start day has come, once per order', async () => {
    const sb = fakeSb({
      ...order(),
      acc_company_settings: [
        { company_id: 2, delivery_invoice_flow_enabled: true, delivery_invoice_flow_from: '2026-12-15' },
        { company_id: 3, delivery_invoice_flow_enabled: true, delivery_invoice_flow_from: '2027-01-01' },
      ],
      delivery_orders: [
        { id: 'do-1', so_doc_no: '2990-SO-2612-001', status: 'DELIVERED', delivered_at: '2026-12-18T03:00:00Z', customer_delivered_date: '2026-12-18', pod_r2_key: 'p/1.jpg', pod_photo_keys: ['p/1.jpg'] },
      ],
    });
    const out = await sweepDeliveryInvoices(sb, '2026-12-20');
    expect(out).toEqual({ companies: 1, orders: 1, invoiced: ['2990-SI-2612-010'], failed: 0 });
  });
});
