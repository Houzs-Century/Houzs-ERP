import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import {
  mfgCatalogHandler,
  productSizeVariantsHandler,
  sofaCombosPosHandler,
  MFG_CATALOG_MODEL_COLS,
  MFG_CATALOG_SKU_COLS,
} from '../src/scm/routes/pos-pools';

/* ────────────────────────────────────────────────────────────────────────────
   /pos-pools — the 2990 POS repoint catalog seam.

   Drives the EXPORTED handlers on a bare Hono app whose middleware injects a
   fake scm supabase + the active companyId (supabaseAuth can't run in the
   harness — same approach as productPickerCompanyScope.test.ts). Pins the four
   claims that matter for a money-facing POS endpoint:
     (a) company isolation both directions,
     (b) the spine filters pos_active but the id/modelId variants must NOT filter
         status/pos_active (a discontinued-but-still-listed sibling has to
         survive so the size picker keeps every size),
     (c) COST never ships — the projection excludes cost columns and the
         per-height cost (seat_height_prices[].priceSen) is stripped,
     (d) the legacy pools map to camelCase and stay company-scoped.
   ──────────────────────────────────────────────────────────────────────────── */

const selects: string[] = [];
const served: Array<{ table: string; rows: Array<Record<string, unknown>> }> = [];

const splitCols = (cols: string) => cols.split(/,\s*(?![^(]*\))/).map((s) => s.trim());

// ── Fake PostgREST query builder — records predicates, applies to canned rows ──
class FakeQuery {
  private preds: Array<(r: Record<string, unknown>) => boolean> = [];
  private _range: [number, number] | null = null;
  private cols = '';
  constructor(private table: string, private data: DataSet) {}
  private get rows() { return this.data[this.table] ?? []; }
  select(cols?: string) { this.cols = cols ?? ''; selects.push(this.cols); return this; }
  private project(row: Record<string, unknown>) {
    return Object.fromEntries(splitCols(this.cols).map((col) => {
      const embed = /^product_models\((.*)\)$/.exec(col);
      if (!embed) return [col, row[col] ?? null];
      const model = (this.data.product_models ?? []).find((m) => m.id === row.model_id);
      return ['product_models', model ? Object.fromEntries(splitCols(embed[1]!).map((k) => [k, model[k] ?? null])) : null];
    }));
  }
  order() { return this; }
  or() { return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => String(r[col]) === String(val)); return this; }
  in(col: string, vals: unknown[]) { const s = new Set(vals.map(String)); this.preds.push((r) => s.has(String(r[col]))); return this; }
  not(col: string, op: string, val: unknown) {
    if (op === 'is' && val === null) this.preds.push((r) => r[col] != null);
    return this;
  }
  is(col: string, val: unknown) {
    this.preds.push((r) => (val === null ? r[col] == null : String(r[col]) === String(val)));
    return this;
  }
  private apply() {
    let out = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this._range) out = out.slice(this._range[0], this._range[1] + 1);
    return out;
  }
  range(from: number, to: number) { this._range = [from, to]; return this; }
  then(res: (v: { data: unknown[]; error: null }) => unknown, rej?: (e: unknown) => unknown) {
    const rows = this.apply().map((r) => this.project(r));
    served.push({ table: this.table, rows });
    return Promise.resolve({ data: rows, error: null as null }).then(res, rej);
  }
}

type DataSet = Record<string, Array<Record<string, unknown>>>;
function fakeSupabase(data: DataSet) {
  return { from: (table: string) => new FakeQuery(table, data) };
}

