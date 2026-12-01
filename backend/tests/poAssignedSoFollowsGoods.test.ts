/* Owner 2026-12-01: "Assigned SO should follow the LATEST, and the relationship
 * map must be completed too." 2990-PO-2606-010 was bought for 2990-SO-2606-001
 * (later cancelled). Its goods went out on 2990-DO-2607-012, came back when that
 * DO was cancelled, and left on 2990-DO-2611-008 for 2990-SO-2610-042. The PO
 * still named the cancelled order and its map never reached SO-2610-042.
 *
 * Reduced fixture of that shape, run through the real resolver and the real
 * document-flow route over the PostgREST fake. */
import { beforeEach, describe, expect, test } from 'vitest';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { resolvePoSoCoveragePerSkuForPos } from '../src/scm/routes/po-so-coverage';
import { documentFlow } from '../src/scm/routes/document-flow';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { forgetLiveMrp } from '../src/scm/lib/live-mrp-memo';
import { shelfStockOfPo, shippedHopsFromLedger } from '../src/scm/lib/po-goods-trace';
import { liveSoDocNos } from '../src/scm/routes/mfg-purchase-orders';
import { makeFakePostgrest, type Relationship, type Row } from './fakePostgrest';

const CO = 2;
const OTHER = 1;
const PO_ID = 'po-010';
const PO = '2990-PO-2606-010';
const SKU = 'XAMMAR-2A(LHF)';
const SO_A = '2990-SO-2606-001';
const SO_B = '2990-SO-2610-042';
const SO_C = '2990-SO-2611-077';

const RELATIONSHIPS: Relationship[] = [
  { child: 'mfg_sales_order_items', childCol: 'doc_no', parent: 'mfg_sales_orders', parentCol: 'doc_no' },
  { child: 'purchase_order_items', childCol: 'purchase_order_id', parent: 'purchase_orders', parentCol: 'id' },
  { child: 'delivery_order_items', childCol: 'delivery_order_id', parent: 'delivery_orders', parentCol: 'id' },
  { child: 'delivery_order_items', childCol: 'so_item_id', parent: 'mfg_sales_order_items', parentCol: 'id' },
  { child: 'delivery_return_items', childCol: 'delivery_return_id', parent: 'delivery_returns', parentCol: 'id' },
  { child: 'supplier_material_bindings', childCol: 'supplier_id', parent: 'suppliers', parentCol: 'id' },
];

const so = (doc_no: string, status: string, company_id = CO) => ({
  doc_no, status, company_id, customer_delivery_date: '2026-11-05', amended_delivery_date: null,
  so_date: '2026-06-11', debtor_name: 'X', processing_date: null, customer_state: null, sales_location: null,
});
const soLine = (id: string, doc_no: string, extra: Partial<Row> = {}, company_id = CO) => ({
  id, doc_no, item_code: SKU, item_group: 'sofa', variants: {}, qty: 1, warehouse_id: 'W1',
  line_delivery_date: null, line_no: 1, created_at: '2026-06-11T00:00:00Z', cancelled: false,
  stock_status: null, stock_qty_ready: 0, allocated_batch_no: null, company_id, ...extra,
});

/* The 2606-010 shape: received 1 of 1, consumed by the CANCELLED DO for SO-A
   (the consumption row survives the cancel) and again by the live DO for SO-B. */
