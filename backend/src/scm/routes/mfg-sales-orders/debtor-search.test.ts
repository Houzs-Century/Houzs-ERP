import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { Env, Variables } from '../../env';
import { DEBTOR_SCAN_ROWS, registerDebtorSearchRoutes } from './debtor-search';

type Row = { debtor_code: string | null; debtor_name: string | null; phone: string | null };

function appWith(rows: Row[]) {
  const seen: { limit?: number } = {};
  const query = {
    order: () => query,
    eq: () => query,
    in: () => query,
    or: () => query,
    limit: (n: number) => { seen.limit = n; return query; },
    then: (ok: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve(ok({ data: rows.slice(0, seen.limit ?? rows.length), error: null })),
  };
  const sb = { from: () => ({ select: () => query }) };
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => { c.set('supabase', sb as unknown as Variables['supabase']); await next(); });
  registerDebtorSearchRoutes(app);
  return { app, seen };
}

const row = (i: number): Row => ({ debtor_code: 'ZZD-1', debtor_name: 'ZZTEST Tan Furniture', phone: `012000${i}` });

describe('GET /debtors/search', () => {
  it('says truncated when the scan of recent sales orders was full', async () => {
    const { app, seen } = appWith(Array.from({ length: DEBTOR_SCAN_ROWS + 10 }, (_, i) => row(i)));
    const body = (await (await app.request('/debtors/search?q=ZZTEST')).json()) as { debtors: Row[]; truncated: boolean };
    expect(seen.limit).toBe(DEBTOR_SCAN_ROWS);
    expect(body.truncated).toBe(true);
    expect(body.debtors).toHaveLength(1);
  });

  it('is not truncated when the scan ended early', async () => {
    const { app } = appWith([row(1)]);
    const body = (await (await app.request('/debtors/search?q=ZZTEST')).json()) as { debtors: Row[]; truncated: boolean };
    expect(body.truncated).toBe(false);
    expect(body.debtors).toHaveLength(1);
  });
});
