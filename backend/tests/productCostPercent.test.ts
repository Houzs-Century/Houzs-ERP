// A product costed at a % of what it sells for (owner 2026-12-10): one generic
// SKU stands for many products at many prices, so no fixed cost fits it.
// 「它其实有很多种产品，所以这一个它只能设百分比」. The rules: a fixed cost OR a %,
// never both, never a sofa; a line costs its selling amount after discount x
// the %, keeps that % through later edits, and a later change of the product's
// % moves no order already costed. Finance can type one line's own cost (owner
// 2026-12-16), which then stands in for the %. Figures are made up.
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { linePctBp, pctLineFill } from '../scripts/lib/so-line-unit-cost.mjs';
import { batchImportMfgProductsHandler, patchMfgProductHandler } from '../src/scm/routes/mfg-products';
import { recomputeTotals } from '../src/scm/routes/mfg-sales-orders';
import {
  hasFixedCost, isCostPctBp, lineCostAtPctSen, pctAfterLineEdit, pctLineCostSen, productCostPctBp, typedCostAfterLineEdit, typedCostSenOf, unitCostAtPctSen,
} from '../src/scm/lib/so-line-cost-pct';
import { AUDIT_FINANCE_FIELDS, SO_ITEM_FINANCE_KEYS } from '../src/scm/lib/finance-keys';
import { soLineFieldChanges } from '../src/scm/lib/so-line-audit-diff';
import { updateAffectsAllocation } from '../src/scm/lib/so-line-allocation-inputs';
import { priceLineEdit } from '../src/scm/lib/so-line-edit-cost';
import { SEEDED_ITEM_GROUPS } from '../src/scm/lib/fake-item-groups';

const product = (over: Record<string, unknown>) => ({
  category: 'OTHERS', cost_pct_bp: null, base_price_sen: null, price1_sen: null, cost_price_sen: null, ...over,
}) as Parameters<typeof productCostPctBp>[0];

