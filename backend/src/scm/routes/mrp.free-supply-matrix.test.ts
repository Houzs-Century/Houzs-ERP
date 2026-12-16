/* Owner 2026-12-16: ONE "free supply" rule (holdsSupply / heldUnits in
 * lib/hard-bound-batch-binding.ts). Every situation that frees goods frees them
 * on hand AND incoming, and an unowned Houzs line with the same item, warehouse
 * and non-blank variant then takes them: on hand -> source stock, incoming ->
 * source po. One row per case; the case number is the PR's matrix.
 */
import { describe, expect, test } from 'vitest';
import { computeMrp } from './mrp';
import { NO_BUFFERS } from '../lib/lead-time';
import { parsePgrestInList } from '../lib/pgrest-in-list';
import { computeVariantKey } from '../shared';
import { applyCommittedSupply, outstandingCommitments } from '../lib/ship-commitment';

type Row = Record<string, unknown>;
type SbArg = Parameters<typeof computeMrp>[0];

function fakeSb(tables: Record<string, Row[]>) {
  class Q {
    rows: Row[];
    private window: [number, number] | null = null;
    constructor(rows: Row[]) { this.rows = [...rows]; }
    select() { return this; }
    eq(col: string, val: unknown) { this.rows = this.rows.filter((r) => r[col] === val); return this; }
    in(col: string, vals: unknown[]) { this.rows = this.rows.filter((r) => (vals as unknown[]).includes(r[col])); return this; }
    filter(col: string, op: string, val: string) {
      if (op !== 'in') throw new Error(`fake: filter(${op}) is not implemented`);
      return this.in(col, parsePgrestInList(val));
    }
    not() { return this; }
    is(col: string, val: unknown) { this.rows = this.rows.filter((r) => (r[col] ?? null) === val); return this; }
    gt(col: string, val: number) { this.rows = this.rows.filter((r) => Number(r[col] ?? 0) > val); return this; }
    limit(n: number) { this.rows = this.rows.slice(0, n); return this; }
    order() { return this; }
    range(from: number, to: number) { this.window = [from, to]; return this; }
    then<T>(onF: (v: { data: Row[]; error: null }) => T, onR?: (e: unknown) => T) {
      const rows = this.window ? this.rows.slice(this.window[0], this.window[1] + 1) : this.rows;
      return Promise.resolve({ data: rows, error: null as null }).then(onF, onR);
    }
  }
  return { from: (table: string) => new Q(tables[table] ?? []) };
}

const RED = { fabricCode: 'RED-01' };
const BLUE = { fabricCode: 'BLUE-02' };
const CODE = 'CODY-(Q)';

type LineOpt = Partial<{ qty: number; variants: Row; status: string; cancelled: boolean; due: string; dos: Row[] }>;
const soLine = (id: string, docNo: string, o: LineOpt = {}): Row => ({
  id, doc_no: docNo, item_code: CODE, description: 'Cody', item_group: 'bedframe', variants: o.variants ?? RED, qty: o.qty ?? 1,
  warehouse_id: 'KL', line_delivery_date: o.due ?? '2027-01-10', line_no: 1, created_at: '2026-12-01T00:00:00Z', cancelled: o.cancelled ?? false,
  dos: o.dos ?? [],
  do_lines: (o.dos ?? []).map((d) => ({ qty: d.qty, delivery_order: d.do })),
  so: { debtor_name: docNo, status: o.status ?? 'IN_PRODUCTION', so_date: '2026-12-01', customer_delivery_date: o.due ?? '2027-01-10', processing_date: '2026-12-02', customer_state: null },
});

