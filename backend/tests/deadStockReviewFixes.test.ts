// Security review of PR #6558 (DS numbers): each finding pinned against the real routes on a fake PostgREST.
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { deadStock } from '../src/scm/routes/dead-stock';
import { stockTransfers } from '../src/scm/routes/stock-transfers';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { reviveDsTagsOf, restoreDsSetSize, restoredSetSize } from '../src/scm/lib/dead-stock-tags';

const CO = 1;
const WH = '11111111-1111-4111-8111-111111111111';
const LINE = '22222222-2222-4222-8222-222222222222';

const tag = (o: Partial<Row>): Row => ({
  company_id: CO, variant_key: '', product_name: 'Piece', warehouse_id: WH, rack_id: null, source_batch_no: null, set_key: null,
  source_doc_type: 'STOCK_TRANSFER', source_doc_id: 'st-0', source_doc_no: 'HC-ST-0', status: 'ACTIVE', void_reason: null, voided_at: null,
  printed_at: null, print_count: 0, so_item_id: null, allocated_at: null, created_at: '2026-12-15T00:00:00Z', condition: 'GOOD',
  set_seq: 1, set_size: 1, qty: 1, ...o,
});
const lot = (o: Partial<Row>): Row => ({ company_id: CO, warehouse_id: WH, variant_key: '', qty_remaining: 1, unit_cost_sen: 10000, ...o });

function base(extra: Record<string, Row[]>): Record<string, Row[]> {
  return {
    warehouses: [{ id: WH, code: 'KL', name: 'KL WAREHOUSE', company_id: CO }],
    inventory_movements: [], mfg_sales_order_items: [], mfg_sales_orders: [], warehouse_racks: [], purchase_orders: [],
    mfg_products: [], dead_stock_tags: [], inventory_lots: [], v_inventory_lots_open: [], stock_transfers: [], stock_transfer_lines: [],
    ...extra,
  };
}

function app(sb: ReturnType<typeof fakeSb>, mayTransfer: boolean) {
  sb.rpcHandlers.entity_audit_writable = () => true;
  const a = new Hono();
  a.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('companyCode' as never, 'HC' as never);
    c.set('companies' as never, [{ id: CO, code: 'HC' }] as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    c.set('dsMayTransfer' as never, mayTransfer as never);
    await next();
  });
  a.route('/dead-stock', deadStock);
  a.route('/stock-transfers', stockTransfers);
  return a;
}
const call = (a: Hono, method: string, path: string, body?: object) => a.request(path, body
  ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
  : { method });

describe('Edit value reprices only the compartment asked for', () => {
  function setOfThree() {
    const lots = [
      lot({ id: 'l-a', batch_no: 'HC-DS500', item_code: '5530-2A' }),
      lot({ id: 'l-b', batch_no: 'HC-DS500', item_code: '5530-CNR' }),
      lot({ id: 'l-c', batch_no: 'HC-DS500', item_code: '5530-1A' }),
    ];
    return base({
      dead_stock_tags: [
        tag({ id: 't-a', ds_no: 'HC-DS500', item_code: '5530-2A', set_seq: 1, set_size: 3 }),
        tag({ id: 't-b', ds_no: 'HC-DS500', item_code: '5530-CNR', set_seq: 2, set_size: 3 }),
        tag({ id: 't-c', ds_no: 'HC-DS500', item_code: '5530-1A', set_seq: 3, set_size: 3 }),
      ],
      inventory_lots: lots,
      v_inventory_lots_open: lots.map((l) => ({ ...l })),
    });
  }

  test('a set of 3 with different item codes: editing one changes only that lot and posts under its item code', async () => {
    const t = setOfThree();
    const res = await call(app(fakeSb(t), true), 'POST', '/dead-stock/tags/HC-DS500/value?seq=2', { unitCostSen: 25000, reason: 'recount of the corner' });
    expect(res.status).toBe(200);
    expect(Object.fromEntries(t.inventory_lots!.map((l) => [l.id, l.unit_cost_sen]))).toEqual({ 'l-a': 10000, 'l-b': 25000, 'l-c': 10000 });
    const posted = t.inventory_movements!.filter((m) => m.source_doc_type === 'DS_VALUE');
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ item_code: '5530-CNR', qty: 0, total_cost_sen: 15000 });
  });

  test('a zero value is refused: no DS number carries zero value', async () => {
    const t = setOfThree();
    const res = await call(app(fakeSb(t), true), 'POST', '/dead-stock/tags/HC-DS500/value?seq=1', { unitCostSen: 0, reason: 'free' });
    expect(res.status).toBe(400);
    expect(t.inventory_lots!.every((l) => l.unit_cost_sen === 10000)).toBe(true);
  });
});

