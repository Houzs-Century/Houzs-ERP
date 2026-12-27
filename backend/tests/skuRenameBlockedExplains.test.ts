// HC-0298: renaming a SKU onto a code a supplier is already bound under hit the
// one-binding-per-supplier-per-item index and came back as a 500 with raw
// Postgres text. A blocked rename now says what blocks it, names the record to
// open, and renames nothing. Codes and suppliers are made up.
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { patchMfgProductHandler } from '../src/scm/routes/mfg-products';
import { SEEDED_ITEM_GROUPS } from '../src/scm/lib/fake-item-groups';

type Row = Record<string, unknown>;
type Unique = Record<string, string[]>;

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private op: 'select' | 'update' | 'insert' = 'select';
  private patch: Row = {};
  private inserted: Row[] = [];
  constructor(private rows: Row[], private unique: string[] | undefined) {}
  select() { return this; }
  limit() { return this; }
  order() { return this; }
  range() { return this; }
  filter(col: string, _op: 'in', list: string) { return this.in(col, [...list.matchAll(/"((?:[^"\\]|\\.)*)"|([^(),"]+)/g)].map((m) => m[1] ?? m[2])); }
  update(p: Row) { this.op = 'update'; this.patch = p; return this; }
  insert(p: Row | Row[]) { this.op = 'insert'; this.inserted = Array.isArray(p) ? p : [p]; return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) === String(val)); return this; }
  in(col: string, vals: unknown[]) { const s = new Set(vals.map(String)); this.preds.push((r) => s.has(String(r[col]))); return this; }
  neq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) !== String(val)); return this; }
  private run(): { data: Row[]; error: { code: string; message: string } | null } {
    if (this.op === 'insert') { this.rows.push(...this.inserted); return { data: this.inserted, error: null }; }
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.op === 'update') {
      if (this.unique) {
        const key = (r: Row) => this.unique!.map((k) => String(r[k])).join('|');
        const after = this.rows.map((r) => (hit.includes(r) ? { ...r, ...this.patch } : r));
        if (new Set(after.map(key)).size < after.length) {
          return { data: [], error: { code: '23505', message: 'duplicate key value violates unique constraint "x_uq"' } };
        }
      }
      for (const r of hit) Object.assign(r, this.patch);
    }
    return { data: hit, error: null };
  }
  maybeSingle() { const { data, error } = this.run(); return Promise.resolve({ data: data[0] ?? null, error }); }
  then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) {
    const { data, error } = this.run();
    return Promise.resolve({ data, count: data.length, error }).then(res, rej);
  }
}

const OLD = 'AKEMI DREAM MATT (Q)';
const NEW = 'DREAM MATT (Q)';

function app(seed: { bindings: Row[]; lots?: Row[]; otherSku?: boolean }) {
  const base = { company_id: 1, model_id: null, base_price_sen: null, price1_sen: null, cost_price_sen: null, cost_pct_bp: null, category: 'MATTRESS' };
  const tables: Record<string, Row[]> = {
    acc_item_groups: SEEDED_ITEM_GROUPS(),
    mfg_products: [
      { ...base, id: 'sku-1', code: OLD, name: 'DREAM MATT (Q)' },
      ...(seed.otherSku ? [{ ...base, id: 'sku-2', code: NEW, name: 'DREAM MATT (Q)' }] : []),
    ],
    suppliers: [
      { id: 'sup-a', company_id: 1, code: 'S-A', name: 'Alpha Bedding' },
      { id: 'sup-b', company_id: 1, code: 'S-B', name: 'Beta Foam' },
    ],
    supplier_material_bindings: seed.bindings,
    inventory_lots: seed.lots ?? [],
    master_price_history: [],
  };
  const unique: Unique = {
    supplier_material_bindings: ['company_id', 'supplier_id', 'material_kind', 'item_code'],
    inventory_lots: ['company_id', 'lot_no', 'item_code'],
  };
  const h = new Hono();
  h.use('*', async (c, next) => {
    c.set('supabase' as never, { from: (t: string) => new FakeQuery((tables[t] ||= []), unique[t]) } as never);
    c.set('companyId' as never, 1 as never);
    c.set('user' as never, { id: 'u1' } as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(['*']) } as never);
    await next();
  });
  h.patch('/mfg-products/:id', patchMfgProductHandler as never);
  const rename = () => h.request('/mfg-products/sku-1', {
    method: 'PATCH', body: JSON.stringify({ code: NEW }), headers: { 'content-type': 'application/json' },
  });
  return { rename, tables };
}

const binding = (id: string, supplier: string, code: string, company = 1) => ({
  id, company_id: company, supplier_id: supplier, material_kind: 'mfg_product', item_code: code,
});

describe('a SKU rename onto a code a supplier is already bound under', () => {
  test('is refused with the supplier to open, and nothing is renamed', async () => {
    const { rename, tables } = app({ bindings: [binding('b-old', 'sup-a', OLD), binding('b-new', 'sup-a', NEW)] });
    const res = await rename();
    expect(res.status).toBe(409);
    const body = await res.json() as { error: string; reason: string; conflicts: unknown[] };
    expect(body.error).toBe('rename_binding_conflict');
    expect(body.conflicts).toEqual([{ supplierId: 'sup-a', supplierName: 'Alpha Bedding', bindingId: 'b-new', itemCode: NEW }]);
    expect(body.reason).toContain('Alpha Bedding');
    expect(body.reason).not.toMatch(/violates|constraint|23505/);
    expect(tables.mfg_products[0].code).toBe(OLD);
    expect(tables.supplier_material_bindings.map((b) => b.item_code)).toEqual([OLD, NEW]);
  });

  test('another supplier or another company under the new code does not block it', async () => {
    const { rename, tables } = app({
      bindings: [binding('b-old', 'sup-a', OLD), binding('b-new', 'sup-b', NEW), binding('b-co2', 'sup-a', NEW, 2)],
    });
    expect((await rename()).status).toBe(200);
    expect(tables.mfg_products[0].code).toBe(NEW);
    expect(tables.supplier_material_bindings.find((b) => b.id === 'b-old')?.item_code).toBe(NEW);
  });
});

describe('the other refusals name what blocks the rename', () => {
  test('a code another SKU uses carries that SKU', async () => {
    const res = await app({ bindings: [], otherSku: true }).rename();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: 'duplicate_code', existingSku: { id: 'sku-2', code: NEW } });
  });

  test('a unique clash further down the cascade is a plain 409, not a 500 with database text', async () => {
    const { rename, tables } = app({
      bindings: [],
      lots: [
        { id: 'l1', company_id: 1, lot_no: 'L1', item_code: OLD },
        { id: 'l2', company_id: 1, lot_no: 'L1', item_code: NEW },
      ],
    });
    const res = await rename();
    expect(res.status).toBe(409);
    const body = await res.json() as { error: string; reason: string };
    expect(body.error).toBe('rename_code_taken');
    expect(body.reason).toContain('stock lot');
    expect(body.reason).not.toMatch(/violates|constraint/);
    expect(tables.mfg_products[0].code).toBe(OLD);
  });
});