function fixture(): DataSet {
  return {
    mfg_products: [
      // company 1 (Houzs) — must never leak into a company-2 read
      { id: 'h1', code: 'H-1', name: 'Houzs A', category: 'SOFA', status: 'ACTIVE', pos_active: true, company_id: 1, model_id: 'hm1', base_model: 'HB1', sell_price_sen: 100000 },
      // company 2 (2990) — the pos_active spine member, carries the embed + seat heights
      {
        id: 'x1', code: 'X-1', name: '2990 A', category: 'SOFA', status: 'ACTIVE', pos_active: true, company_id: 2,
        model_id: 'xm1', base_model: 'XB1', sell_price_sen: 200000, pwp_price_sen: 180000, pos_tier_prices: { PRICE_4: { sellingPriceSen: 299000 } }, retail_product_id: null,
        seat_height_prices: [{ height: 'S', priceSen: 50000, sellingPriceSen: 70000, tier: 'PRICE_1' }],
      },
      // company 2 — ACTIVE but pos_active=false (excluded from spine, kept by modelId)
      { id: 'x2', code: 'X-2', name: '2990 hidden', category: 'SOFA', status: 'ACTIVE', pos_active: false, company_id: 2, model_id: 'xm1', base_model: 'XB1', sell_price_sen: 210000 },
      // company 2 — DISCONTINUED + pos_active=false sibling. Excluded from spine;
      // MUST be returned by ?id / ?modelId (no status/pos_active filter there).
      { id: 'x3', code: 'X-3', name: '2990 discontinued', category: 'SOFA', status: 'INACTIVE', pos_active: false, company_id: 2, model_id: 'xm1', base_model: 'XB1', sell_price_sen: 205000 },
      { id: 'x4', code: 'X-4', name: '2990 orphan', category: 'ACCESSORY', status: 'ACTIVE', pos_active: false, company_id: 2, model_id: null, base_model: 'XO' },
      { id: 'x5', code: 'X-5', name: '2990 on a Houzs Model', category: 'ACCESSORY', status: 'ACTIVE', pos_active: false, company_id: 2, model_id: 'hm1', base_model: 'XF' },
    ],
    product_models: [
      { id: 'xm1', company_id: 2, name: 'XM One', model_code: 'XM1', photo_url: '/product-models/xm1/photo/k.jpg', active: true, allowed_options: { sizes: ['Q'] } },
      { id: 'hm1', company_id: 1, name: 'HM One', model_code: 'HM1', photo_url: null, active: false, allowed_options: null },
    ],
    product_size_variants: [
      { product_id: 'p1', size_id: 'queen', active: true, price: 1500, company_id: 2 },
      { product_id: 'p1', size_id: 'king', active: false, price: 1800, company_id: 2 },
      // other company's variant for the same productId — must not leak
      { product_id: 'p1', size_id: 'queen', active: true, price: 9999, company_id: 1 },
    ],
  };
}

function appFor(companyId: number | null, handler: (c: never) => unknown, path: string) {
  const supabase = fakeSupabase(fixture());
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, supabase as never);
    if (companyId !== null) {
      c.set('companyId' as never, companyId as never);
      c.set('allowedCompanyIds' as never, [1, 2] as never);
    }
    await next();
  });
  app.get(path, handler as never);
  return app;
}

type CatalogRow = { id: string; code: string; seat_height_prices?: unknown; product_models?: unknown };
async function catalog(companyId: number | null, query = ''): Promise<{ rows: CatalogRow[]; res: Response }> {
  const res = await appFor(companyId, mfgCatalogHandler, '/mfg-catalog').request('/mfg-catalog' + query);
  const body = (await res.clone().json()) as { products: CatalogRow[] };
  return { rows: body.products, res };
}

describe('GET /pos-pools/mfg-catalog — spine: company isolation + pos_active gate', () => {
  test('company 2 spine sees ONLY its own pos_active SKUs — not company 1, not the hidden/discontinued siblings', async () => {
    const { rows } = await catalog(2);
    expect(rows.map((r) => r.code).sort()).toEqual(['X-1']);
  });

  test('company 1 spine sees ONLY company 1 — the other direction', async () => {
    const { rows } = await catalog(1);
    expect(rows.map((r) => r.code).sort()).toEqual(['H-1']);
    expect(rows.some((r) => r.code.startsWith('X-'))).toBe(false);
  });

  test('Vary + private cache headers are set so a company switch cannot serve a stale catalogue', async () => {
    const { res } = await catalog(2);
    expect(res.headers.get('vary')).toBe('X-Company-Id');
    expect(res.headers.get('cache-control')).toBe('private, max-age=60');
  });
});