function fixture(): Record<string, Row[]> {
  return {
    purchase_orders: [{ id: PO_ID, po_number: PO, notes: `From SOs: ${SO_A}`, status: 'RECEIVED', company_id: CO }],
    purchase_order_items: [{
      id: 'poi-1', purchase_order_id: PO_ID, item_code: SKU, item_group: 'sofa', variants: {},
      so_item_id: 'si-a', qty: 1, received_qty: 1, delivery_date: null, supplier_delivery_date_2: null,
      supplier_delivery_date_3: null, supplier_delivery_date_4: null, warehouse_id: 'W1', company_id: CO,
    }],
    purchase_order_item_allocations: [],
    mfg_sales_orders: [so(SO_A, 'CANCELLED'), so(SO_B, 'DELIVERED'), so(SO_C, 'CONFIRMED')],
    mfg_sales_order_items: [soLine('si-a', SO_A), soLine('si-b', SO_B), soLine('si-c', SO_C)],
    inventory_lots: [{ id: 'lot-1', batch_no: PO, company_id: CO }],
    inventory_lot_consumptions: [
      { source_doc_type: 'DO', source_doc_id: 'do-old', lot_id: 'lot-1', item_code: SKU, variant_key: '', qty_consumed: 1, company_id: CO },
      { source_doc_type: 'DO', source_doc_id: 'do-new', lot_id: 'lot-1', item_code: SKU, variant_key: '', qty_consumed: 1, company_id: CO },
    ],
    inventory_movements: [],
    delivery_orders: [
      { id: 'do-old', do_number: '2990-DO-2607-012', so_doc_no: SO_A, status: 'CANCELLED', do_date: '2026-07-18', created_at: '2026-07-18', company_id: CO },
      { id: 'do-new', do_number: '2990-DO-2611-008', so_doc_no: SO_B, status: 'IN_TRANSIT', do_date: '2026-11-05', created_at: '2026-11-05', company_id: CO },
    ],
    delivery_order_items: [
      { id: 'doi-old', delivery_order_id: 'do-old', so_item_id: 'si-a', item_code: SKU, item_group: 'sofa', variants: {}, qty: 1, company_id: CO },
      { id: 'doi-new', delivery_order_id: 'do-new', so_item_id: 'si-b', item_code: SKU, item_group: 'sofa', variants: {}, qty: 1, company_id: CO },
    ],
    delivery_returns: [], delivery_return_items: [], inventory_balances: [],
    warehouses: [{ id: 'W1', code: 'W1', name: 'Main', is_active: true, company_id: CO }],
    state_warehouse_mappings: [], supplier_material_bindings: [], suppliers: [],
    mrp_category_lead_times: [], fabric_trackings: [], mfg_products: [],
    grns: [], grn_items: [], purchase_invoices: [], purchase_invoice_items: [],
    purchase_returns: [], purchase_return_items: [], sales_invoices: [], sales_invoice_items: [],
    sales_invoice_payments: [], so_amendments: [], po_amendments: [],
  };
}

function ctx(): Context<never> {
  return {
    get: (k: string) => (k === 'companyId' ? CO : k === 'allowedCompanyIds' ? [CO] : undefined),
    env: { DB: { prepare: () => { throw new Error('no D1 in this harness'); } } },
  } as never;
}

async function assigned(f: Record<string, Row[]>) {
  const db = makeFakePostgrest(f, RELATIONSHIPS);
  const out = await resolvePoSoCoveragePerSkuForPos({ from: (t: string) => db.from(t) }, ctx(), [PO_ID], null);
  return out.get(PO_ID)?.find((o) => o.itemCode === SKU);
}

describe('Assigned SO follows the goods (owner 2026-12-01)', () => {
  beforeEach(() => forgetLiveMrp());

  test('2606-010: bought for a cancelled SO, goods shipped on a live DO for SO-B -> SO-B, never the cancelled SO', async () => {
    const o = await assigned(fixture());
    expect(o?.assignments).toEqual([
      { soDocNo: SO_B, deliveryDate: '2026-11-05', locked: true, source: 'delivered', qty: 1 },
    ]);
    expect([...(o?.assignments ?? []), ...(o?.provenance ?? [])].map((a) => a.soDocNo)).not.toContain(SO_A);
  });

  test('received, on the shelf, held by a live SO-C through its batch -> SO-C', async () => {
    const f = fixture();
    f.inventory_lot_consumptions = f.inventory_lot_consumptions!.filter((r) => r.source_doc_id !== 'do-new');
    f.mfg_sales_order_items = f.mfg_sales_order_items!.map((l) =>
      l.id === 'si-c' ? { ...l, stock_status: 'READY', stock_qty_ready: 1, allocated_batch_no: PO } : l);
    const o = await assigned(f);
    expect(o?.assignments.map((a) => [a.soDocNo, a.source])).toEqual([[SO_C, 'reserved']]);
  });

  test('a READY claim on a cancelled or closed order is not an answer', async () => {
    const f = fixture();
    f.inventory_lot_consumptions = f.inventory_lot_consumptions!.filter((r) => r.source_doc_id !== 'do-new');
    f.mfg_sales_orders = f.mfg_sales_orders!.map((h) => (h.doc_no === SO_C ? { ...h, status: 'CLOSED' } : h));
    f.mfg_sales_order_items = f.mfg_sales_order_items!.map((l) =>
      l.id === 'si-c' ? { ...l, stock_status: 'READY', stock_qty_ready: 1, allocated_batch_no: PO } : l);
    expect(await assigned(f)).toBeUndefined();
  });

  test('received and free -> Stock (no assignment), even though the PO was bought for an order', async () => {
    const f = fixture();
    f.inventory_lot_consumptions = f.inventory_lot_consumptions!.filter((r) => r.source_doc_id !== 'do-new');
    f.mfg_sales_orders = f.mfg_sales_orders!.map((h) => (h.doc_no === SO_A ? { ...h, status: 'CONFIRMED' } : h));
    expect(await assigned(f)).toBeUndefined();
  });

  test('nothing received yet -> the live SO it was bought for; a cancelled one is never named', async () => {
    const f = fixture();
    f.inventory_lot_consumptions = [];
    f.purchase_orders = f.purchase_orders!.map((p) => ({ ...p, status: 'SUBMITTED' }));
    f.purchase_order_items = f.purchase_order_items!.map((l) => ({ ...l, received_qty: 0 }));
    expect(await assigned(f)).toBeUndefined();
    f.mfg_sales_orders = f.mfg_sales_orders!.map((h) => (h.doc_no === SO_A ? { ...h, status: 'CONFIRMED' } : h));
    expect((await assigned(f))?.assignments.map((a) => a.soDocNo)).toEqual([SO_A]);
  });

  test('company boundary: the same batch number shipped in another company never crosses', async () => {
    const f = fixture();
    f.inventory_lot_consumptions = f.inventory_lot_consumptions!.filter((r) => r.source_doc_id !== 'do-new');
    f.inventory_lots!.push({ id: 'lot-x', batch_no: PO, company_id: OTHER });
    f.inventory_lot_consumptions!.push({ source_doc_type: 'DO', source_doc_id: 'do-x', lot_id: 'lot-x', item_code: SKU, variant_key: '', qty_consumed: 1, company_id: OTHER });
    f.delivery_orders!.push({ id: 'do-x', do_number: 'HC-DO-9', so_doc_no: 'HC-SO-9', status: 'DELIVERED', do_date: '2026-11-30', created_at: '2026-11-30', company_id: OTHER });
    f.delivery_order_items!.push({ id: 'doi-x', delivery_order_id: 'do-x', so_item_id: 'si-x', item_code: SKU, item_group: 'sofa', variants: {}, qty: 1, company_id: OTHER });
    f.mfg_sales_orders!.push(so('HC-SO-9', 'DELIVERED', OTHER));
    f.mfg_sales_order_items!.push(soLine('si-x', 'HC-SO-9', { stock_status: 'READY', stock_qty_ready: 1, allocated_batch_no: PO }, OTHER));
    expect(await assigned(f)).toBeUndefined();
  });
});

