import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computeDoLifecycle } from '../routes/delivery-orders-mfg';
import { buildDoListRows } from './do-list-rows';
import { attachDoLines } from './do-list-lines';
import { fakeSb, type Row } from './fake-postgrest';

const { resolveListMrp, soLineReadySourcePos } = vi.hoisted(() => ({
  resolveListMrp: vi.fn(),
  soLineReadySourcePos: vi.fn(),
}));
vi.mock('./list-mrp-source', async (orig) => ({ ...(await orig<typeof import('./list-mrp-source')>()), resolveListMrp }));
vi.mock('./source-po-trace', async (orig) => ({ ...(await orig<typeof import('./source-po-trace')>()), soLineReadySourcePos }));

/* HC-0002: the list builder derives the lifecycle badge from the SI / DR rows it
   already reads for has_children, instead of calling computeDoLifecycle (which
   read both tables again). Both run over the same rows and must agree. */

function tables(): Record<string, Row[]> {
  return {
    sales_invoices: [
      { id: 'si-1', delivery_order_id: 'do-inv', invoice_number: 'SI-1', invoice_date: '2026-10-02', created_at: '2026-10-02T03:00:00Z', status: 'POSTED' },
      { id: 'si-2', delivery_order_id: 'do-ret', invoice_number: 'SI-2', invoice_date: '2026-10-01', created_at: '2026-10-01T03:00:00Z', status: 'POSTED' },
      { id: 'si-3', delivery_order_id: 'do-cx', invoice_number: 'SI-3', invoice_date: '2026-10-05', created_at: '2026-10-05T03:00:00Z', status: 'CANCELLED' },
      { id: 'si-4', delivery_order_id: 'do-tie', invoice_number: 'SI-4', invoice_date: '2026-10-03', created_at: '2026-10-03T01:00:00Z', status: 'POSTED' },
      { id: 'si-5', delivery_order_id: 'do-mixed', invoice_number: null, invoice_date: null, created_at: '2026-10-04T08:00:00Z', status: 'DRAFT' },
    ],
    delivery_returns: [
      { id: 'dr-1', delivery_order_id: 'do-ret', return_number: 'DR-1', return_date: '2026-10-03', created_at: '2026-10-03T03:00:00Z', status: 'RECEIVED' },
      { id: 'dr-2', delivery_order_id: 'do-inv', return_number: 'DR-2', return_date: '2026-10-01', created_at: '2026-10-01T02:00:00Z', status: 'CANCELLED' },
      { id: 'dr-3', delivery_order_id: 'do-tie', return_number: 'DR-3', return_date: '2026-10-03', created_at: '2026-10-03T01:00:00Z', status: 'RECEIVED' },
      { id: 'dr-4', delivery_order_id: 'do-mixed', return_number: 'DR-4', return_date: '2026-10-04T00:00:00+08:00', created_at: '2026-10-04T07:00:00Z', status: 'RECEIVED' },
      { id: 'dr-5', delivery_order_id: 'do-cx', return_number: 'DR-5', return_date: '2026-10-05', created_at: '2026-10-05T03:00:00Z', status: 'CANCELLED' },
    ],
    mfg_sales_orders: [],
    delivery_order_items: [],
  };
}

const ids = ['do-none', 'do-inv', 'do-ret', 'do-cx', 'do-tie', 'do-mixed'];
type Args = Parameters<typeof buildDoListRows>;
const ctx = { get: () => undefined } as unknown as Args[1];
const sbOf = (t: Record<string, Row[]>) => fakeSb(t) as unknown as Args[0];

describe('buildDoListRows lifecycle', () => {
  it('derives the same badge computeDoLifecycle reads', async () => {
    const old = await computeDoLifecycle(fakeSb(tables()), ids);
    const { rows } = await buildDoListRows(sbOf(tables()), ctx, ids.map((id) => ({ id })), { financeKeys: [] }, false);
    expect(Object.fromEntries(rows.map((r) => [r.id, r.lifecycle_state]))).toEqual(Object.fromEntries(old));
    expect(Object.fromEntries(old)).toEqual({
      'do-none': 'shipped', 'do-inv': 'invoiced', 'do-ret': 'returned', 'do-cx': 'shipped', 'do-tie': 'returned', 'do-mixed': 'invoiced',
    });
  });

  it('keeps has_children and the transfer-to numbers from the same reads', async () => {
    const { rows } = await buildDoListRows(sbOf(tables()), ctx, ids.map((id) => ({ id })), { financeKeys: [] }, false);
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by['do-inv']).toMatchObject({ has_children: true, invoiced_si_nos: ['SI-1'], return_nos: [] });
    expect(by['do-ret']).toMatchObject({ has_children: true, invoiced_si_nos: ['SI-2'], return_nos: ['DR-1'] });
    expect(by['do-cx']).toMatchObject({ has_children: false, invoiced_si_nos: [], return_nos: [] });
  });
});

