/* A crew seat with a name and no employee link is still that employee: for the
   delivery-day shift, outstation overtime, the late clock-out window and an HR edit. */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

type Row = Record<string, any>;
const s = vi.hoisted(() => ({ tables: new Map<unknown, Row[]>(), runs: [] as Row[], fleet: [] as Row[], updated: [] as Row[] }));

const db = {
  select: (cols?: Row) => {
    let rows: Row[] = [];
    const out = () => (cols ? rows.map((r) => Object.fromEntries(Object.entries(cols).map(([k, col]) => [k, r[col.name] ?? null]))) : rows);
    const o: any = {
      from: (t: unknown) => { rows = s.tables.get(t) ?? []; return o; },
      where: () => o,
      orderBy: () => o,
      limit: () => o,
      then: (ok: any, no: any) => Promise.resolve(out()).then(ok, no),
    };
    return o;
  },
  execute: async (q: unknown) => (JSON.stringify(q).includes('full_name') ? s.fleet : s.runs),
  update: () => ({ set: (v: Row) => { s.updated.push(v); return { where: async () => {} }; } }),
} as any;

vi.mock('../src/db/client', () => ({ getDb: () => db }));
vi.mock('../src/services/audit', () => ({ audit: vi.fn(async () => {}) }));

import { hr_employees, hr_shift_groups, hr_trip_rows } from '../src/db/schema';
import { hrTripPay } from '../src/routes/hr-trip-pay';
import { outstationEmployees } from '../src/routes/lib/hr-ot-outstation';
import { shiftRulesResolver } from '../src/routes/lib/hr-shift-store';
import { tripCrewOnOpenDays } from '../src/routes/lib/hr-trip-crew-day';

const DAY = '2026-12-12';
const person = (id: number, name: string, trip_names: string | null = null): Row => ({ id, company_id: 1, emp_no: `ZZ${id}`, name, trip_names, user_id: null, shift_group_id: 1 });
const trip = (over: Row = {}): Row => ({
  id: 70, company_id: 1, trip_month: '2026-12', source: 'MANUAL', source_ref: null, trip_date: DAY, doc_no: 'ZZ-DO-1', transfer_to: '', ref_no: '',
  kind: 'DO', job_type: 'DELIVERY_ORDER', event_type: null, local_total_sen: 0, state: 'Johor', postcode: '', lorry_plate: 'ZZ 1',
  driver_1_name: '', driver_2_name: '', helper_1_name: '', helper_2_name: '',
  driver_1_employee_id: null, driver_2_employee_id: null, helper_1_employee_id: null, helper_2_employee_id: null,
  hr_edited: true, created_at: '2026-12-13T00:00:00Z', updated_at: '2026-12-13T00:00:00Z', source_row: null, source_row_at: null, source_missing_at: null, source_kept_at: null, ...over,
});

beforeEach(() => {
  s.runs = [];
  s.fleet = [];
  s.updated = [];
  s.tables = new Map<unknown, Row[]>([
    [hr_employees, [person(1, 'Zz Driver One'), person(2, 'Zz Helper Two', 'ZZ TWO'), person(3, 'Zz Same', 'ZZ SHARED'), person(4, 'Zz Other', 'ZZ SHARED')]],
    [hr_shift_groups, [{ id: 1, company_id: 1, start_min: 540, end_min: 1050, delivery_start_min: 510, delivery_end_min: 1020 }]],
  ]);
});