describe('GET /pos-pools/mfg-catalog — id/modelId variants keep discontinued siblings (HARD RULE)', () => {
  test('?id= returns a pos_active=false / INACTIVE row (no status/pos_active filter on the id variant)', async () => {
    const { rows } = await catalog(2, '?id=x3');
    expect(rows.map((r) => r.code)).toEqual(['X-3']);
  });

  test('?modelId= returns ALL siblings of the model incl. hidden + discontinued, company-scoped', async () => {
    const { rows } = await catalog(2, '?modelId=xm1');
    expect(rows.map((r) => r.code).sort()).toEqual(['X-1', 'X-2', 'X-3']);
  });

  test('?modelId= is still company-scoped — company 1 gets none of company 2 model xm1', async () => {
    const { rows } = await catalog(1, '?modelId=xm1');
    expect(rows).toEqual([]);
  });
});

describe('GET /pos-pools/mfg-catalog, ?slim=1 selects only what the web catalogue reads', () => {
  test('slim=1 records the slim select; the default records the full one', async () => {
    selects.length = 0;
    await catalog(2, '?slim=1');
    expect(selects).toEqual(['id, code, name, category, model_id, product_models(active)']);
    selects.length = 0;
    await catalog(2, '?id=x1');
    expect(selects).toEqual([MFG_CATALOG_SKU_COLS, MFG_CATALOG_MODEL_COLS]);
  });
});

describe('GET /pos-pools/mfg-catalog: every field the POS reads, each Model read once', () => {
  const model = '{"id":"xm1","name":"XM One","model_code":"XM1","photo_url":"/product-models/xm1/photo/k.jpg","active":true,"allowed_options":{"sizes":["Q"]}}';
  const x1 = '{"id":"x1","code":"X-1","name":"2990 A","category":"SOFA","description":null,"branding":null,"size_label":null,"size_code":null,' +
    '"sell_price_sen":200000,"pwp_price_sen":180000,"pos_tier_prices":{"PRICE_4":{"sellingPriceSen":299000}},"seat_height_prices":[{"height":"S","sellingPriceSen":70000,"tier":"PRICE_1"}],"included_addons":null,' +
    '"base_model":"XB1","model_id":"xm1","retail_product_id":null,"status":"ACTIVE","pos_active":true,"product_models":' + model + '}';
  const sibling = (id: string, code: string, name: string, price: number, status: string) =>
    `{"id":"${id}","code":"${code}","name":"${name}","category":"SOFA","description":null,"branding":null,"size_label":null,"size_code":null,` +
    `"sell_price_sen":${price},"pwp_price_sen":null,"pos_tier_prices":null,"seat_height_prices":null,"included_addons":null,` +
    `"base_model":"XB1","model_id":"xm1","retail_product_id":null,"status":"${status}","pos_active":false,"product_models":${model}}`;
  const x2 = sibling('x2', 'X-2', '2990 hidden', 210000, 'ACTIVE');
  const x3 = sibling('x3', 'X-3', '2990 discontinued', 205000, 'INACTIVE');

  test.each([
    ['', [x1]],
    ['?id=x1', [x1]],
    ['?modelId=xm1', [x1, x2, x3]],
    ['?baseModel=XB1&category=SOFA', [x1, x2, x3]],
  ])('the response body for "%s" is byte for byte the one the POS already gets', async (query, products) => {
    const { res } = await catalog(2, query);
    expect(await res.text()).toBe(`{"products":[${products.join(',')}]}`);
  });

  test("a SKU pointing at another company's Model gets none of it", async () => {
    const { rows } = await catalog(2, '?baseModel=XF');
    expect(rows.map((r) => r.product_models)).toEqual([null]);
  });

  test('a SKU without a Model still answers product_models null', async () => {
    const { rows } = await catalog(2, '?baseModel=XO');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.product_models).toBeNull();
  });

  test.each(['', '?id=x1', '?modelId=xm1', '?baseModel=XB1&category=SOFA'])('"%s" takes a Model\'s options from the database once, not once per SKU', async (query) => {
    served.length = 0;
    await catalog(2, query);
    const copies = JSON.stringify(served).split('"allowed_options"').length - 1;
    expect(served.find((s) => s.table === 'mfg_products')!.rows.some((r) => 'product_models' in r)).toBe(false);
    expect(copies).toBe(1);
  });

  test('a failed Model read fails the request instead of sending SKUs without their Model', async () => {
    const working = fakeSupabase(fixture());
    const failed = { data: null, error: { message: 'boom' } };
    const failing: Record<string, unknown> = {
      select: () => failing, eq: () => failing, in: () => failing, order: () => failing, range: () => Promise.resolve(failed),
    };
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('supabase' as never, { from: (t: string) => (t === 'product_models' ? failing : working.from(t)) } as never);
      c.set('companyId' as never, 2 as never);
      await next();
    });
    app.get('/mfg-catalog', mfgCatalogHandler as never);
    const res = await app.request('/mfg-catalog');
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: 'load_failed', reason: 'boom' });
  });
});