describe('buildDoListRows would-take MRP', () => {
  const t = {
    ...tables(),
    delivery_order_items: [{ id: 'dl-1', delivery_order_id: 'do-none', item_code: 'SOFA', item_group: 'SOFA', variants: null, so_item_id: 'soi-1' }],
    mfg_sales_order_items: [{ id: 'soi-1', company_id: 1, allocated_batch_no: null, qty: 1, item_group: 'SOFA', stock_status: null }],
  };
  const c = { get: (k: string) => (k === 'companyId' ? 1 : undefined), env: {} } as unknown as Args[1];
  const meta = { asOf: '2026-12-14T06:00:00.000Z', source: 'snapshot', fallback: null, failed: false };

  beforeEach(() => {
    resolveListMrp.mockReset();
    soLineReadySourcePos.mockReset();
    resolveListMrp.mockResolvedValue({ result: { tag: 'SNAP' }, meta });
    soLineReadySourcePos.mockImplementation(async (_sb, _co, mrp: { tag: string }, items: Array<{ id: string }>) =>
      new Map(items.map((it) => [it.id, [{ po: `PO-${mrp.tag}`, qty: 1, kind: 'po' }]])));
  });

  it('puts the would-take PO of the snapshot on the row and returns the snapshot meta', async () => {
    const out = await buildDoListRows(sbOf(t), c, [{ id: 'do-none' }], { financeKeys: [] }, false);
    expect(out.rows[0]?.source_pos).toEqual(['PO-SNAP']);
    expect(out.mrp).toEqual(meta);
    expect(resolveListMrp).toHaveBeenCalledWith(expect.anything(), c, false);
  });

  it('forwards refresh=true and returns the live answer the refresh produced', async () => {
    const live = { asOf: '2026-12-14T06:40:00.000Z', source: 'live', fallback: 'refresh', failed: false };
    resolveListMrp.mockResolvedValue({ result: { tag: 'LIVE' }, meta: live });
    const out = await buildDoListRows(sbOf(t), c, [{ id: 'do-none' }], { financeKeys: [] }, true);
    expect(resolveListMrp).toHaveBeenCalledWith(expect.anything(), c, true);
    expect(out.rows[0]?.source_pos).toEqual(['PO-LIVE']);
    expect(out.mrp).toEqual(live);
  });

  it('reports no MRP answer when no line needed one', async () => {
    const out = await buildDoListRows(sbOf(tables()), ctx, ids.map((id) => ({ id })), { financeKeys: [] }, false);
    expect(out.mrp).toBeNull();
    expect(resolveListMrp).not.toHaveBeenCalled();
  });
});

describe('buildDoListRows: a gift its order\'s invoice lists to follow (owner 2026-12-21)', () => {
  const c = { get: (k: string) => (k === 'companyId' ? 1 : undefined), env: {} } as unknown as Args[1];
  const withGift = (status: string) => ({
    ...tables(),
    sales_invoices: [{ id: 'si-9', company_id: 1, delivery_order_id: 'do-main', invoice_number: 'SI-9', invoice_date: '2026-12-04', created_at: '2026-12-04T03:00:00Z', status }],
    sales_invoice_items: [{ id: 'sii-9', company_id: 1, sales_invoice_id: 'si-9', so_item_id: 'soi-gift', do_item_id: null, qty: 2, to_follow: true }],
    delivery_order_items: [{ id: 'dl-gift', delivery_order_id: 'do-gift', item_code: 'PILLOW', item_group: 'ACCESSORY', variants: null, so_item_id: 'soi-gift' }],
    mfg_sales_order_items: [{ id: 'soi-gift', company_id: 1, allocated_batch_no: null, qty: 2, item_group: 'ACCESSORY', stock_status: null }],
  });

  beforeEach(() => {
    resolveListMrp.mockReset();
    soLineReadySourcePos.mockReset();
    resolveListMrp.mockResolvedValue({ result: {}, meta: null });
    soLineReadySourcePos.mockResolvedValue(new Map());
  });

  it('its delivery shows that invoice and reads invoiced, and is not locked by it', async () => {
    const { rows } = await buildDoListRows(sbOf(withGift('SENT')), c, [{ id: 'do-gift' }], { financeKeys: [] }, false);
    expect(rows[0]).toMatchObject({ has_children: false, lifecycle_state: 'invoiced', invoiced_si_nos: ['SI-9'] });
  });

  it('not while that invoice is a draft, nor once it is cancelled', async () => {
    for (const status of ['DRAFT', 'CANCELLED']) {
      const { rows } = await buildDoListRows(sbOf(withGift(status)), c, [{ id: 'do-gift' }], { financeKeys: [] }, false);
      expect(rows[0], status).toMatchObject({ has_children: false, lifecycle_state: 'shipped', invoiced_si_nos: [] });
    }
  });
});