describe('the delivery-day shift', () => {
  const startOf = async (row: Row, employeeId: number, day = DAY) => {
    s.tables.set(hr_trip_rows, [trip(row)]);
    return (await shiftRulesResolver(db, 1, DAY, DAY)).rulesFor(day, employeeId).startMin;
  };

  test.each(['driver_1', 'driver_2', 'helper_1', 'helper_2'])('a name with no link on %s is a delivery day', async (seat) => {
    expect(await startOf({ [`${seat}_name`]: 'zz  two' }, 2)).toBe(510);
    expect(await startOf({ [`${seat}_name`]: 'zz  two' }, 1)).toBe(540);
    expect(await startOf({ [`${seat}_name`]: 'zz  two' }, 2, '2026-12-14')).toBe(540);
  });
  test('the short name on an own Fleet row is a delivery day; one two logins share is nobody', async () => {
    s.tables.set(hr_employees, [{ ...person(1, 'Zz Driver One'), user_id: 51 }, { ...person(2, 'Zz Helper Two'), user_id: 52 }]);
    s.fleet = [
      { name: 'Zed', full_name: 'Zz Helper Two', user_id: 52 },
      { name: 'Yan', full_name: null, user_id: 51 },
      { name: 'Yan', full_name: null, user_id: 52 },
    ];
    expect(await startOf({ helper_1_name: 'zed' }, 2)).toBe(510);
    expect(await startOf({ helper_1_name: 'zed' }, 1)).toBe(540);
    expect(await startOf({ helper_1_name: 'Yan' }, 2)).toBe(540);
  });
  test('a name two people share is nobody', async () => {
    expect(await startOf({ helper_1_name: 'ZZ SHARED' }, 3)).toBe(540);
    expect(await startOf({ helper_1_name: 'ZZ SHARED' }, 4)).toBe(540);
  });
  test('the link wins over the name; one to nobody in the company falls back to it', async () => {
    expect(await startOf({ helper_1_name: 'Zz Helper Two', helper_1_employee_id: 1 }, 1)).toBe(510);
    expect(await startOf({ helper_1_name: 'Zz Helper Two', helper_1_employee_id: 1 }, 2)).toBe(540);
    expect(await startOf({ helper_1_name: 'Zz Helper Two', helper_1_employee_id: 999 }, 2)).toBe(510);
  });
});

describe('the other readers of who was on a trip', () => {
  test('a name with no link is outstation that day; a shared one is nobody', async () => {
    s.tables.set(hr_trip_rows, [trip({ driver_1_name: 'Zz Driver One', helper_1_name: 'ZZ TWO', helper_2_name: 'ZZ SHARED' })]);
    expect([...(await outstationEmployees(db, 1, DAY))].sort()).toEqual([1, 2]);
  });
  test('a name with no link is on the trip for the late clock-out, beside the planned runs', async () => {
    s.runs = [{ d: DAY, employee_id: 1 }];
    s.tables.set(hr_trip_rows, [trip({ helper_1_name: 'ZZ TWO', helper_2_name: 'ZZ SHARED' })]);
    const onTrip = await tripCrewOnOpenDays(db, 1, new Date(`${DAY}T15:00:00Z`));
    expect([1, 2, 3, 4].map((id) => onTrip(DAY, id))).toEqual([true, true, false, false]);
  });
});

describe('HR edits the crew on a row', () => {
  const edit = async (crew: Row) => {
    s.tables.set(hr_trip_rows, [trip({ driver_1_name: 'Zz Driver One', driver_1_employee_id: 1, helper_1_name: 'Zz Same', helper_1_employee_id: 3 })]);
    const app = new Hono<any>();
    app.use('*', async (c, next) => { c.set('user', { id: 30, permissions: ['hr.employees.manage'] }); c.set('companyId', 1); await next(); });
    app.route('/', hrTripPay);
    const body = { tripDate: DAY, jobType: 'DELIVERY_ORDER', driver1: 'Zz Driver One', helper1: 'Zz Same', ...crew };
    const res = await app.request('/trip-pay/rows/70', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, {});
    expect(res.status).toBe(200);
    return s.updated[0];
  };

  test('a changed name stores the employee it finds; an unchanged one keeps its link', async () => {
    expect(await edit({ helper1: 'ZZ TWO' })).toMatchObject({ driver_1_employee_id: 1, helper_1_name: 'ZZ TWO', helper_1_employee_id: 2 });
  });
  test('a shared, unknown or cleared name stores no link', async () => {
    expect(await edit({ driver1: 'Zz Nobody', helper1: '', helper2: 'ZZ SHARED' })).toMatchObject({ driver_1_employee_id: null, helper_1_employee_id: null, helper_2_employee_id: null });
  });
});