describe('the cost % rules', () => {
  test('a % is a whole number of basis points above 0 and at most 100%', () => {
    expect(isCostPctBp(5000)).toBe(true);
    expect(isCostPctBp(10000)).toBe(true);
    expect(isCostPctBp(1)).toBe(true);
    expect([0, -5, 10001, 12.5, '5000', null, undefined].map(isCostPctBp)).toEqual([false, false, false, false, false, false, false]);
  });

  test('a product costs its % only with no fixed cost, and never a sofa', () => {
    expect(productCostPctBp(product({ cost_pct_bp: 5000 }))).toBe(5000);
    expect(productCostPctBp(product({ cost_pct_bp: 5000, category: 'SOFA' }))).toBeNull();
    expect(productCostPctBp(product({ cost_pct_bp: 5000, base_price_sen: 30800 }))).toBeNull();
    expect(productCostPctBp(product({ cost_pct_bp: 5000, price1_sen: 100 }))).toBeNull();
    expect(productCostPctBp(product({ cost_pct_bp: 5000, cost_price_sen: 100 }))).toBeNull();
    expect(productCostPctBp(product({ cost_pct_bp: 5000, base_price_sen: 0 }))).toBe(5000);
    expect(productCostPctBp(product({}))).toBeNull();
    expect(productCostPctBp(null)).toBeNull();
    expect(hasFixedCost({ base_price_sen: null, price1_sen: 0, cost_price_sen: null })).toBe(false);
  });

  test('a line costs its selling amount after discount x the %', () => {
    expect(lineCostAtPctSen(400000, 5000)).toBe(200000);
    expect(lineCostAtPctSen(420000, 5000)).toBe(210000);
    expect(lineCostAtPctSen(333, 5000)).toBe(167);
    expect(lineCostAtPctSen(0, 5000)).toBe(0);
    expect(lineCostAtPctSen(-500, 5000)).toBe(0);
    expect(unitCostAtPctSen(300000, 3, 5000)).toBe(50000);
    expect(unitCostAtPctSen(300000, 0, 5000)).toBe(150000);
  });

  test('after an edit a line keeps its own % while it stays the same product', () => {
    const edit = (over: Partial<Parameters<typeof pctAfterLineEdit>[0]>) => pctAfterLineEdit({
      linePctBp: null, codeBefore: 'DT-TOP', codeAfter: 'DT-TOP', lineHasCost: true, productPctBp: null, ...over,
    });
    expect(edit({ linePctBp: 5000, productPctBp: 4000 })).toBe(5000);
    // A fixed-cost line keeps its fixed cost though the product now has a %.
    expect(edit({ productPctBp: 4000 })).toBeNull();
    // A line with no cost yet takes the product's %.
    expect(edit({ lineHasCost: false, productPctBp: 4000 })).toBe(4000);
    // Moved to another product: that product's rule.
    expect(edit({ linePctBp: 5000, codeAfter: 'DT-TOP-2', productPctBp: 4000 })).toBe(4000);
    expect(edit({ linePctBp: 5000, codeAfter: 'DT-TOP-2', productPctBp: null })).toBeNull();
    // A side flip is the same product.
    expect(edit({ linePctBp: 5000, codeBefore: 'X-LHF', codeAfter: 'X-RHF', productPctBp: null })).toBe(5000);
  });

  test('a typed cost stands in for the %, RM 0 included', () => {
    expect([198000, 0, null, undefined, -1, 12.5, '198000'].map(typedCostSenOf)).toEqual([198000, 0, null, null, null, null, null]);
    expect(pctLineCostSen(198000, 399000, 5500)).toBe(198000);
    expect(pctLineCostSen(0, 399000, 5500)).toBe(0);
    expect(pctLineCostSen(null, 399000, 5500)).toBe(219450);
  });

  test('a typed cost stays through an edit of the same product and goes with another', () => {
    const edit = (over: Partial<Parameters<typeof typedCostAfterLineEdit>[0]>) => typedCostAfterLineEdit({
      typedSen: 198000, codeBefore: 'DT-TOP', codeAfter: 'DT-TOP', qtyBefore: 1, qtyAfter: 1, ...over,
    });
    // Nothing to write: a cost typed meanwhile is not put back.
    expect(edit({})).toEqual({ sen: 198000, write: {} });
    expect(edit({ typedSen: null })).toEqual({ sen: null, write: {} });
    expect(edit({ codeBefore: 'X-LHF', codeAfter: 'X-RHF' })).toEqual({ sen: 198000, write: {} });
    // By the piece when the quantity moves.
    expect(edit({ qtyAfter: 2 })).toEqual({ sen: 396000, write: { cost_typed_sen: 396000 } });
    expect(edit({ qtyBefore: 3, qtyAfter: 1 })).toEqual({ sen: 66000, write: { cost_typed_sen: 66000 } });
    expect(edit({ typedSen: 0, qtyAfter: 2 })).toEqual({ sen: 0, write: {} });
    expect(edit({ codeAfter: 'DT-OTHER' })).toEqual({ sen: null, write: { cost_typed_sen: null } });
    expect(edit({ typedSen: null, codeAfter: 'DT-OTHER' })).toEqual({ sen: null, write: { cost_typed_sen: null } });
  });

  test('a typed cost is hidden like every cost, recorded as the line\'s cost, and moves no stock', () => {
    expect(SO_ITEM_FINANCE_KEYS).toContain('cost_typed_sen');
    const moved = soLineFieldChanges({ cost_typed_sen: 198000, line_cost_sen: 198000 }, { cost_typed_sen: 396000, line_cost_sen: 396000 });
    expect(moved).toEqual([{ field: 'lineCostSen', from: 198000, to: 396000 }]);
    expect(AUDIT_FINANCE_FIELDS.has('lineCostSen')).toBe(true);
    expect(updateAffectsAllocation(['cost_typed_sen', 'cost_pct_bp'])).toBe(false);
  });
});

/* priceLineEdit on the order's opening day (no company in the context: no
   change window). The client sends the line's stored unit cost on every edit,
   as the desktop editor does, so a % line must not read it as an override. */
function editCtx() {
  return { get: () => undefined, req: { raw: new Request('http://test/edit') } } as never;
}
function productsSb(rows: Array<Record<string, unknown>>) {
  return {
    from: () => {
      let code = '';
      const b: Record<string, unknown> = {};
      b.select = () => b;
      b.eq = (col: string, v: unknown) => { if (col === 'code') code = String(v); return b; };
      b.maybeSingle = () => Promise.resolve({ data: rows.find((r) => r.code === code) ?? null, error: null });
      return b;
    },
  };
}
const line = (over: Record<string, unknown>) => ({
  item_code: 'DT-TOP', item_group: 'others', variants: null, qty: 1, unit_cost_sen: 200000, total_sen: 400000, cost_pct_bp: 5000, cost_typed_sen: null, ...over,
}) as Parameters<typeof priceLineEdit>[3]['prev'];

