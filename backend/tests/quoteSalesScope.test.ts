import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { quotes } from '../src/scm/routes/quotes';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';

type Row = Record<string, any>;

class FakeQuery {
  private preds: Array<(r: Row) => boolean> = [];
  private patch: Row | null = null;
  constructor(private rows: Row[]) {}
  select() { return this; }
  update(p: Row) { this.patch = p; return this; }
  eq(col: string, v: unknown) { this.preds.push((r) => String(r[col]) === String(v)); return this; }
  in(col: string, vs: unknown[]) { const s = new Set(vs.map(String)); this.preds.push((r) => s.has(String(r[col]))); return this; }
  is(col: string, v: unknown) { this.preds.push((r) => (r[col] ?? null) === v); return this; }
  private run() {
    const hit = this.rows.filter((r) => this.preds.every((p) => p(r)));
    if (this.patch) for (const r of hit) Object.assign(r, this.patch);
    return hit;
  }
  maybeSingle() { return Promise.resolve({ data: this.run()[0] ?? null, error: null }); }
  then(res: (v: unknown) => unknown) { return Promise.resolve({ data: this.run(), error: null }).then(res); }
}

function harness(perms: string[]) {
  const tables: Record<string, Row[]> = {
    staff: [{ id: 'st-me', user_id: 9 }, { id: 'st-other', user_id: 10 }],
    quotes: [
      { id: 'q-mine', company_id: 1, created_by: 'st-me', customer_name: 'ZZTEST A', total: 100, promoted_to_order_id: null, cancelled_at: null },
      { id: 'q-other', company_id: 1, created_by: 'st-other', customer_name: 'ZZTEST B', total: 100, promoted_to_order_id: null, cancelled_at: null },
    ],
  };
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('houzsUser' as never, { id: 9, permissions: perms, permissions_set: new Set(perms), position_name: 'ZZTEST Sales' } as never);
    c.set('supabase' as never, { from: (t: string) => new FakeQuery(tables[t] ?? []) } as never);
    c.set('companyId' as never, 1 as never);
    await next();
  });
  app.route('/quotes', quotes as never);
  const env = { DB: { prepare: () => ({ bind: () => ({ all: async () => ({ results: [] }) }) }) } };
  const send = (path: string, body: Row) => app.request(path, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, env);
  return { tables, send };
}

const EDIT = { cart: [{ sku: 'ZZTEST' }], subtotal: 500, total: 500 };

describe("quote writes keep to the salesperson's own team, as the list does (review 2026-12-16)", () => {
  test("a salesperson edits their own quote but not a colleague's", async () => {
    const h = harness(['scm.access']);
    expect((await h.send('/quotes/q-mine', EDIT)).status).toBe(200);
    expect((await h.send('/quotes/q-other', EDIT)).status).toBe(404);
    expect(h.tables.quotes.find((q) => q.id === 'q-other')!.total).toBe(100);
  });

  test("a salesperson cannot cancel a colleague's quote", async () => {
    const h = harness(['scm.access']);
    expect((await h.send('/quotes/q-other/cancel', {})).status).toBe(404);
    expect(h.tables.quotes.find((q) => q.id === 'q-other')!.cancelled_at).toBeNull();
  });

  test('someone who sees all sales edits any quote in the company', async () => {
    const h = harness(['scm.access', 'scm.so.view_all']);
    expect((await h.send('/quotes/q-other', EDIT)).status).toBe(200);
  });
});