describe('the list page reads a set of rows once', () => {
  const c = { get: (k: string) => (k === 'companyId' ? 1 : undefined), env: {} } as unknown as Args[1];
  const line = (id: string, over: Row = {}): Row => ({ id, delivery_order_id: 'do-1', company_id: 1, item_code: 'PILLOW', item_group: 'ACCESSORY', variants: null, qty: 1, so_item_id: null, ...over });
  const soLine = (id: string, doc: string, company = 1): Row => ({ id, company_id: company, doc_no: doc, allocated_batch_no: null, qty: 1, item_group: 'ACCESSORY', stock_status: null });
  const world = (): Record<string, Row[]> => ({
    ...tables(),
    delivery_orders: [{ id: 'do-1', company_id: 1, do_number: 'DO-1', status: 'DELIVERED' }],
    delivery_order_items: [line('dl-1', { so_item_id: 'soi-b' }), line('dl-2', { so_item_id: 'soi-a' }), line('dl-3', { so_item_id: 'soi-a' }), line('dl-4'), line('dl-5', { so_item_id: 'soi-x' })],
    mfg_sales_order_items: [soLine('soi-a', 'SO-A'), soLine('soi-b', 'SO-B'), soLine('soi-x', 'SO-X', 2)],
    sales_invoices: [
      { id: 'si-9', company_id: 1, delivery_order_id: 'do-main', invoice_number: 'SI-9', status: 'SENT' },
      { id: 'si-x', company_id: 2, delivery_order_id: 'do-main', invoice_number: 'SI-X', status: 'SENT' },
    ],
    sales_invoice_items: [
      { id: 'sii-9', company_id: 1, sales_invoice_id: 'si-9', so_item_id: 'soi-a', do_item_id: null, qty: 2, to_follow: true },
      { id: 'sii-x', company_id: 2, sales_invoice_id: 'si-x', so_item_id: 'soi-x', do_item_id: null, qty: 1, to_follow: true },
    ],
  });

  beforeEach(() => {
    resolveListMrp.mockReset();
    soLineReadySourcePos.mockReset();
    resolveListMrp.mockResolvedValue({ result: {}, meta: null });
    soLineReadySourcePos.mockResolvedValue(new Map());
  });

  it('names every order the lines draw on, each once and in order', async () => {
    const { rows } = await buildDoListRows(sbOf(world()), c, [{ id: 'do-1' }, { id: 'do-none' }], { financeKeys: [] }, false);
    expect(rows.map((r) => r.source_sos)).toEqual([['SO-A', 'SO-B', 'SO-X'], []]);
  });

  it('attaches the same lines with the gift invoices handed over as when it reads them itself', async () => {
    const run = async (handOver: boolean) => {
      const sb = sbOf(world());
      const built = await buildDoListRows(sb, c, [{ id: 'do-1' }], { financeKeys: [] }, false);
      const from = sb as unknown as { from: (t: string) => unknown };
      const real = from.from.bind(sb);
      const asked: string[] = [];
      from.from = (t: string) => { asked.push(t); return real(t); };
      const res = await attachDoLines(sb, c, built.rows, { charges: false, followed: handOver ? built.followed : undefined });
      expect(res.error).toBeNull();
      return { lines: built.rows[0]!.lines as Array<{ id: string; invoice_nos: string[] }>, invoiceReads: asked.filter((t) => t === 'sales_invoice_items').length };
    };
    const [own, handed] = [await run(false), await run(true)];
    expect(handed.lines).toEqual(own.lines);
    expect(Object.fromEntries(handed.lines.map((l) => [l.id, l.invoice_nos]))).toEqual({ 'dl-1': [], 'dl-2': ['SI-9'], 'dl-3': ['SI-9'], 'dl-4': [], 'dl-5': ['SI-X'] });
    expect(handed.invoiceReads).toBe(own.invoiceReads - 1);
  });
});
