import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({ svc: null as unknown, created: [] as unknown[] }));
vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => h.svc }));
vi.mock('./doc-no', async (orig) => ({ ...(await orig<object>()), companyCodeById: async () => '2990' }));
vi.mock('./salesScope', async (orig) => ({ ...(await orig<object>()), resolveCallerStaffId: async () => 'staff-1' }));
vi.mock('./pi-scan-run', () => ({ loadBillableLines: async () => [], reviewOfPiRead: async () => ({}) }));
vi.mock('./grn-scan-load', async (orig) => ({ ...(await orig<object>()), loadOpenPoLines: async () => [] }));
vi.mock('./grn-scan-gifts', async (orig) => ({ ...(await orig<object>()), loadCatalogueProducts: async () => new Map(), addGiftLines: async () => [] }));
vi.mock('./grn-scan-racks', async (orig) => ({ ...(await orig<object>()), applyScanRacks: async () => ({ placed: 0, unknown: [] }), scanRackNote: () => null }));
vi.mock('./pi-from-grn-core', () => ({ createDraftPiFromGrnItems: async () => ({ ok: true, created: h.created }) }));
vi.mock('./grn-from-po-core', () => ({ createDraftGrnFromPoItems: async () => ({ ok: true, created: h.created }) }));

import { attachScanToDocs, scanFileName } from './scan-attach';
import { scanPiCheck } from '../routes/scan-pi-check';
import { scanGrCheck } from '../routes/scan-gr-check';

type Row = Record<string, unknown>;
const fake = <T,>(v: unknown): T => v as T;

function fakeSvc(tables: Record<string, Row[]>, failInsertOn: string | null) {
  class Q {
    private preds: Array<(r: Row) => boolean> = [];
    private patch: Row | null = null;
    private added: Row | null = null;
    constructor(private table: string) {}
    select() { return this; }
    order() { return this; }
    limit() { return this; }
    insert(r: Row) { this.added = r; return this; }
    update(p: Row) { this.patch = p; return this; }
    eq(col: string, v: unknown) { this.preds.push((r) => String(r[col]) === String(v)); return this; }
    in(col: string, vs: unknown[]) { this.preds.push((r) => vs.map(String).includes(String(r[col]))); return this; }
    private run(): { data: Row[]; error: { message: string } | null } {
      const rows = this.table in tables ? tables[this.table] : (tables[this.table] = []);
      if (this.added) {
        if (failInsertOn === this.table) return { data: [], error: { message: 'insert refused' } };
        const row = { id: `${this.table}-${rows.length + 1}`, ...this.added };
        rows.push(row);
        return { data: [row], error: null };
      }
      const hit = rows.filter((r) => this.preds.every((p) => p(r)));
      if (this.patch) for (const r of hit) Object.assign(r, this.patch);
      return { data: hit, error: null };
    }
    async maybeSingle() { const { data, error } = this.run(); return { data: data[0] ?? null, error }; }
    single() { return this.maybeSingle(); }
    then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { return Promise.resolve(this.run()).then(res, rej); }
  }
  return { from: (t: string) => new Q(t) };
}

function fakeR2(seed: Record<string, { text: string; mime: string }>) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, { bytes: new TextEncoder().encode(v.text).buffer as ArrayBuffer, mime: v.mime }]));
  return {
    store,
    put: async (k: string, v: ArrayBuffer, o?: { httpMetadata?: { contentType?: string } }) => { store.set(k, { bytes: v, mime: o?.httpMetadata?.contentType ?? '' }); },
    get: async (k: string) => {
      const o = store.get(k);
      return o ? { httpMetadata: { contentType: o.mime }, arrayBuffer: async () => o.bytes } : null;
    },
  };
}

const KEY = 'scan-jobs/j1/0';
const job = (over: Row = {}): Row => ({
  id: 'j1', company_id: 2, document_type: 'PI', houzs_user_id: 9, review_state: 'pending', image_keys: [KEY],
  file_name: 'supplier.pdf', page_from: null, page_to: null, ...over,
});

