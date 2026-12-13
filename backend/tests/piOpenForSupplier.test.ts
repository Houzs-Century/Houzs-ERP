/* The AP Payment's bill pickers read one supplier's open purchase invoices, every
   one of them (owner 2026-12-04: 为什么ap payment 看没有). They used to pick from
   the company's newest 500 invoices, so an older open bill could not be paid. */
import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { openPisForSupplier } from '../src/scm/lib/pi-open-for-supplier';

type Row = Record<string, unknown>;
type Page = { data: Row[]; error: null };

/* PostgREST in miniature: the filters, the ordering and the page window are applied for real. */
class FakeQuery implements PromiseLike<Page> {
  private preds: Array<(r: Row) => boolean> = [];
  private sorts: Array<{ col: string; asc: boolean }> = [];
  private window: [number, number] | null = null;
  constructor(private rows: Row[]) {}
  select() { return this; }
  eq(col: string, val: unknown) { this.preds.push((r) => r[col] === val); return this; }
  in(col: string, vals: unknown[]) { this.preds.push((r) => vals.includes(r[col])); return this; }
  order(col: string, o?: { ascending?: boolean }) { this.sorts.push({ col, asc: o?.ascending !== false }); return this; }
  range(from: number, to: number) { this.window = [from, to]; return this; }
  then<A = Page, B = never>(ok?: ((v: Page) => A | PromiseLike<A>) | null, bad?: ((e: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    const kept = this.rows.filter((r) => this.preds.every((p) => p(r))).sort((a, b) => {
      for (const s of this.sorts) {
        const x = String(a[s.col] ?? '');
        const y = String(b[s.col] ?? '');
        if (x !== y) return (x < y ? -1 : 1) * (s.asc ? 1 : -1);
      }
      return 0;
    });
    const data = this.window ? kept.slice(this.window[0], this.window[1] + 1) : kept;
    return Promise.resolve({ data, error: null } as Page).then(ok, bad);
  }
}

const SUP = '0f0e0d0c-0b0a-4908-8706-050403020100';
const OTHER_SUP = '11111111-2222-4333-8444-555555555555';
const day = (i: number) => new Date(Date.UTC(2024, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);
const pi = (id: string, over: Row): Row => ({
  id, company_id: 1, supplier_id: SUP, status: 'POSTED', invoice_number: id, invoice_date: '2026-09-02', total_sen: 10_000, paid_sen: 0, ...over,
});

/* 1,203 open bills of one supplier — past the old 500, and past one 1,000-row page. */
const OPEN = Array.from({ length: 1203 }, (_, i) => pi(`pi-${String(i).padStart(4, '0')}`, {
  invoice_date: day(i), status: i % 3 === 0 ? 'PARTIALLY_PAID' : 'POSTED', paid_sen: i % 3 === 0 ? 4_000 : 0,
}));
const NOT_OPEN = [
  pi('paid', { status: 'PAID', paid_sen: 10_000 }),
  pi('draft', { status: 'DRAFT' }),
  pi('cancelled', { status: 'CANCELLED' }),
  pi('other-supplier', { supplier_id: OTHER_SUP }),
  pi('other-company', { company_id: 2 }),
];

function harness(rows: Row[], companyId: number | undefined) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, { from: (table: string) => new FakeQuery(table === 'purchase_invoices' ? rows : []) } as never);
    c.set('companyId' as never, companyId as never);
    await next();
  });
  app.get('/purchase-invoices', (c) => openPisForSupplier(c as never, String(c.req.query('openFor') ?? '').trim()));
  return app;
}
const read = async (rows: Row[], companyId: number | undefined, supplierId: string) => {
  const res = await harness(rows, companyId).request(`/purchase-invoices?openFor=${supplierId}`);
  return { status: res.status, body: await res.json() as { purchaseInvoices?: Row[]; error?: string } };
};

describe('one supplier\'s open purchase invoices for the AP Payment', () => {
  test('every open bill, the oldest included, oldest first; paid, draft, cancelled and other suppliers left out', async () => {
    const { status, body } = await read([...NOT_OPEN, ...OPEN], 1, SUP);
    expect(status).toBe(200);
    const ids = (body.purchaseInvoices ?? []).map((r) => r.id);
    expect(ids).toHaveLength(1203);
    expect(ids[0]).toBe('pi-0000');
    expect(ids.at(-1)).toBe('pi-1202');
    expect(ids).not.toContain('paid');
    expect(ids).not.toContain('draft');
    expect(ids).not.toContain('cancelled');
    expect(ids).not.toContain('other-supplier');
  });

  test('another company\'s bills of the same supplier id are never read', async () => {
    const one = await read([...NOT_OPEN, ...OPEN], 1, SUP);
    expect((one.body.purchaseInvoices ?? []).map((r) => r.id)).not.toContain('other-company');
    const two = await read([...NOT_OPEN, ...OPEN], 2, SUP);
    expect((two.body.purchaseInvoices ?? []).map((r) => r.id)).toEqual(['other-company']);
  });

  test('no active company is refused, and so is a supplier id that is not one', async () => {
    expect((await read(OPEN, undefined, SUP)).status).toBe(409);
    const bad = await read(OPEN, 1, 'not-a-uuid');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('bad_supplier');
  });
});
