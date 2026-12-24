/* Owner rulings 2026-12-16 (Houzs only). Trigger: HC-PO-2612-229 CODY-(Q) was a
 * stock PO for exactly what HC-SO-2612-056 asked, yet MRP read the SO line short
 * and asked for a second PO. An UNOWNED bound line (no live PO of its own) may
 * now be covered by an unclaimed stock PO: same item, non-blank equal variant,
 * same warehouse, oldest delivery date first. Dining is pure hard binding.
 */
import { describe, expect, test } from 'vitest';
import { computeMrp } from './mrp';
import { NO_BUFFERS } from '../lib/lead-time';
import { parsePgrestInList } from '../lib/pgrest-in-list';
import { computeVariantKey } from '../shared';
import { withArrowAliases } from '../lib/fake-postgrest';

type Row = Record<string, unknown>;
type SbArg = Parameters<typeof computeMrp>[0];

function fakeSb(tables: Record<string, Row[]>) {
  class Q {
    rows: Row[];
    private window: [number, number] | null = null;
    constructor(rows: Row[]) { this.rows = [...rows]; }
    cols = '';
    select(c?: string) { this.cols = c ?? ''; return this; }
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
      return Promise.resolve({ data: rows.map((r) => withArrowAliases(r, this.cols)), error: null as null }).then(onF, onR);
    }
  }
  return { from: (table: string) => new Q(tables[table] ?? []) };
}

const RED = { fabricCode: 'RED-01' };
const BLUE = { fabricCode: 'BLUE-02' };

const soLine = (id: string, docNo: string, due: string, o: Partial<{ group: string; code: string; qty: number; variants: Row; wh: string }> = {}): Row => ({
  id, doc_no: docNo, item_code: o.code ?? 'CODY-(Q)', description: 'Cody', item_group: o.group ?? 'bedframe', variants: o.variants ?? RED, qty: o.qty ?? 1,
  warehouse_id: o.wh ?? 'KL', line_delivery_date: due, line_no: 1, created_at: '2026-12-01T00:00:00Z', cancelled: false,
  so: { debtor_name: docNo, status: 'IN_PRODUCTION', so_date: '2026-12-01', customer_delivery_date: due, processing_date: '2026-12-02', customer_state: null },
});

const poLine = (id: string, poNo: string, eta: string, o: Partial<{ group: string; code: string; qty: number; variants: Row; wh: string; soItemId: string | null }> = {}): Row => ({
  id, purchase_order_id: `po-${id}`, item_code: o.code ?? 'CODY-(Q)', item_group: o.group ?? 'bedframe', variants: o.variants ?? RED, qty: o.qty ?? 1, received_qty: 0,
  delivery_date: eta, supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
  warehouse_id: o.wh ?? 'KL', so_item_id: o.soItemId ?? null,
  po: {
    po_number: poNo, status: 'SUBMITTED', expected_at: eta,
    supplier_delivery_date_2: null, supplier_delivery_date_3: null, supplier_delivery_date_4: null,
    purchase_location_id: o.wh ?? 'KL', supplier_id: null,
  },
});

const world = (companyId: number, t: { so: Row[]; po?: Row[]; lots?: Row[]; category?: string; code?: string }) => fakeSb(Object.fromEntries(Object.entries({
  warehouses: [{ id: 'KL', code: 'KL', name: 'KL WAREHOUSE', is_active: true }, { id: 'PG', code: 'PG', name: 'PENANG', is_active: true }],
  mfg_products: [{ id: 'p1', code: t.code ?? 'CODY-(Q)', name: 'Cody', category: t.category ?? 'BEDFRAME' }],
  mfg_sales_order_items: t.so,
  purchase_order_items: t.po ?? [],
  inventory_lots: t.lots ?? [],
}).map(([name, rows]) => [name, (rows as Row[]).map((r) => ({ company_id: companyId, ...r }))])));

const run = (companyId: number, t: Parameters<typeof world>[1]) =>
  computeMrp(world(companyId, t) as unknown as SbArg, { catFilter: null, whFilter: null, includeUndated: true, companyId, leadBuffers: NO_BUFFERS });

const lineOf = (res: Awaited<ReturnType<typeof computeMrp>>, id: string) =>
  res.skus.flatMap((s) => s.lines).find((l) => l.soItemId === id)!;

