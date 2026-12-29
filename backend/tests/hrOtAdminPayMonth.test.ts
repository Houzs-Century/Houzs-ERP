import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

const state = vi.hoisted(() => ({ rows: [] as unknown[], asked: [] as unknown[][] }));

vi.mock('../src/db/client', () => ({
  getDb: () => {
    const o = {
      select: () => o,
      from: () => o,
      innerJoin: () => o,
      where: (w: SQL) => { state.asked.push(new PgDialect().sqlToQuery(w).params); return o; },
      orderBy: () => Promise.resolve(state.rows),
    };
    return o;
  },
}));
vi.mock('../src/routes/lib/hr-payroll-store', async (orig) => ({
  ...(await orig<typeof import('../src/routes/lib/hr-payroll-store')>()),
  cutoffDayResolver: () => Promise.resolve(() => 22),
}));

import { attendance } from '../src/routes/attendance';

const claim = (id: number, work_date: string, resigned_on: string | null = null) => ({
  c: { id, work_date, start_min: 1080, end_min: 1140, note: '', status: 'PENDING', source: 'REPORTED', reject_reason: null, reviewed_at: null },
  name: `ZZTEST ${id}`, emp_no: `ZZ${id}`, resigned_on,
});
type Body = { month: string; cycle: { from: string; to: string }; claims: { id: number }[] };
const get = async (query: string) => {
  const app = new Hono<any>();
  app.use('*', async (c, next) => { c.set('user', { id: 30, name: 'ZZTEST Sup', permissions: ['hr.ot.confirm'] }); c.set('companyId', 1); await next(); });
  app.route('/', attendance);
  const res = await app.request(`/ot/admin${query}`, {}, {});
  return { status: res.status, body: (await res.json()) as Body };
};

beforeEach(() => { state.rows = []; state.asked = []; });

describe('OT Requests lists the payroll month, 23rd to 22nd', () => {
  test('December is 23 Nov to 22 Dec, plus the last days of someone leaving in December', async () => {
    state.rows = [claim(1, '2026-11-23'), claim(2, '2026-12-22'), claim(3, '2026-12-23'), claim(4, '2026-12-26', '2026-12-28')];
    const { body } = await get('?month=2026-12');
    expect(body.cycle).toEqual({ from: '2026-11-23', to: '2026-12-22' });
    expect(body.claims.map((r) => r.id)).toEqual([1, 2, 4]);
    expect(state.asked).toEqual([[1, '2026-11-23', '2026-12-31']]);
  });

  test('January starts on 23 Dec and does not list the leaver again', async () => {
    state.rows = [claim(3, '2026-12-23'), claim(4, '2026-12-26', '2026-12-28'), claim(5, '2027-01-23')];
    const { body } = await get('?month=2027-01');
    expect(body.cycle).toEqual({ from: '2026-12-23', to: '2027-01-22' });
    expect(body.claims.map((r) => r.id)).toEqual([3]);
  });

  test("a notice's request opens the month that pays it", async () => {
    state.rows = [claim(9, '2026-12-25')];
    const { body } = await get('?request=9');
    expect(body.month).toBe('2027-01');
    expect(body.claims.map((r) => r.id)).toEqual([9]);
    expect(state.asked[0]).toEqual([1, 9]);
  });

  test('a month that does not exist is refused', async () => {
    expect((await get('?month=2026-13')).status).toBe(400);
  });
});