describe('a line edit costs a % line at its own %', () => {
  const sb = productsSb([
    { code: 'DT-TOP', category: 'OTHERS', cost_pct_bp: 4000, base_price_sen: null, price1_sen: null, cost_price_sen: null },
    { code: 'DT-FIXED', category: 'OTHERS', cost_pct_bp: null, base_price_sen: 90000, price1_sen: null, cost_price_sen: null },
  ]);
  type EditArgs = Parameters<typeof priceLineEdit>[3];
  const args = (prev: EditArgs['prev'], over: Partial<EditArgs>): EditArgs => ({
    prev, explicitUnitCostSen: Number(prev.unit_cost_sen), newItemCode: null, qty: 1, unit: 400000, discount: 0,
    itemCodeAfter: String(prev.item_code), itemGroupAfter: 'others', variantsAfter: null, recomputed: null, ...over,
  });

  test('a new selling price re-costs at the order-date %, not the product\'s % today', async () => {
    const out = await priceLineEdit(sb, editCtx(), 'SO-1', args(line({}), { unit: 420000 }));
    expect(out).toMatchObject({ lineCost: 210000, unitCost: 210000, costPctBp: 5000, costDay: null });
  });

  test('a discount and a quantity re-cost at the % of the new selling amount', async () => {
    const out = await priceLineEdit(sb, editCtx(), 'SO-1', args(line({}), { qty: 2, unit: 400000, discount: 100000 }));
    expect(out).toMatchObject({ lineCost: 350000, unitCost: 175000, costPctBp: 5000 });
  });

  test('a line moved to a % product takes that product\'s %', async () => {
    const prev = line({ item_code: 'DT-OLD', unit_cost_sen: 50000, cost_pct_bp: null });
    const out = await priceLineEdit(sb, editCtx(), 'SO-1', args(prev, { itemCodeAfter: 'DT-TOP', newItemCode: 'DT-TOP' }));
    expect(out).toMatchObject({ lineCost: 160000, costPctBp: 4000 });
  });

  test('a % line moved to a fixed-cost product leaves the %', async () => {
    const out = await priceLineEdit(sb, editCtx(), 'SO-1', args(line({}), {
      itemCodeAfter: 'DT-FIXED', newItemCode: 'DT-FIXED', explicitUnitCostSen: 0,
      recomputed: { unit_cost_sen: 90000 } as never,
    }));
    expect(out).toMatchObject({ unitCost: 90000, lineCost: 90000, costPctBp: null });
  });

  test('a fixed-cost line keeps its cost though its product has a % now', async () => {
    const out = await priceLineEdit(sb, editCtx(), 'SO-1', args(line({ unit_cost_sen: 120000, cost_pct_bp: null }), { explicitUnitCostSen: 0 }));
    expect(out).toMatchObject({ unitCost: 120000, lineCost: 120000, costPctBp: null });
  });

  test('a line sold before its product had any cost takes the product\'s %', async () => {
    const out = await priceLineEdit(sb, editCtx(), 'SO-1', args(line({ unit_cost_sen: 0, cost_pct_bp: null }), { explicitUnitCostSen: 0 }));
    expect(out).toMatchObject({ lineCost: 160000, costPctBp: 4000 });
  });

  test('a cost typed by Finance stays through a new price and follows the quantity', async () => {
    const typed = line({ unit_cost_sen: 180000, cost_typed_sen: 180000 });
    expect(await priceLineEdit(sb, editCtx(), 'SO-1', args(typed, { unit: 450000 })))
      .toMatchObject({ lineCost: 180000, unitCost: 180000, costPctBp: 5000, typedWrite: {} });
    expect(await priceLineEdit(sb, editCtx(), 'SO-1', args(typed, { qty: 2 })))
      .toMatchObject({ lineCost: 360000, unitCost: 180000, costPctBp: 5000, typedWrite: { cost_typed_sen: 360000 } });
  });

  test('a typed cost goes when the line moves to another product, a fixed cost included', async () => {
    const typed = line({ item_code: 'DT-OLD', unit_cost_sen: 180000, cost_typed_sen: 180000 });
    expect(await priceLineEdit(sb, editCtx(), 'SO-1', args(typed, { itemCodeAfter: 'DT-TOP', newItemCode: 'DT-TOP' })))
      .toMatchObject({ lineCost: 160000, costPctBp: 4000, typedWrite: { cost_typed_sen: null } });
    expect(await priceLineEdit(sb, editCtx(), 'SO-1', args(typed, {
      itemCodeAfter: 'DT-FIXED', newItemCode: 'DT-FIXED', explicitUnitCostSen: 0, recomputed: { unit_cost_sen: 90000 } as never,
    }))).toMatchObject({ lineCost: 90000, costPctBp: null, typedWrite: { cost_typed_sen: null } });
  });
});