describe('attachScanToDocs', () => {
  let r2: ReturnType<typeof fakeR2>;
  const env = () => ({ SO_ITEM_PHOTOS: r2, SLIPS: r2 });
  const run = (tables: Record<string, Row[]>, docs: Array<{ id: string; docNo: string }>, over: { companyId?: number; failInsertOn?: string } = {}) =>
    attachScanToDocs(fake(env()), fake(fakeSvc(tables, over.failInsertOn ?? null)), { kind: 'PI', jobId: 'j1', companyId: over.companyId ?? 2, docs, createdBy: 'staff-1' });

  beforeEach(() => { r2 = fakeR2({ [KEY]: { text: 'the paper', mime: 'application/pdf' } }); vi.spyOn(console, 'warn').mockImplementation(() => {}); });

  test('the scanned file is in the Files of every document the scan made, each with its own copy', async () => {
    const tables = { scan_jobs: [job()], purchase_invoice_files: [] as Row[] };
    expect(await run(tables, [{ id: 'pi1', docNo: 'PI-1' }, { id: 'pi2', docNo: 'PI-2' }])).toBeNull();
    expect(tables.purchase_invoice_files).toMatchObject([
      { company_id: 2, purchase_invoice_id: 'pi1', file_name: 'supplier.pdf', mime: 'application/pdf', size_bytes: 9, sort_no: 1, created_by: 'staff-1' },
      { company_id: 2, purchase_invoice_id: 'pi2', file_name: 'supplier.pdf' },
    ]);
    const keys = tables.purchase_invoice_files.map((f) => String(f.file_key));
    expect(new Set([...keys, KEY]).size).toBe(3);
    for (const k of keys) expect(new TextDecoder().decode(r2.store.get(k)?.bytes)).toBe('the paper');
    expect(keys[0]).toMatch(/^purchase-invoice-files\/2\/pi1\/.+\.pdf$/);
    expect(r2.store.has(KEY)).toBe(true);
  });

  test('several photos of one paper are all attached, in order', async () => {
    r2 = fakeR2({ a: { text: '1', mime: 'image/jpeg' }, b: { text: '2', mime: 'image/jpeg' } });
    const tables = { scan_jobs: [job({ image_keys: ['a', 'b'], file_name: null })], purchase_invoice_files: [] as Row[] };
    expect(await run(tables, [{ id: 'pi1', docNo: 'PI-1' }])).toBeNull();
    expect(tables.purchase_invoice_files.map((f) => [f.file_name, f.sort_no])).toEqual([['Scan (1)', 1], ['Scan (2)', 2]]);
  });

  test.each([
    ['the kept file is gone', { image_keys: ['nope'] }, {}],
    ['the scan kept no file', { image_keys: [] }, {}],
    ['the scan is another company\'s', {}, { companyId: 1 }],
    ['the index row is refused', {}, { failInsertOn: 'purchase_invoice_files' }],
  ])('says so and does not throw when %s', async (_name, over, opts) => {
    const tables = { scan_jobs: [job(over)], purchase_invoice_files: [] as Row[] };
    expect(await run(tables, [{ id: 'pi1', docNo: 'PI-1' }], opts)).toMatch(/could not be attached to PI-1/);
    expect(tables.purchase_invoice_files).toEqual([]);
  });

  test('the name carries the pages it was cut from', () => {
    expect(scanFileName({ file_name: 'a.b.pdf', page_from: 1, page_to: 2 }, 0, 1)).toBe('a.b p1-2.pdf');
    expect(scanFileName({ file_name: 'a.pdf', page_from: 3, page_to: 3 }, 0, 1)).toBe('a p3.pdf');
  });
});

describe('Create on the scan list attaches the original', () => {
  const app = (router: typeof scanPiCheck) => {
    const a = new Hono<{ Variables: Record<string, unknown> }>();
    a.use('*', async (c, next) => { c.set('companyId', 2); c.set('houzsUser', { id: 9 }); c.set('user', { id: 'u1' }); await next(); });
    a.route('/', fake<typeof a>(router));
    return a;
  };
  const create = async (router: typeof scanPiCheck, r2: ReturnType<typeof fakeR2>) => {
    const res = await app(router).request('/create', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['j1'] }) }, { SO_ITEM_PHOTOS: r2, SLIPS: r2 });
    return (await res.json()) as { data: { results: Array<Record<string, unknown>> } };
  };

  test('a purchase invoice', async () => {
    const tables: Record<string, Row[]> = { scan_jobs: [job({ review: { supplierId: null, invoiceNumber: 'X', lines: [{ key: 'k', grnItemId: 'g1', qty: 1, read: null }] } })] };
    h.svc = fakeSvc(tables, null); h.created = [{ id: 'pi1', invoiceNumber: 'PI-1' }];
    const out = await create(scanPiCheck, fakeR2({ [KEY]: { text: 'x', mime: 'application/pdf' } }));
    expect(out.data.results).toEqual([{ id: 'j1', ok: true, docNumbers: ['PI-1'], fileNote: null }]);
    expect(tables.purchase_invoice_files).toMatchObject([{ purchase_invoice_id: 'pi1', file_name: 'supplier.pdf' }]);
  });

  test('a goods receipt, and a lost file is reported while the receipt stands', async () => {
    const review = { supplierId: null, doNo: 'D1', notes: null, deliveryDate: null, lines: [{ key: 'k', poItemId: 'p1', qty: 1, read: null, rack: null, gift: null }] };
    const tables: Record<string, Row[]> = { scan_jobs: [job({ document_type: 'GR', review })] };
    h.svc = fakeSvc(tables, null); h.created = [{ id: 'g1', grnNumber: 'GRN-1' }];
    const ok = await create(fake(scanGrCheck), fakeR2({ [KEY]: { text: 'x', mime: 'application/pdf' } }));
    expect(ok.data.results[0]).toMatchObject({ ok: true, grnNumbers: ['GRN-1'], giftNote: null });
    expect(tables.grn_files).toMatchObject([{ grn_id: 'g1', file_name: 'supplier.pdf' }]);

    tables.scan_jobs = [job({ document_type: 'GR', review })];
    const lost = await create(fake(scanGrCheck), fakeR2({}));
    expect(lost.data.results[0]).toMatchObject({ ok: true, giftNote: expect.stringMatching(/could not be attached to GRN-1/) });
  });
});