describe('shippedHopsFromLedger', () => {
  const ledger = (qty: number) => ({
    bucketsByPo: new Map([[PO, new Set(['do-1::BF::'])]]),
    qtyByPoDoCode: new Map([[PO, new Map([['do-1', new Map([['BF', qty]])]])]]),
  });
  const line = (so_item_id: string, qty: number) =>
    ({ delivery_order_id: 'do-1', so_item_id, item_code: 'BF', item_group: 'bedframe', variants: null, qty });
  const hdr = new Map([['do-1', { doNo: 'DO-1', soDocNo: 'SO-1', status: 'DELIVERED', at: '2026-11-01' }]]);

  test('a DO merging two SOs splits the shipped units by line qty', () => {
    const hops = shippedHopsFromLedger([PO], ledger(3), hdr, [line('i1', 1), line('i2', 2)],
      new Map([['i1', 'SO-1'], ['i2', 'SO-2']]), new Set(['SO-1', 'SO-2']));
    expect(hops.get(PO)?.map((h) => [h.soDocNo, h.qty])).toEqual([['SO-1', 1], ['SO-2', 2]]);
  });

  test('a cancelled DO or a DO outside the company (absent header) ships nothing', () => {
    const cancelled = new Map([['do-1', { doNo: 'DO-1', soDocNo: 'SO-1', status: 'CANCELLED', at: null }]]);
    expect(shippedHopsFromLedger([PO], ledger(1), cancelled, [line('i1', 1)], new Map([['i1', 'SO-1']]), new Set(['SO-1'])).size).toBe(0);
    expect(shippedHopsFromLedger([PO], ledger(1), new Map(), [line('i1', 1)], new Map([['i1', 'SO-1']]), new Set(['SO-1'])).size).toBe(0);
  });
});