/* Chainable supabase stub, as in soMarginFields.test.ts. */
function makeSb(lines: Array<Record<string, unknown>>) {
  const updates: Array<{ table: string; patch: Record<string, unknown>; eqs: Array<[string, unknown]> }> = [];
  const makeBuilder = (table: string): unknown => {
    let current: { table: string; patch: Record<string, unknown>; eqs: Array<[string, unknown]> } | null = null;
    const result = () => (table === 'mfg_sales_order_items' ? { data: lines.map((l) => ({ ...l })), error: null } : { data: [], error: null });
    const builder: any = new Proxy(() => undefined, {
      get(_t, prop: string) {
        if (prop === 'then') return (onFulfilled: (v: unknown) => unknown) => Promise.resolve(result()).then(onFulfilled);
        if (prop === 'single' || prop === 'maybeSingle') return () => Promise.resolve({ data: null, error: null });
        return (...a: unknown[]) => {
          if (prop === 'update') { current = { table, patch: (a[0] ?? {}) as Record<string, unknown>, eqs: [] }; updates.push(current); }
          if (prop === 'eq' && current) current.eqs.push([String(a[0]), a[1]]);
          return builder;
        };
      },
    });
    return builder;
  };
  return { sb: { from: (t: string) => makeBuilder(t), rpc: () => Promise.resolve({ data: null, error: null }) }, updates };
}

describe('every save keeps a % line at its own %', () => {
  test('a line whose selling amount moved is re-costed and the header sums it', async () => {
    const { sb, updates } = makeSb([
      { id: 'top', item_code: 'DT-TOP', item_group: 'others', variants: null, qty: 1, total_sen: 420000, line_cost_sen: 200000, line_margin_sen: 220000, cost_pct_bp: 5000 },
      { id: 'chair', item_code: 'DC-1', item_group: 'others', variants: null, qty: 6, total_sen: 0, line_cost_sen: 0, line_margin_sen: 0, cost_pct_bp: null },
      { id: 'mat', item_code: 'M-1(K)', item_group: 'mattress', variants: null, qty: 1, total_sen: 100000, line_cost_sen: 40000, line_margin_sen: 60000, cost_pct_bp: null },
    ]);
    await recomputeTotals(sb, 'SO-1', { get: () => undefined } as never);
    const lineWrites = updates.filter((u) => u.table === 'mfg_sales_order_items')
      .map((u) => ({ id: u.eqs.find(([k]) => k === 'id')?.[1], ...u.patch }));
    expect(lineWrites).toEqual([{ id: 'top', unit_cost_sen: 210000, line_cost_sen: 210000, line_margin_sen: 210000 }]);
    const head = updates.find((u) => u.table === 'mfg_sales_orders' && 'total_cost_sen' in u.patch)?.patch;
    expect(head).toMatchObject({ total_cost_sen: 250000, total_margin_sen: 270000 });
  });

  test('a line with a typed cost keeps it, and the header sums the typed cost', async () => {
    const top = { id: 'top', item_code: 'DT-TOP', item_group: 'others', variants: null, qty: 1, total_sen: 420000, cost_pct_bp: 5000 };
    const moved = makeSb([{ ...top, line_cost_sen: 210000, line_margin_sen: 210000, cost_typed_sen: 198000 }]);
    await recomputeTotals(moved.sb, 'SO-1', { get: () => undefined } as never);
    expect(moved.updates.find((u) => u.table === 'mfg_sales_order_items')?.patch)
      .toEqual({ unit_cost_sen: 198000, line_cost_sen: 198000, line_margin_sen: 222000 });
    expect(moved.updates.find((u) => u.table === 'mfg_sales_orders' && 'total_cost_sen' in u.patch)?.patch)
      .toMatchObject({ total_cost_sen: 198000, total_margin_sen: 222000 });

    const free = makeSb([{ ...top, line_cost_sen: 210000, line_margin_sen: 210000, cost_typed_sen: 0 }]);
    await recomputeTotals(free.sb, 'SO-1', { get: () => undefined } as never);
    expect(free.updates.find((u) => u.table === 'mfg_sales_order_items')?.patch)
      .toEqual({ unit_cost_sen: 0, line_cost_sen: 0, line_margin_sen: 420000 });
  });

  test('a % line already at its % is not written', async () => {
    const { sb, updates } = makeSb([
      { id: 'top', item_code: 'DT-TOP', item_group: 'others', variants: null, qty: 1, total_sen: 400000, line_cost_sen: 200000, line_margin_sen: 200000, cost_pct_bp: 5000 },
    ]);
    await recomputeTotals(sb, 'SO-1', { get: () => undefined } as never);
    expect(updates.filter((u) => u.table === 'mfg_sales_order_items')).toEqual([]);
  });
});