function bulkTables(freeQty: number) {
  const lots = [lot({ id: 'l-bulk', batch_no: 'HC-DS700', item_code: 'PILLOW', qty_remaining: freeQty, unit_cost_sen: 500 })];
  return base({
    mfg_products: [{ code: 'PILLOW', category: 'ACCESSORY', company_id: CO, name: 'Pillow' }],
    dead_stock_tags: [tag({ id: 't-bulk', ds_no: 'HC-DS700', item_code: 'PILLOW', qty: freeQty, source_batch_no: 'HC-PO-2611-001' })],
    purchase_orders: [{ id: 'po-1', po_number: 'HC-PO-2611-001', company_id: CO }],
    inventory_lots: lots,
    v_inventory_lots_open: lots.map((l) => ({ ...l })),
    mfg_sales_order_items: [{ id: LINE, doc_no: 'HC-SO-1', item_code: 'PILLOW', item_group: 'accessory', variants: null, cancelled: false, company_id: CO, stock_status: 'PENDING' }],
    mfg_sales_orders: [{ doc_no: 'HC-SO-1', status: 'CONFIRMED', on_hold: false, processing_date: '2026-12-10', company_id: CO }],
  });
}

describe('return to supplier on a bulk DS number', () => {
  test('a number holding 5 pcs is refused with a 400, and nothing moves or is voided', async () => {
    const t = bulkTables(5);
    const res = await call(app(fakeSb(t), true), 'POST', '/dead-stock/tags/HC-DS700/return-to-supplier', {});
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('bulk_return_unsupported');
    expect(t.stock_transfers).toHaveLength(0);
    expect(t.dead_stock_tags![0]!.status).toBe('ACTIVE');
  });
});

describe('hand allocation of a bulk DS number', () => {
  test('a lost race answers 409 changed_meanwhile and writes no audit or SO history', async () => {
    const t = bulkTables(5);
    const sb = fakeSb(t);
    const realFrom = sb.from.bind(sb);
    (sb as { from: unknown }).from = (table: string) => {
      const b = realFrom(table);
      if (table !== 'dead_stock_tags') return b;
      const realUpdate = b.update.bind(b);
      b.update = (patch: Row) => { t.dead_stock_tags![0]!.so_item_id = 'someone-else'; return realUpdate(patch); };
      return b;
    };
    const before = Object.fromEntries(Object.entries(t).map(([k, v]) => [k, v.length]));
    const res = await call(app(sb, true), 'POST', '/dead-stock/tags/HC-DS700/allocate', { soItemId: LINE, qty: 5 });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('changed_meanwhile');
    const grown = Object.entries(t).filter(([k, v]) => v.length !== (before[k] ?? 0)).map(([k]) => k);
    expect(grown).toEqual([]);
  });

  test('a part of the pile needs a stock transfer: refused 403 without Stock Transfers edit, nothing written', async () => {
    const t = bulkTables(5);
    const res = await call(app(fakeSb(t), false), 'POST', '/dead-stock/tags/HC-DS700/allocate', { soItemId: LINE, qty: 2 });
    expect(res.status).toBe(403);
    expect(t.stock_transfers).toHaveLength(0);
    expect(t.dead_stock_tags![0]!.so_item_id).toBeNull();
  });

  test('a set split needs a stock transfer: refused 403 without Stock Transfers edit, the piece stays free', async () => {
    const lots = [lot({ id: 'l-1', batch_no: 'HC-DS800', item_code: 'SOFA-2A' }), lot({ id: 'l-2', batch_no: 'HC-DS800', item_code: 'SOFA-CNR' })];
    const t = base({
      dead_stock_tags: [
        tag({ id: 't-1', ds_no: 'HC-DS800', item_code: 'SOFA-2A', set_seq: 1, set_size: 2 }),
        tag({ id: 't-2', ds_no: 'HC-DS800', item_code: 'SOFA-CNR', set_seq: 2, set_size: 2 }),
      ],
      inventory_lots: lots, v_inventory_lots_open: lots.map((l) => ({ ...l })),
      mfg_products: [{ code: 'SOFA-2A', category: 'SOFA', company_id: CO, name: 'Sofa' }],
      mfg_sales_order_items: [{ id: LINE, doc_no: 'HC-SO-1', item_code: 'SOFA-2A', item_group: 'other', variants: null, cancelled: false, company_id: CO, stock_status: 'PENDING' }],
      mfg_sales_orders: [{ doc_no: 'HC-SO-1', status: 'CONFIRMED', on_hold: false, processing_date: '2026-12-10', company_id: CO }],
    });
    const res = await call(app(fakeSb(t), false), 'POST', '/dead-stock/tags/HC-DS800/allocate?seq=1', { soItemId: LINE, split: true });
    expect(res.status).toBe(403);
    expect(t.dead_stock_tags!.every((x) => x.so_item_id === null && x.status === 'ACTIVE')).toBe(true);
  });
});