describe('Houzs unowned bound line: an unclaimed stock PO covers it', () => {
  test('(a) a bedframe line with no PO of its own reads "po" from the matching stock PO', async () => {
    const res = await run(1, { so: [soLine('si-056', 'HC-SO-2612-056', '2027-01-10')], po: [poLine('poi-229', 'HC-PO-2612-229', '2026-12-30')] });
    const l = lineOf(res, 'si-056');
    expect(l).toMatchObject({ source: 'po', poNumber: 'HC-PO-2612-229', shortageQty: 0 });
  });

  test('the Bedframe tab (?category=BEDFRAME) still lists the covered line beside a short one of the same order', async () => {
    const t = { so: [soLine('cody', 'HC-SO-009778', '2027-01-31', { wh: 'PG' }), soLine('trion', 'HC-SO-009778', '2027-01-31', { wh: 'PG', variants: BLUE })], po: [poLine('zz', 'ZZ-TEST-UNOWNED-PO-1', '2027-01-15', { wh: 'PG' })] };
    for (const catFilter of [null, 'BEDFRAME']) {
      const res = await computeMrp(world(1, t) as unknown as SbArg, { catFilter, whFilter: null, includeUndated: false, companyId: 1, leadBuffers: NO_BUFFERS });
      expect(lineOf(res, 'cody')).toMatchObject({ source: 'po', poNumber: 'ZZ-TEST-UNOWNED-PO-1', shortageQty: 0 });
      expect(lineOf(res, 'trion')).toMatchObject({ source: 'shortage', shortageQty: 1 });
    }
  });

  test('(b) not covered when the variant is blank, different, or the warehouse differs', async () => {
    const blank = await run(1, { so: [soLine('s', 'HC-SO-1', '2027-01-10', { variants: {} })], po: [poLine('p', 'HC-PO-1', '2026-12-30', { variants: {} })] });
    expect(lineOf(blank, 's')).toMatchObject({ source: 'shortage', poNumber: null, shortageQty: 1 });
    const other = await run(1, { so: [soLine('s', 'HC-SO-1', '2027-01-10')], po: [poLine('p', 'HC-PO-1', '2026-12-30', { variants: BLUE })] });
    expect(lineOf(other, 's')).toMatchObject({ source: 'shortage', poNumber: null, shortageQty: 1 });
    const away = await run(1, { so: [soLine('s', 'HC-SO-1', '2027-01-10')], po: [poLine('p', 'HC-PO-1', '2026-12-30', { wh: 'PG' })] });
    expect(lineOf(away, 's')).toMatchObject({ source: 'shortage', poNumber: null, shortageQty: 1 });
  });

  test('(c) a converted line ignores stock POs: its own PO is its only supply', async () => {
    const res = await run(1, {
      so: [soLine('s', 'HC-SO-1', '2027-01-10', { qty: 2 })],
      po: [poLine('own', 'HC-PO-OWN', '2027-01-05', { soItemId: 's', qty: 1 }), poLine('stk', 'HC-PO-STK', '2026-12-30')],
    });
    expect(lineOf(res, 's')).toMatchObject({ poNumber: 'HC-PO-OWN', shortageQty: 1 });
  });

  test('(d) oldest delivery date first, and one stock PO unit covers one line', async () => {
    const res = await run(1, {
      so: [soLine('late', 'HC-SO-2', '2027-02-01'), soLine('early', 'HC-SO-3', '2027-01-05')],
      po: [poLine('stk', 'HC-PO-STK', '2026-12-30')],
    });
    expect(lineOf(res, 'early')).toMatchObject({ source: 'po', poNumber: 'HC-PO-STK', shortageQty: 0 });
    expect(lineOf(res, 'late')).toMatchObject({ source: 'shortage', poNumber: null, shortageQty: 1 });
    expect(res.skus.find((s) => s.itemCode === 'CODY-(Q)')!.shortage).toBe(1);
  });

  test('a PO line still linked to a CANCELLED SO line is free cover for an unowned line', async () => {
    const dead = { ...soLine('gone', 'HC-SO-8', '2027-01-01'), cancelled: true };
    const res = await run(1, { so: [soLine('s', 'HC-SO-1', '2027-01-10'), dead], po: [poLine('freed', 'HC-PO-FREED', '2026-12-30', { soItemId: 'gone' })] });
    expect(lineOf(res, 's')).toMatchObject({ source: 'po', poNumber: 'HC-PO-FREED', shortageQty: 0 });
  });

  test('a PO line linked to a live line that now wants another variant is free cover (one rule: holdsSupply)', async () => {
    const res = await run(1, {
      so: [soLine('s', 'HC-SO-1', '2027-01-10'), soLine('changed', 'HC-SO-7', '2027-03-01', { variants: BLUE })],
      po: [poLine('old', 'HC-PO-OLD', '2026-12-30', { soItemId: 'changed' })],
    });
    expect(lineOf(res, 's')).toMatchObject({ source: 'po', poNumber: 'HC-PO-OLD', shortageQty: 0 });
    expect(lineOf(res, 'changed')).toMatchObject({ source: 'shortage', shortageQty: 1 });
  });

  test('a stock PO claimed by an allocation slice to a live line is not free', async () => {
    const sb = world(1, { so: [soLine('s', 'HC-SO-1', '2027-01-10'), soLine('owner', 'HC-SO-9', '2027-03-01', { code: 'OTHER' })], po: [poLine('stk', 'HC-PO-STK', '2026-12-30')] });
    const tables = sb as unknown as { from: (t: string) => unknown };
    const base = tables.from.bind(tables);
    const slices = [{ company_id: 1, id: 'a1', purchase_order_item_id: 'stk', so_item_id: 'owner', qty: 1 }];
    const wrapped = { from: (t: string) => (t === 'purchase_order_item_allocations' ? fakeSb({ x: slices }).from('x') : base(t)) };
    const res = await computeMrp(wrapped as unknown as SbArg, { catFilter: null, whFilter: null, includeUndated: true, companyId: 1, leadBuffers: NO_BUFFERS });
    expect(lineOf(res, 's')).toMatchObject({ source: 'shortage', shortageQty: 1 });
  });
});