describe('the nightly fill costs an RM 0 line at its product\'s %', () => {
  const p = { code: 'DT-TOP', category: 'OTHERS', cost_pct_bp: 5000, base_price_sen: null, price1_sen: null, cost_price_sen: null };
  test('a line with no cost takes the product\'s % of its selling amount', () => {
    expect(pctLineFill({ total_sen: 400000, qty: 1, cost_pct_bp: null }, p)).toEqual({ pct: 5000, lc: 200000, uc: 200000 });
    // Database numbers can arrive as text.
    expect(pctLineFill({ total_sen: '300000', qty: 3, cost_pct_bp: null }, { ...p, cost_pct_bp: 5000, base_price_sen: '0' })).toEqual({ pct: 5000, lc: 150000, uc: 50000 });
  });
  test('a line that carries a %, a fixed-cost product and a sofa are left alone', () => {
    expect(pctLineFill({ total_sen: 0, qty: 1, cost_pct_bp: 5000 }, p)).toBeNull();
    expect(linePctBp({ cost_pct_bp: 5000 })).toBe(5000);
    expect(linePctBp({ cost_pct_bp: null })).toBeNull();
    expect(pctLineFill({ total_sen: 400000, qty: 1, cost_pct_bp: null }, { ...p, base_price_sen: 90000 })).toBeNull();
    expect(pctLineFill({ total_sen: 400000, qty: 1, cost_pct_bp: null }, { ...p, category: 'SOFA' })).toBeNull();
    expect(pctLineFill({ total_sen: 400000, qty: 1, cost_pct_bp: null }, undefined)).toBeNull();
  });
});

/* Products save, through the exported handler with a fake scm client (as in
   skuCategoryChangeAndImport.test.ts). */
type Row = Record<string, unknown>;
class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'insert' = 'select';
  private patch: Row = {};
  private inserted: Row[] = [];
  constructor(private rows: Row[]) {}
  select() { return this; }
  limit() { return this; }
  order() { return this; }
  update(p: Row) { this.op = 'update'; this.patch = p; return this; }
  insert(p: Row | Row[]) { this.op = 'insert'; this.inserted = Array.isArray(p) ? p : [p]; return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) === String(val)); return this; }
  in(col: string, vals: unknown[]) { const s = new Set(vals.map(String)); this.preds.push((r) => s.has(String(r[col]))); return this; }
  neq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) !== String(val)); return this; }
  private run(): Row[] {
    if (this.op === 'insert') { this.rows.push(...this.inserted); return this.inserted; }
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') for (const r of hit) Object.assign(r, this.patch);
    return hit;
  }
  maybeSingle() { return Promise.resolve({ data: this.run()[0] ?? null, error: null }); }
  then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
    const hit = this.run();
    return Promise.resolve({ data: hit, count: hit.length, error: null }).then(res, rej);
  }
}

