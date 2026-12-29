/* A short-hour dock HR cancels stays cancelled (owner 2026-12-29): Settle month and a saved
   punch leave it alone, payroll leaves it out, and only Put back docks it again. */
import { PgDialect } from 'drizzle-orm/pg-core';
import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';

type Row = Record<string, any>;
const s = vi.hoisted(() => ({ tables: new Map<unknown, Row[]>(), writes: [] as Row[], where: null as any, audits: [] as string[] }));

const db = vi.hoisted(() => {
  const pick = (rows: Row[], cols?: Row) => (cols ? rows.map((r) => Object.fromEntries(Object.entries(cols).map(([k, col]) => [k, col?.name ? r[col.name] ?? null : r.hours ?? null]))) : rows);
  const select = (cols?: Row) => {
    let rows: Row[] = [];
    const o: any = { then: (ok: any, no: any) => Promise.resolve(pick(rows, cols)).then(ok, no) };
    o.from = (t: unknown) => { rows = s.tables.get(t) ?? []; return o; };
    o.where = (w: unknown) => { s.where = w; return o; };
    for (const k of ['innerJoin', 'leftJoin', 'orderBy', 'groupBy', 'limit']) o[k] = () => o;
    return o;
  };
  const write = (kind: string, t: unknown, v: Row) => {
    s.writes.push({ kind, t, v });
    const rows = s.tables.get(t) ?? [];
    if (kind === 'insert') s.tables.set(t, [...rows, { id: 900, ...v }]);
    if (kind === 'delete') s.tables.set(t, []);
    if (kind === 'update') rows.forEach((r) => Object.assign(r, v));
    const o: any = { then: (ok: any, no: any) => Promise.resolve([]).then(ok, no), returning: (cols: Row) => Promise.resolve(pick(rows, cols)) };
    o.where = () => o;
    return o;
  };
  return {
    select, selectDistinct: select, execute: async () => [],
    insert: (t: unknown) => ({ values: (v: Row) => write('insert', t, v) }),
    update: (t: unknown) => ({ set: (v: Row) => write('update', t, v) }),
    delete: (t: unknown) => ({ where: () => write('delete', t, {}) }),
  } as any;
});
vi.mock('../src/db/client', () => ({ getDb: () => db }));
vi.mock('../src/services/audit', () => ({ audit: vi.fn(async (_c: unknown, e: { action: string }) => { s.audits.push(e.action); }) }));

// @ts-expect-error plain .mjs helper without types
import { planCancelledDocks } from '../scripts/lib/cancelled-hour-docks.mjs';
import { hr_attendance, hr_employees, hr_hour_deductions, hr_shift_groups, hr_working_hours } from '../src/db/schema';
import { hrLabor } from '../src/routes/hr-labor';
import { dockedHours, redockDay, settlePeriod } from '../src/routes/lib/hr-labor-store';

const DAY = '2026-12-03';
const NOW = new Date('2026-12-28T04:00:00Z');
const dock = (over: Row = {}): Row => ({ id: 7, company_id: 1, employee_id: 5, work_date: DAY, hours: '0.47', source: 'AUTO', note: 'Auto', emp_no: 'ZZ5', name: 'Zz Worker', cancelled_at: null, cancelled_by: null, ...over });
const CANCELLED = { cancelled_at: '2026-12-28T06:52:18Z', cancelled_by: 30 };
const docks = () => s.tables.get(hr_hour_deductions)!;
const dockWrites = () => s.writes.filter((w) => w.t === hr_hour_deductions).map((w) => w.kind);

beforeEach(() => {
  Object.assign(s, { writes: [], where: null, audits: [] });
  s.tables = new Map<unknown, Row[]>([
    [hr_employees, [{ id: 5, company_id: 1, emp_no: 'ZZ5', name: 'Zz Worker', status: 'ACTIVE', working_hours_per_day: '9', shift_group_id: 1, position: 'Warehouse Crew', department_id: 2 }]],
    [hr_shift_groups, [{ id: 1, company_id: 1, start_min: 540, end_min: 1140, delivery_start_min: null, delivery_end_min: null }]],
    // 08:24 to 18:32 against 09:00 to 19:00: 28 minutes short.
    [hr_attendance, [{ id: 40, company_id: 1, employee_id: 5, work_date: DAY, clock_in_at: `${DAY}T00:24:00Z`, clock_out_at: `${DAY}T10:32:00Z`, out_source: 'PHONE', half_leave_status: null }]],
    [hr_working_hours, [{ id: 50, company_id: 1, attendance_id: 40, employee_id: 5, work_date: DAY, hours: '8.53', source: 'AUTO' }]],
    [hr_hour_deductions, []],
  ]);
});