type PoOpt = Partial<{ qty: number; received: number; soItemId: string | null; variants: Row; status: string }>;
const poLine = (id: string, poNo: string, o: PoOpt = {}): Row => ({
  id, purchase_order_id: `po-${id}`, item_code: CODE, item_group: 'bedframe', variants: o.variants ?? RED, qty: o.qty ?? 1, received_qty: o.received ?? 0,
  delivery_date: '2026-12-30', supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
  warehouse_id: 'KL', so_item_id: o.soItemId ?? null,
  po: {
    po_number: poNo, status: o.status ?? 'SUBMITTED', expected_at: '2026-12-30',
    supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
    purchase_location_id: 'KL', supplier_id: null,
  },
});

const lot = (batch: string | null, qty: number, variants: Row = RED): Row => ({
  id: `lot-${batch ?? 'none'}`, warehouse_id: 'KL', item_code: CODE, variant_key: computeVariantKey('bedframe', variants),
  batch_no: batch, qty_remaining: qty, received_at: '2026-11-01',
});

type World = { so: Row[]; po?: Row[]; lots?: Row[]; slices?: Row[] };
const run = (w: World) => computeMrp(fakeSb(Object.fromEntries(Object.entries({
  warehouses: [{ id: 'KL', code: 'KL', name: 'KL WAREHOUSE', is_active: true }],
  mfg_products: [{ id: 'p1', code: CODE, name: 'Cody', category: 'BEDFRAME' }],
  mfg_sales_order_items: w.so,
  purchase_order_items: w.po ?? [],
  purchase_orders: (w.po ?? []).map((p) => ({ id: p.purchase_order_id, po_number: (p.po as Row).po_number })),
  inventory_lots: w.lots ?? [],
  purchase_order_item_allocations: w.slices ?? [],
}).map(([t, rows]) => [t, (rows as Row[]).map((r) => ({ company_id: 1, ...r }))]))) as unknown as SbArg,
{ catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });

const lineOf = (res: Awaited<ReturnType<typeof computeMrp>>, id: string) =>
  res.skus.flatMap((s) => s.lines).find((l) => l.soItemId === id)!;

const UNOWNED = soLine('s', 'HC-SO-UNOWNED');
const expectStock = async (w: World) => expect(lineOf(await run(w), 's')).toMatchObject({ source: 'stock', stockQty: 1, shortageQty: 0 });
const expectPo = async (w: World, po: string) => expect(lineOf(await run(w), 's')).toMatchObject({ source: 'po', poNumber: po, shortageQty: 0 });

const onHand = (holder: Row | null, o: PoOpt = {}, lots: Row[] = [lot('HC-PO-A', o.received ?? 1, o.variants ?? RED)]): World => ({
  so: holder ? [UNOWNED, holder] : [UNOWNED],
  po: [poLine('a', 'HC-PO-A', { qty: o.received ?? 1, received: o.received ?? 1, status: 'RECEIVED', soItemId: holder ? String(holder.id) : null, ...o })],
  lots,
});
const incoming = (holder: Row | null, o: PoOpt = {}): World => ({
  so: holder ? [UNOWNED, holder] : [UNOWNED],
  po: [poLine('a', 'HC-PO-A', { soItemId: holder ? String(holder.id) : null, ...o })],
});