function productsApp() {
  const base = { company_id: 1, model_id: null, base_price_sen: null, price1_sen: null, cost_price_sen: null, cost_pct_bp: null };
  const tables: Record<string, Row[]> = {
    acc_item_groups: SEEDED_ITEM_GROUPS(),
    mfg_products: [
      { ...base, id: 'top', code: 'DT-TOP', name: 'DINING TABLE TOP', category: 'OTHERS' },
      { ...base, id: 'fixed', code: 'DT-FIXED', name: 'DINING TABLE FIXED', category: 'OTHERS', base_price_sen: 30800 },
      { ...base, id: 'pct', code: 'DT-PCT', name: 'DINING TABLE PCT', category: 'OTHERS', cost_pct_bp: 5000 },
      { ...base, id: 'sofa', code: 'SOFA-1', name: 'SOFA ONE', category: 'SOFA' },
    ],
    master_price_history: [],
  };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, { from: (t: string) => new FakeQuery((tables[t] ||= [])) } as never);
    c.set('companyId' as never, 1 as never);
    c.set('user' as never, { id: 'u1' } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  app.patch('/mfg-products/:id', patchMfgProductHandler as never);
  app.post('/mfg-products/batch-import', batchImportMfgProductsHandler as never);
  const send = (method: string, path: string, body: unknown) => app.request(path, {
    method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  });
  const sku = (id: string) => tables.mfg_products.find((r) => r.id === id)!;
  const history = () => tables.master_price_history.map((h) => ({ field: h.field, from: h.old_value_sen, to: h.new_value_sen }));
  return { send, sku, history };
}

describe('the products save keeps a fixed cost and a % apart', () => {
  test('a % is saved on a product with no fixed cost, and recorded', async () => {
    const { send, sku, history } = productsApp();
    expect((await send('PATCH', '/mfg-products/top', { costPctBp: 5000 })).status).toBe(200);
    expect(sku('top').cost_pct_bp).toBe(5000);
    expect(history()).toEqual([{ field: 'cost_pct_bp', from: null, to: 5000 }]);
  });

  test('a % next to a fixed cost is refused, unless the same save clears the fixed cost', async () => {
    const { send, sku } = productsApp();
    const refused = await send('PATCH', '/mfg-products/fixed', { costPctBp: 5000 });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe('cost_pct_with_fixed_cost');
    expect(sku('fixed')).toMatchObject({ base_price_sen: 30800, cost_pct_bp: null });
    const both = await send('PATCH', '/mfg-products/top', { costPctBp: 5000, basePriceSen: 20000 });
    expect(both.status).toBe(409);
    expect(sku('top')).toMatchObject({ base_price_sen: null, cost_pct_bp: null });
    expect((await send('PATCH', '/mfg-products/fixed', { costPctBp: 5000, basePriceSen: null, price1Sen: null })).status).toBe(200);
    expect(sku('fixed')).toMatchObject({ base_price_sen: null, cost_pct_bp: 5000 });
  });

  test('a fixed cost clears the %, and the % change is recorded', async () => {
    const { send, sku, history } = productsApp();
    expect((await send('PATCH', '/mfg-products/pct', { basePriceSen: 25000 })).status).toBe(200);
    expect(sku('pct')).toMatchObject({ base_price_sen: 25000, cost_pct_bp: null });
    expect(history()).toContainEqual({ field: 'cost_pct_bp', from: 5000, to: null });
  });

  test('a sofa and an out-of-range % are refused', async () => {
    const { send, sku } = productsApp();
    expect((await send('PATCH', '/mfg-products/sofa', { costPctBp: 5000 })).status).toBe(409);
    for (const bad of [0, 10001, 12.5, -1]) {
      expect((await send('PATCH', '/mfg-products/top', { costPctBp: bad })).status).toBe(400);
    }
    expect(sku('sofa').cost_pct_bp).toBeNull();
    expect(sku('top').cost_pct_bp).toBeNull();
  });

  test('a cleared % saves as none', async () => {
    const { send, sku } = productsApp();
    expect((await send('PATCH', '/mfg-products/pct', { costPctBp: null })).status).toBe(200);
    expect(sku('pct').cost_pct_bp).toBeNull();
  });

  test('an import that writes a price clears the %', async () => {
    const { send, sku } = productsApp();
    const res = await send('POST', '/mfg-products/batch-import', { rows: [{ code: 'DT-PCT', base_price_sen: 26000 }] });
    expect(res.status).toBe(200);
    expect(sku('pct')).toMatchObject({ base_price_sen: 26000, cost_pct_bp: null });
  });
});