describe('GET /pos-pools/mfg-catalog — cost never ships (#625)', () => {
  test('the projection excludes cost columns and includes the selling ones', () => {
    for (const cost of ['cost_price_sen', 'base_price_sen', 'price1_sen']) {
      expect(MFG_CATALOG_SKU_COLS + MFG_CATALOG_MODEL_COLS).not.toContain(cost);
    }
    for (const sell of ['sell_price_sen', 'pwp_price_sen', 'retail_product_id']) {
      expect(MFG_CATALOG_SKU_COLS).toContain(sell);
    }
  });

  test('seat_height_prices strips the per-height COST (priceSen) but keeps sellingPriceSen + height + tier', async () => {
    const { rows } = await catalog(2, '?id=x1');
    const shp = rows[0].seat_height_prices as Array<Record<string, unknown>>;
    expect(shp).toHaveLength(1);
    expect(shp[0]).not.toHaveProperty('priceSen');
    expect(shp[0]).toMatchObject({ height: 'S', sellingPriceSen: 70000, tier: 'PRICE_1' });
  });

  test('the product_models hero embed passes through intact', async () => {
    const { rows } = await catalog(2, '?id=x1');
    expect(rows[0].product_models).toMatchObject({ model_code: 'XM1', photo_url: '/product-models/xm1/photo/k.jpg' });
  });
});

describe('GET /pos-pools/product-size-variants — legacy pool: mapping + scope', () => {
  async function variants(companyId: number | null, query: string): Promise<{ rows: Array<Record<string, unknown>>; res: Response }> {
    const res = await appFor(companyId, productSizeVariantsHandler, '/product-size-variants').request('/product-size-variants' + query);
    const body = (await res.clone().json()) as { rows: Array<Record<string, unknown>> };
    return { rows: body.rows, res };
  }

  test('maps snake→camel, defaults pwpPrice null, and stays company-scoped', async () => {
    const { rows } = await variants(2, '?productId=p1');
    expect(rows).toEqual([
      { sizeId: 'queen', active: true, price: 1500, pwpPrice: null },
      { sizeId: 'king', active: false, price: 1800, pwpPrice: null },
    ]);
  });

  test('missing productId returns an empty list (no unscoped dump)', async () => {
    const { rows } = await variants(2, '');
    expect(rows).toEqual([]);
  });
});