describe('what re-checks a day', () => {
  const settle = () => settlePeriod(db, 1, '2026-12', '2026-12-28', NOW);
  const save = () => redockDay(db, 1, 5, DAY, NOW);

  test('Settle month docks a short day that has no dock, and one that is docked', async () => {
    expect(await settle()).toMatchObject({ docked: 1, cancelledKept: 0 });
    expect(docks()).toMatchObject([{ employee_id: 5, work_date: DAY, hours: '0.47', source: 'AUTO' }]);
    expect(await settle()).toMatchObject({ docked: 1, cancelledKept: 0 });
    expect(dockWrites()).toEqual(['insert', 'update']);
  });
  test.each([['Settle month', settle], ['saving the punch again', save]])('%s leaves a cancelled dock exactly as it is', async (_n, run) => {
    s.tables.set(hr_hour_deductions, [dock({ ...CANCELLED, hours: '4.5' })]);
    await run();
    expect(dockWrites()).toEqual([]);
    expect(docks()).toEqual([dock({ ...CANCELLED, hours: '4.5' })]);
  });
  test('saving the punch again still docks a day nobody cancelled', async () => {
    await save();
    expect(docks()).toMatchObject([{ hours: '0.47', source: 'AUTO' }]);
  });
  test('Settle month counts the cancelled day apart from the docked ones', async () => {
    s.tables.set(hr_hour_deductions, [dock(CANCELLED)]);
    expect(await settle()).toMatchObject({ days: 1, docked: 0, cleared: 0, manualKept: 0, cancelledKept: 1 });
  });
});

test('payroll asks only for docks that are not cancelled', async () => {
  await dockedHours(db, 1, '2026-11-23', '2026-12-22');
  expect(new PgDialect().sqlToQuery(s.where).sql).toContain('"cancelled_at" is null');
});

describe('HR cancels and puts back', () => {
  const call = async (method: string, path: string, permissions = ['hr.employees.manage', 'hr.employees.read']) => {
    const app = new Hono<any>();
    app.use('*', async (c, next) => { c.set('user', { id: 30, permissions }); c.set('companyId', 1); await next(); });
    app.route('/', hrLabor);
    return app.request(path, { method }, {});
  };

  test('cancelling keeps the row and its hours, and says who', async () => {
    s.tables.set(hr_hour_deductions, [dock()]);
    expect((await call('DELETE', '/hour-deductions/7')).status).toBe(200);
    expect(docks()).toMatchObject([{ id: 7, hours: '0.47', cancelled_by: 30, cancelled_at: expect.any(String) }]);
    expect(dockWrites()).toEqual(['update']);
    expect(s.audits).toEqual(['hr.hour_deductions.undo']);
  });
  test('Put back docks it again', async () => {
    s.tables.set(hr_hour_deductions, [dock(CANCELLED)]);
    expect((await call('POST', '/hour-deductions/7/restore')).status).toBe(200);
    expect(docks()).toMatchObject([{ id: 7, hours: '0.47', cancelled_by: null, cancelled_at: null }]);
    expect(s.audits).toEqual(['hr.hour_deductions.restore']);
  });
  test('neither without the right to manage, nor for a dock that is not there', async () => {
    expect((await call('POST', '/hour-deductions/7/restore', ['hr.employees.read'])).status).toBe(403);
    expect((await call('POST', '/hour-deductions/7/restore')).status).toBe(404);
    expect((await call('DELETE', '/hour-deductions/7')).status).toBe(404);
    expect(s.audits).toEqual([]);
  });
  test('the list shows a cancelled dock but does not add its hours', async () => {
    s.tables.set(hr_hour_deductions, [dock({ hours: '1.25' }), dock({ ...CANCELLED, id: 8, hours: '4.5' })]);
    const body = (await (await call('GET', '/hour-deductions?period=2026-12')).json()) as Row;
    expect(body.totalHours).toBe(1.25);
    expect(body.deductions.map((d: Row) => [d.id, d.hours, d.cancelledAt])).toEqual([[7, 1.25, null], [8, 4.5, CANCELLED.cancelled_at]]);
  });
});

describe('the docks HR cancelled before the row was kept', () => {
  const cancel = (over: Row = {}): Row => ({ company_id: 1, employee_id: 5, work_date: DAY, hours: '0.47', source: 'AUTO', cancelled_by: 30, cancelled_at: '2026-12-28T06:52:18.000000Z', ...over });

  test('one row a day, from the last cancel', () => {
    const { rows } = planCancelledDocks([cancel({ cancelled_at: '2026-12-28T09:00:00.000000Z', hours: '0.5' }), cancel(), cancel({ work_date: '2026-12-05' })], new Set());
    expect(rows.map((r: Row) => [r.work_date, r.hours])).toEqual([[DAY, 0.5], ['2026-12-05', 0.47]]);
  });
  test('a day with a dock row now is left alone', () => {
    expect(planCancelledDocks([cancel()], new Set([`5|${DAY}`]))).toEqual({ rows: [], taken: 1, unreadable: 0 });
  });
  test('an entry without an employee, or with impossible hours, is counted and not written', () => {
    expect(planCancelledDocks([cancel({ company_id: null, employee_id: null }), cancel({ hours: '0' }), cancel({ hours: null })], new Set())).toEqual({ rows: [], taken: 0, unreadable: 3 });
  });
});