describe('Houzs dining is pure hard binding', () => {
  const WALNUT = { specials: ['WALNUT'] };
  test('(e) a dining line takes neither free on-hand stock nor a stock PO', async () => {
    expect(computeVariantKey('dining', WALNUT)).not.toBe('');
    const res = await run(1, {
      code: 'AN-DINING LEG', category: 'DINING',
      so: [soLine('d', 'HC-SO-4', '2027-01-10', { group: 'dining', code: 'AN-DINING LEG', variants: WALNUT })],
      po: [poLine('stk', 'HC-PO-STK', '2026-12-30', { group: 'dining', code: 'AN-DINING LEG', variants: WALNUT })],
      lots: [{ id: 'lot1', warehouse_id: 'KL', item_code: 'AN-DINING LEG', variant_key: computeVariantKey('dining', WALNUT), batch_no: null, qty_remaining: 3, received_at: '2026-11-01' }],
    });
    expect(lineOf(res, 'd')).toMatchObject({ source: 'shortage', stockQty: 0, poNumber: null, shortageQty: 1 });
  });

  test('a Houzs bedframe still takes the same free on-hand stock once it carries a DS number (soft binding stays)', async () => {
    const res = await run(1, {
      so: [soLine('b', 'HC-SO-5', '2027-01-10')],
      lots: [{ id: 'lot1', warehouse_id: 'KL', item_code: 'CODY-(Q)', variant_key: computeVariantKey('bedframe', RED), batch_no: 'HC-DS001', qty_remaining: 3, received_at: '2026-11-01' }],
    });
    expect(lineOf(res, 'b')).toMatchObject({ source: 'stock', stockQty: 1, shortageQty: 0 });
  });
});