describe('free supply matrix (Houzs): freed goods go to an unowned matching line', () => {
  test('control: a live holder keeps its goods (on hand and incoming)', async () => {
    const holder = soLine('h', 'HC-SO-H', { due: '2027-03-01' });
    expect(lineOf(await run(onHand(holder)), 's').shortageQty).toBe(1);
    expect(lineOf(await run(incoming(holder)), 's').shortageQty).toBe(1);
  });

  test('(1) SO cancelled', async () => {
    const holder = soLine('h', 'HC-SO-H', { status: 'CANCELLED' });
    await expectStock(onHand(holder));
    await expectPo(incoming(holder), 'HC-PO-A');
  });

  test('(2) SO line cancelled by amendment, or removed (FK sets so_item_id null)', async () => {
    const holder = soLine('h', 'HC-SO-H', { cancelled: true });
    await expectStock(onHand(holder));
    await expectPo(incoming(holder), 'HC-PO-A');
    await expectStock(onHand(null));
    await expectPo(incoming(null), 'HC-PO-A');
  });

  test('(3) SO amendment cuts qty: the holder keeps qty - delivered, the excess is free', async () => {
    const holder = soLine('h', 'HC-SO-H', { qty: 1, due: '2027-03-01' });
    const stock = await run(onHand(holder, { received: 2 }));
    expect(lineOf(stock, 's')).toMatchObject({ source: 'stock', stockQty: 1 });
    expect(lineOf(stock, 'h')).toMatchObject({ stockQty: 1, shortageQty: 0 });
    const po = await run(incoming(holder, { qty: 2 }));
    expect(lineOf(po, 's')).toMatchObject({ source: 'po', poNumber: 'HC-PO-A', shortageQty: 0 });
    expect(lineOf(po, 'h')).toMatchObject({ poNumber: 'HC-PO-A', shortageQty: 0 });
  });

  test('(4) SO amendment changes variant: the old-variant goods are free', async () => {
    const holder = soLine('h', 'HC-SO-H', { variants: BLUE });
    await expectStock(onHand(holder));
    await expectPo(incoming(holder), 'HC-PO-A');
  });

  test('(5) SO closed / terminal with goods left', async () => {
    for (const status of ['CLOSED', 'DELIVERED']) {
      const holder = soLine('h', 'HC-SO-H', { status });
      await expectStock(onHand(holder));
      await expectPo(incoming(holder), 'HC-PO-A');
    }
  });

  test('(6) PO line re-linked to another SO line by PO amendment: the old line no longer holds it', async () => {
    const old = soLine('old', 'HC-SO-OLD', { due: '2027-01-01' });
    const fresh = soLine('new', 'HC-SO-NEW', { due: '2027-03-01' });
    const res = await run({ so: [old, fresh], po: [poLine('a', 'HC-PO-A', { soItemId: 'new' })] });
    expect(lineOf(res, 'new')).toMatchObject({ poNumber: 'HC-PO-A', shortageQty: 0 });
    expect(lineOf(res, 'old')).toMatchObject({ source: 'shortage', shortageQty: 1 });
  });

  test('(7) allocation slice deleted, or naming a cancelled line', async () => {
    const dead = soLine('h', 'HC-SO-H', { cancelled: true });
    const slice = [{ id: 'al1', purchase_order_item_id: 'a', so_item_id: 'h', qty: 1 }];
    await expectStock({ ...onHand(null), so: [UNOWNED, dead], slices: slice });
    await expectPo({ ...incoming(null), so: [UNOWNED, dead], slices: slice }, 'HC-PO-A');
    await expectPo(incoming(null), 'HC-PO-A');
  });

  test('(8) goods back from a return: an un-batched return lot, or a batch its owner already took delivery of', async () => {
    await expectStock({ so: [UNOWNED], lots: [lot(null, 1)] });
    const done = soLine('h', 'HC-SO-H', { status: 'IN_PRODUCTION', dos: [{ qty: 1, do: { status: 'DELIVERED' } }] });
    await expectStock(onHand(done));
  });

  test('(9) a DO cancelled before shipping commits nothing: its PO batch stays free', () => {
    const row = { bucketKey: 'b', warehouseId: 'KL', itemCode: CODE, variantKey: 'v', batchNo: 'HC-PO-A', outQty: 1, consumedQty: 0, headerDropship: false, lineCommitted: true };
    expect(outstandingCommitments([{ ...row, cancelled: true }]).size).toBe(0);
    const supply = applyCommittedSupply([{ bucketKey: 'b', poNumber: 'HC-PO-A', eta: null, qtyLeft: 1, supplierId: null }], outstandingCommitments([{ ...row, cancelled: true }]));
    expect(supply.entries[0]!.qtyLeft).toBe(1);
    expect(outstandingCommitments([{ ...row, cancelled: false }]).size).toBe(1);
  });
});