describe('GET /pos-pools/sofa-combos — cost-stripped POS combo pricing (#13)', () => {
  const comboData: DataSet = {
    sofa_combo_pricing: [
      // company 1 — must never leak into a company-2 read
      // S has selling; M has ONLY cost (the fallback path)
      { id: 'c-h', company_id: 1, base_model: 'HB', modules: [['A']], tier: 'PRICE_1', customer_id: null, supplier_id: null,
        selling_prices_by_height: { S: 900, M: null }, prices_by_height: { S: 500, M: 1500 }, pwp_prices_by_height: { S: 800 },
        default_free_gifts: null, label: 'H', effective_from: '2020-01-01', created_at: '2020-01-01', updated_at: '2020-01-01', created_by: null, deleted_at: null },
      // company 2 — active master combo. S has selling; M has ONLY cost (fallback path)
      { id: 'c1', company_id: 2, base_model: 'XB', modules: [['A'], ['B']], tier: 'PRICE_1', customer_id: null, supplier_id: null,
        selling_prices_by_height: { S: 2000, M: null }, prices_by_height: { S: 1200, M: 1500 }, pwp_prices_by_height: { S: 1800 },
        default_free_gifts: [], label: 'X1', effective_from: '2020-01-01', created_at: '2020-06-01', updated_at: '2020-06-01', created_by: 'u1', deleted_at: null },
      // company 2 — SAME scope tuple as c1 but OLDER effective_from → reduced out
      // (fixture order mirrors the query's effective_from DESC — first per tuple wins)
      { id: 'c1-old', company_id: 2, base_model: 'XB', modules: [['A'], ['B']], tier: 'PRICE_1', customer_id: null, supplier_id: null,
        selling_prices_by_height: { S: 1 }, prices_by_height: { S: 1 }, pwp_prices_by_height: null,
        default_free_gifts: [], label: 'old', effective_from: '2019-01-01', created_at: '2019-01-01', updated_at: '2019-01-01', created_by: null, deleted_at: null },
      // company 2 — supplier-scoped row → EXCLUDED (POS reads master/sales combos only)
      { id: 'c-sup', company_id: 2, base_model: 'XB', modules: [['C']], tier: 'PRICE_2', customer_id: null, supplier_id: 'sup-1',
        selling_prices_by_height: { S: 3000 }, prices_by_height: { S: 2000 }, pwp_prices_by_height: null,
        default_free_gifts: [], label: 'sup', effective_from: '2020-01-01', created_at: '2020-01-01', updated_at: '2020-01-01', created_by: null, deleted_at: null },
    ],
    // 2990's selling combos live in their own POS-owned table since the
    // 2026-09-26 split; company 2's sofa_combo_pricing rows above are Houzs's.
    pos_sofa_combos: [
      { id: 'p1', company_id: 2, base_model: 'XB', modules: [['A'], ['B']], tier: 'PRICE_1',
        selling_prices_by_height: { S: 2100 }, pwp_prices_by_height: {}, default_free_gifts: [], label: 'P1', notes: null,
        effective_from: '2020-01-01', created_at: '2020-06-01', updated_at: '2020-06-01', created_by: null, created_by_name: null, deleted_at: null },
    ],
  };
  function comboApp(companyId: number) {
    const supabase = fakeSupabase(comboData);
    const app = new Hono();
    app.use('*', async (c, next) => {
      c.set('supabase' as never, supabase as never);
      c.set('companyId' as never, companyId as never);
      c.set('companyCode' as never, (companyId === 2 ? '2990' : 'HOUZS') as never);
      c.set('allowedCompanyIds' as never, [1, 2] as never);
      await next();
    });
    app.get('/sofa-combos', sofaCombosPosHandler as never);
    return app;
  }
  async function combos(companyId: number): Promise<Array<Record<string, unknown>>> {
    const res = await comboApp(companyId).request('/sofa-combos?customerId=__all__');
    const body = (await res.json()) as { rules: Array<Record<string, unknown>> };
    return body.rules;
  }

  test('company 2 (2990) reads its POS-owned table — none of the sofa_combo_pricing rows', async () => {
    const rules = await combos(2);
    expect(rules.map((r) => r.id)).toEqual(['p1']);
  });

  test('company 1 isolation — the other direction', async () => {
    const rules = await combos(1);
    expect(rules.map((r) => r.id)).toEqual(['c-h']);
  });

  test('cost is stripped and the charged price rides sellingPricesByHeight (selling ?? cost)', async () => {
    const [r] = await combos(1);
    expect(r.pricesByHeight).toEqual({});   // raw cost never ships
    expect(r.supplierId).toBeNull();        // which supplier never ships
    expect(r.notes).toBe('');               // internal notes withheld
    // S: selling 900 wins; M: selling null → falls back to cost 1500 — the exact
    // merge the POS comboChargedPrices + the server recompute both apply.
    expect(r.sellingPricesByHeight).toEqual({ S: 900, M: 1500 });
    expect(r.pwpPricesByHeight).toEqual({ S: 800 });
  });
});