describe('Houzs free on-hand stock covers only with a DS number (owner 2026-12-16)', () => {
  const freeLot = (batch: string | null, wh = 'KL') => ({ id: `lot-${batch ?? 'none'}-${wh}`, warehouse_id: wh, item_code: 'CODY-(Q)', variant_key: computeVariantKey('bedframe', RED), batch_no: batch, qty_remaining: 1, received_at: '2026-11-01' });
  test('Houzs free lot without a DS number (un-batched or a stock PO batch) is not cover', async () => {
    for (const batch of [null, 'HC-PO-STK']) {
      const res = await run(1, { so: [soLine('b', 'HC-SO-5', '2027-01-10')], lots: [freeLot(batch)] });
      expect(lineOf(res, 'b')).toMatchObject({ source: 'shortage', stockQty: 0, shortageQty: 1 });
    }
  });
  test('the same lot with a DS number is cover', async () => {
    const res = await run(1, { so: [soLine('b', 'HC-SO-5', '2027-01-10')], lots: [freeLot('HC-DS007')] });
    expect(lineOf(res, 'b')).toMatchObject({ source: 'stock', stockQty: 1, shortageQty: 0 });
  });
  test('a DS piece goes to the queue-first line of its warehouse only', async () => {
    const res = await run(1, {
      so: [soLine('late', 'HC-SO-7', '2027-02-10'), soLine('early', 'HC-SO-6', '2027-01-10')],
      lots: [freeLot('HC-DS008')],
    });
    expect(lineOf(res, 'early')).toMatchObject({ source: 'stock', stockQty: 1 });
    expect(lineOf(res, 'late')).toMatchObject({ source: 'shortage', stockQty: 0 });
  });
  test('a DS piece in another warehouse is not cover', async () => {
    const res = await run(1, { so: [soLine('b', 'HC-SO-5', '2027-01-10')], lots: [freeLot('HC-DS009', 'BALAKONG')] });
    expect(lineOf(res, 'b')).toMatchObject({ source: 'shortage', stockQty: 0, shortageQty: 1 });
  });
  test('2990: a free lot without a DS number still covers', async () => {
    const w = world(2, { so: [soLine('b', '2990-SO-5', '2027-01-10')], lots: [freeLot(null)] });
    const balances = fakeSb({ x: [{ company_id: 2, item_code: 'CODY-(Q)', warehouse_id: 'KL', variant_key: computeVariantKey('bedframe', RED), qty: 1 }] });
    const sb = { from: (t: string) => (t === 'inventory_balances' ? balances.from('x') : w.from(t)) };
    const res = await computeMrp(sb as unknown as SbArg, { catFilter: null, whFilter: null, includeUndated: true, companyId: 2, leadBuffers: NO_BUFFERS });
    expect(lineOf(res, 'b')).toMatchObject({ source: 'stock', stockQty: 1, shortageQty: 0 });
  });
});

describe('(f) 2990 unchanged', () => {
  test('2990 bedframe stays pooled: the stock PO goes to the earliest line, as before', async () => {
    const res = await run(2, {
      so: [soLine('late', '2990-SO-2', '2027-02-01'), soLine('early', '2990-SO-3', '2027-01-05')],
      po: [poLine('stk', '2990-PO-STK', '2026-12-30')],
    });
    expect(lineOf(res, 'early')).toMatchObject({ source: 'po', poNumber: '2990-PO-STK' });
    expect(lineOf(res, 'late').shortageQty).toBe(1);
  });

  test('2990 dining with no PO of its own reads no stock PO', async () => {
    const res = await run(2, {
      code: 'DINING CHAIR', category: 'DINING',
      so: [soLine('d', '2990-SO-4', '2027-01-10', { group: 'dining', code: 'DINING CHAIR', variants: {} })],
      po: [poLine('stk', '2990-PO-STK', '2026-12-30', { group: 'dining', code: 'DINING CHAIR', variants: {} })],
    });
    expect(lineOf(res, 'd')).toMatchObject({ source: 'shortage', shortageQty: 1 });
  });

  test('2990 dining qty cut below its own PO: the open excess stays on that PO, MRP output unchanged (no Houzs qty-cut freeing)', async () => {
    const dining = { group: 'dining', code: 'DINING CHAIR', variants: {} };
    const res = await run(2, {
      code: 'DINING CHAIR', category: 'DINING',
      so: [soLine('d', '2990-SO-4', '2027-01-10', { ...dining, qty: 1 })],
      po: [poLine('own', '2990-PO-OWN', '2026-12-30', { ...dining, qty: 3, soItemId: 'd' })],
    });
    expect(lineOf(res, 'd')).toMatchObject({ source: 'po', poNumber: '2990-PO-OWN', shortageQty: 0 });
    const sku = res.skus.find((x) => x.lines.some((l) => l.soItemId === 'd'))!;
    expect(JSON.stringify(sku)).not.toContain('stockPo');
    expect(res.skus.flatMap((x) => x.lines).length).toBe(1);
    expect(sku).toMatchObject({ poOutstanding: 3 });
  });
});