describe('Relationship Map: the PO reaches where its goods went', () => {
  function app(f: Record<string, Row[]>) {
    const db = makeFakePostgrest(f, RELATIONSHIPS);
    const a = new Hono();
    a.use('*', async (c, next) => {
      c.set('supabase' as never, { from: (t: string) => db.from(t) } as never);
      c.set('companyId' as never, CO as never);
      c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
      c.set('houzsUser' as never, { name: 'T', permissions_set: [] } as never);
      c.set('allowedCompanyIds' as never, [CO] as never);
      await next();
    });
    a.route('/document-flow', documentFlow);
    return a;
  }
  type Flow = { nodes: Array<{ key: string; label: string }>; edges: Array<{ from: string; to: string; linkage: string }>; degraded: string[] };

  test('2606-010: PO -> DO-2611-008 "shipped", SO-B in the family, the bought-for edge kept apart', async () => {
    const res = await app(fixture()).request(`/document-flow/po/${PO_ID}`);
    const flow = (await res.json()) as Flow;
    expect(flow.degraded).toEqual([]);
    expect(flow.nodes.map((n) => n.label)).toEqual(expect.arrayContaining([PO, SO_B, '2990-DO-2611-008']));
    expect(flow.edges).toContainEqual(expect.objectContaining({ from: `po:${PO_ID}`, to: 'do:do-new', linkage: 'shipped' }));
    expect(flow.edges).toContainEqual(expect.objectContaining({ from: `so:${SO_A}`, to: `po:${PO_ID}`, linkage: 'provenance' }));
    expect(flow.edges.filter((e) => e.linkage === 'shipped').map((e) => e.to)).not.toContain('do:do-old');
  });

  test('held on the shelf for a live SO -> PO -> SO "reserved"', async () => {
    const f = fixture();
    f.inventory_lot_consumptions = f.inventory_lot_consumptions!.filter((r) => r.source_doc_id !== 'do-new');
    f.mfg_sales_order_items = f.mfg_sales_order_items!.map((l) =>
      l.id === 'si-c' ? { ...l, stock_status: 'READY', stock_qty_ready: 1, allocated_batch_no: PO } : l);
    const flow = (await (await app(f).request(`/document-flow/po/${PO_ID}`)).json()) as Flow;
    expect(flow.edges).toContainEqual(expect.objectContaining({ from: `po:${PO_ID}`, to: `so:${SO_C}`, linkage: 'reserved' }));
  });
});

/* Coordinator 2026-12-01, production after #6182: 2990-PO-2607-018's lines have
   no allocation slices and so_item_id -> 2990-SO-2607-024 (CANCELLED); the PO
   detail's Allocations fallback still printed that SO. The goods were later
   purchase-returned for REPAIR and sit free in KL SERVICE. */
describe('2607-018: no slices, so_item_id on a cancelled SO, goods free in KL SERVICE', () => {
  beforeEach(() => forgetLiveMrp());
  const PO18 = '2990-PO-2607-018';
  function f18(): Record<string, Row[]> {
    const f = fixture();
    f.purchase_orders = [{ id: PO_ID, po_number: PO18, notes: null, status: 'RECEIVED', company_id: CO }];
    f.mfg_sales_orders = [so('2990-SO-2607-024', 'CANCELLED')];
    f.mfg_sales_order_items = [soLine('si-a', '2990-SO-2607-024')];
    f.purchase_order_item_allocations = [];
    f.inventory_lots = [{ id: 'lot-r', batch_no: PO18, company_id: CO }];
    f.inventory_lot_consumptions = [];
    f.delivery_orders = []; f.delivery_order_items = [];
    f.v_inventory_lots_open = [
      { id: 'lot-r', batch_no: PO18, item_code: SKU, warehouse_id: 'KLS', qty_remaining: 1, company_id: CO },
      { id: 'lot-o', batch_no: PO18, item_code: SKU, warehouse_id: 'X', qty_remaining: 5, company_id: OTHER },
    ];
    f.warehouses = [
      { id: 'W1', code: 'W1', name: 'Main', is_active: true, company_id: CO },
      { id: 'KLS', code: 'KLS', name: 'KL SERVICE', is_active: true, company_id: CO },
    ];
    return f;
  }

  test('Assigned SO is Stock (the cancelled SO is never named) and the batch is on the KL SERVICE shelf', async () => {
    const f = f18();
    expect(await assigned(f)).toBeUndefined();
    const db = makeFakePostgrest(f, RELATIONSHIPS);
    expect(await shelfStockOfPo({ from: (t: string) => db.from(t) }, ctx(), PO18)).toEqual([
      { itemCode: SKU, warehouse: 'KL SERVICE', qty: 1 },
    ]);
  });

  test('a slice naming a cancelled / closed order is shown as STOCK on the PO detail', async () => {
    const f = f18();
    f.mfg_sales_orders!.push(so(SO_B, 'CLOSED'), so(SO_C, 'CONFIRMED'));
    const db = makeFakePostgrest(f, RELATIONSHIPS);
    const live = await liveSoDocNos({ from: (t: string) => db.from(t) }, ctx(), ['2990-SO-2607-024', SO_B, SO_C]);
    expect([...live]).toEqual([SO_C]);
  });
});