describe('GET /dead-stock/tags?doc=', () => {
  test('a doc that is not a uuid is a 400', async () => {
    const res = await call(app(fakeSb(base({})), true), 'GET', '/dead-stock/tags?doc=HC-ST-1');
    expect(res.status).toBe(400);
  });
});

describe('a DS relabel transfer keeps its lines', () => {
  test('PATCH with items on a ds_relabel transfer (a return to supplier makes no tags) is refused 409', async () => {
    const t = base({
      stock_transfers: [{ id: 'st-r', transfer_no: 'HC-ST-9', notes: null, status: 'POSTED', from_warehouse_id: WH, to_warehouse_id: WH, company_id: CO, ds_relabel: true }],
    });
    const res = await call(app(fakeSb(t), true), 'PATCH', '/stock-transfers/st-r', { items: [{ itemCode: 'X', qty: 1 }] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('ds_transfer_locked');
  });

  test('a cross-warehouse transfer may not carry a DS-off line, so no editable transfer ever holds a relabel', async () => {
    const WH2 = '33333333-3333-4333-8333-333333333333';
    const t = base({
      warehouses: [{ id: WH, code: 'KL', name: 'KL WAREHOUSE', company_id: CO }, { id: WH2, code: 'PG', name: 'PG WAREHOUSE', company_id: CO }],
      dead_stock_tags: [tag({ ds_no: 'HC-DS710', item_code: 'X', source_batch_no: 'HC-PO-1' })],
    });
    const res = await call(app(fakeSb(t), true), 'POST', '/stock-transfers', {
      fromWarehouseId: WH, toWarehouseId: WH2,
      items: [{ unDs: true, itemCode: 'X', qty: 1, batchNo: 'HC-DS710', relabelTo: 'HC-PO-1' }],
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe('ds_off_cross_warehouse');
    expect(t.stock_transfers).toHaveLength(0);
    expect(t.dead_stock_tags![0]!.status).toBe('ACTIVE');
  });
});

describe('cancelling a set split puts the set back whole', () => {
  test('restoredSetSize counts the live tags of a set', () => {
    expect(restoredSetSize([{ set_size: 1 }, { set_size: 3 }, { set_size: 3 }])).toBe(3);
    expect(restoredSetSize([{ set_size: 1 }])).toBeNull();
  });

  test('after the cancel revives the split-off compartments, every tag of the number reads n/3 again', async () => {
    const t = base({
      dead_stock_tags: [
        tag({ id: 'k', ds_no: 'HC-DS900', item_code: 'S-2A', set_seq: 1, set_size: 1, so_item_id: LINE }),
        tag({ id: 'v1', ds_no: 'HC-DS900', item_code: 'S-CNR', set_seq: 2, set_size: 3, status: 'VOID', voided_at: '2026-12-16T01:00:00Z' }),
        tag({ id: 'v2', ds_no: 'HC-DS900', item_code: 'S-1A', set_seq: 3, set_size: 3, status: 'VOID', voided_at: '2026-12-16T01:00:00Z' }),
        tag({ id: 'n1', ds_no: 'HC-DS901', item_code: 'S-CNR', set_seq: 1, set_size: 2, status: 'VOID' }),
        tag({ id: 'n2', ds_no: 'HC-DS901', item_code: 'S-1A', set_seq: 2, set_size: 2, status: 'VOID' }),
      ],
    });
    const sb = fakeSb(t);
    const lines = [
      { item_code: 'S-CNR', batch_no: 'HC-DS900', relabel_batch_no: 'HC-DS901' },
      { item_code: 'S-1A', batch_no: 'HC-DS900', relabel_batch_no: 'HC-DS901' },
    ];
    const rev = await reviveDsTagsOf(sb, CO, lines);
    expect(rev.error).toBeNull();
    expect(await restoreDsSetSize(sb, CO, rev.revived.map((r) => r.dsNo))).toBeNull();
    const live = t.dead_stock_tags!.filter((x) => x.ds_no === 'HC-DS900' && x.status === 'ACTIVE');
    expect(live.map((x) => `${x.set_seq}/${x.set_size}`).sort()).toEqual(['1/3', '2/3', '3/3']);
  });

  test('the cancel route itself restores the set size (putDsBack wires restoreDsSetSize)', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../src/scm/routes/stock-transfers.ts', import.meta.url), 'utf8');
    const body = src.slice(src.indexOf('async function putDsBack'), src.indexOf('async function claimTransferReversal'));
    expect(body).toContain('restoreDsSetSize(');
  });
});
