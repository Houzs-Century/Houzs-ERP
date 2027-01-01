import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { drizzle } from 'drizzle-orm/postgres-js';
import { Hono } from 'hono';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
// @ts-expect-error — plain .mjs helper, no types; the SAME splitter pg-migrate.mjs uses.
import { splitSqlStatements } from '../scripts/lib/split-sql.mjs';
import * as schema from '../src/db/schema.pg';

/** Runs setup-store-review-demo.mjs against a throwaway database. The HR tables and
 *  the Fleet trigger come from their migrations; the other tables are hand-made. */

const db = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('../src/db/client', () => ({ getDb: () => db.current }));

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const DB = 'store_review_demo_setup';
const SCRIPT = fileURLToPath(new URL('../scripts/setup-store-review-demo.mjs', import.meta.url));
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));
const EMAIL = 'reviewer@example.com';

// NOT NULL without a default, foreign key and enum as production has them (read 2026-12-28): a column the script
// leaves out must fail here, not on the live run.
const FIXTURE = `
  DROP SCHEMA IF EXISTS scm CASCADE;
  DROP SCHEMA IF EXISTS public CASCADE;
  CREATE SCHEMA public;
  CREATE SCHEMA scm;

  CREATE TABLE public.companies (id serial PRIMARY KEY, code text NOT NULL UNIQUE, name text NOT NULL, is_active integer);
  CREATE TABLE public.roles (id serial PRIMARY KEY, name text NOT NULL UNIQUE, description text, permissions text NOT NULL,
    is_system bigint NOT NULL, scope_to_pic bigint NOT NULL);
  CREATE TABLE public.departments (id serial PRIMARY KEY, name text);
  CREATE TABLE public.positions (id serial PRIMARY KEY, name text NOT NULL);
  CREATE TABLE public.users (
    id serial PRIMARY KEY, email text NOT NULL, name text NOT NULL, phone text, ic_number text,
    role_id integer NOT NULL, position_id integer, department_id integer, email_alias text,
    password_hash text, status text NOT NULL, invited_at text);
  CREATE TABLE public.user_companies (user_id integer NOT NULL, company_id integer NOT NULL);
  CREATE TABLE public.assr_cases (company_id integer, assr_no text NOT NULL, doc_no text NOT NULL, status text, stage text NOT NULL,
    priority text, complained_date text, customer_name text, complaint_issue text, created_by integer);
  CREATE TABLE public.projects (company_id integer, code text, name text NOT NULL, stage text NOT NULL, start_date text,
    end_date text, venue text, created_by integer);

  CREATE SEQUENCE scm.driver_code_seq;
  CREATE SEQUENCE scm.helper_code_seq;
  CREATE TABLE scm.drivers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id integer, driver_code text,
    name text, full_name text, phone text, ic_number text, in_house boolean, active boolean, company_id bigint);
  CREATE TABLE scm.helpers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id integer, helper_code text,
    name text, full_name text, contact text, ic_number text, in_house boolean, active boolean, company_id bigint);
  CREATE TYPE scm.warehouse_type AS ENUM ('warehouse', 'showroom', 'display', 'service', 'others', 'loan');
  CREATE TABLE scm.warehouses (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, code text NOT NULL,
    name text NOT NULL, type scm.warehouse_type NOT NULL, is_active boolean);
  CREATE TABLE scm.mfg_sales_orders (doc_no text PRIMARY KEY, company_id bigint, so_date date, debtor_name text NOT NULL,
    status text, address1 text, city text, currency text, line_count integer, customer_delivery_date date,
    amended_delivery_date date, open_to_all boolean DEFAULT false);
  CREATE TABLE scm.mfg_sales_order_items (company_id bigint, doc_no text NOT NULL, line_no integer, item_code text NOT NULL,
    item_group text NOT NULL, description text, qty numeric);
  CREATE TABLE scm.staff (id uuid PRIMARY KEY);
  CREATE TABLE scm.transfer_log (transfer text NOT NULL, item_key text NOT NULL, status text NOT NULL, reason text, sent_at timestamptz,
    updated_at timestamptz, closed_at timestamptz, closed_by bigint, UNIQUE (transfer, item_key));
  INSERT INTO scm.staff VALUES ('00000000-0000-4000-8000-000000000001');
  CREATE TABLE scm.delivery_orders (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint,
    do_number text NOT NULL UNIQUE, so_doc_no text, debtor_name text NOT NULL,
    created_by uuid NOT NULL REFERENCES scm.staff(id), do_date date, status text, address1 text, city text,
    currency text, warehouse_id uuid, expected_delivery_at date, customer_delivery_date date,
    amended_delivery_date date, phone text, email text, delivered_at timestamptz, signed_at timestamptz,
    customer_delivered_date date, departure_at timestamptz, arrival_at timestamptz, signature_data text, pod_r2_key text,
    pod_photo_keys jsonb NOT NULL DEFAULT '[]', pod_lat numeric, pod_lng numeric, pod_accuracy_m numeric, pod_located_at timestamptz);
  CREATE TABLE scm.delivery_issues (company_id bigint, delivery_order_id uuid);
  CREATE TABLE scm.delivery_order_items (company_id bigint, delivery_order_id uuid NOT NULL, line_no integer,
    item_code text NOT NULL, item_group text, description text, qty integer NOT NULL, uom text);
  CREATE TABLE scm.delivery_order_crew (company_id bigint, do_id uuid NOT NULL, driver_1_id uuid, driver_1_name text,
    driver_2_id uuid, helper_1_id uuid, helper_2_id uuid);
  CREATE TABLE scm.trips (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id bigint, trip_no text NOT NULL UNIQUE,
    trip_date date NOT NULL, driver_id uuid, helper_1_id uuid, helper_2_id uuid, warehouse_id uuid, status text,
    is_outsourced boolean NOT NULL DEFAULT false);
  CREATE TABLE scm.trip_stops (company_id bigint, trip_id uuid NOT NULL, stop_no integer, stop_type text, do_id uuid,
    customer_name text, address text);

  INSERT INTO public.positions (name) VALUES ('Outsource Transporter'), ('Sales');
  INSERT INTO public.roles (name, permissions, is_system, scope_to_pic) VALUES ('Staff', '["x"]', 0, 0);

  -- Another company and everything of its own that must not move.
  INSERT INTO public.companies (code, name, is_active) VALUES ('HOUZS', 'Invented Trading', 1);
  INSERT INTO public.users (email, name, role_id, position_id, status) VALUES ('staff@example.com', 'Invented Staff', 1, 2, 'active');
  INSERT INTO public.user_companies VALUES (1, 1);
  INSERT INTO scm.mfg_sales_orders (doc_no, company_id, so_date, debtor_name, status, customer_delivery_date)
    VALUES ('ZZ-SO-1', 1, '2020-01-01', 'Invented Customer', 'CONFIRMED', '2020-01-02');
  INSERT INTO scm.delivery_orders (company_id, do_number, debtor_name, created_by, do_date, status, customer_delivery_date)
    VALUES (1, 'ZZ-DO-1', 'Invented Customer', '00000000-0000-4000-8000-000000000001', '2020-01-01', 'LOADED', '2020-01-02');
  INSERT INTO scm.trips (company_id, trip_no, trip_date, status) VALUES (1, 'ZZ-TRIP-1', '2020-01-02', 'PLANNED');
`;

let admin: Sql;
let sql: Sql;

function urlFor(name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function applyMigration(file: string): Promise<void> {
  const stmts = splitSqlStatements(await readFile(join(migrationsDir, file), 'utf8')) as string[];
  await sql.begin(async (tx) => { for (const s of stmts) await tx.unsafe(s); });
}

function run(mode: 'plan' | 'apply') {
  return spawnSync(process.execPath, [SCRIPT], {
    encoding: 'utf8',
    timeout: 30_000,
    env: {
      PATH: process.env.PATH,
      DATABASE_URL: urlFor(DB),
      STORE_REVIEW_EMAIL: EMAIL,
      STORE_REVIEW_COMPANY_CODE: 'DEMO',
      MODE: mode,
      CONFIRM: 'CREATE THE STORE REVIEW DEMO',
    },
  });
}

function applied(): string {
  const res = run('apply');
  expect(res.stderr).toBe('');
  expect(res.stdout).toContain('verified on a fresh connection');
  return res.stdout;
}

const TABLES = [
  'public.companies', 'public.roles', 'public.users', 'public.user_companies', 'public.hr_employees',
  'public.assr_cases', 'public.projects', 'scm.drivers', 'scm.warehouses', 'scm.mfg_sales_orders',
  'scm.mfg_sales_order_items', 'scm.delivery_orders', 'scm.delivery_order_items', 'scm.delivery_order_crew',
  'scm.trips', 'scm.trip_stops',
];

async function everything(): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const t of TABLES) {
    const rows = await sql.unsafe<Array<{ r: string }>>(`SELECT to_jsonb(x)::text AS r FROM ${t} x ORDER BY 1`);
    out[t] = rows.map((x) => x.r);
  }
  return out;
}

const counts = (s: Record<string, string[]>) => Object.fromEntries(Object.entries(s).map(([t, r]) => [t, r.length]));

async function backdate(): Promise<void> {
  await sql.unsafe(`
    UPDATE scm.mfg_sales_orders SET so_date = '2020-03-01', customer_delivery_date = '2020-03-01',
      amended_delivery_date = '2020-03-02' WHERE doc_no = 'DEMO-SO-1';
    UPDATE scm.delivery_orders SET do_date = '2020-03-01', expected_delivery_at = '2020-03-01',
      customer_delivery_date = '2020-03-01' WHERE do_number = 'DEMO-DO-1';
    UPDATE scm.trips SET trip_date = '2020-03-01' WHERE trip_no = 'DEMO-TRIP-1';
  `);
}

async function demoDates() {
  const [r] = await sql`
    SELECT (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date::text AS today,
      (SELECT concat_ws(' ', so_date, customer_delivery_date, amended_delivery_date) FROM scm.mfg_sales_orders WHERE doc_no = 'DEMO-SO-1') AS so,
      (SELECT concat_ws(' ', do_date, expected_delivery_at, customer_delivery_date) FROM scm.delivery_orders WHERE do_number = 'DEMO-DO-1') AS delivery,
      (SELECT trip_date::text FROM scm.trips WHERE trip_no = 'DEMO-TRIP-1') AS trip`;
  return r as unknown as { today: string; so: string; delivery: string; trip: string };
}

async function ids() {
  const [r] = await sql<Array<{ demo: number; reviewer: number }>>`
    SELECT (SELECT id FROM public.companies WHERE code = 'DEMO')::int AS demo,
           (SELECT id FROM public.users WHERE email = ${EMAIL})::int AS reviewer`;
  return r!;
}

describePg('setup-store-review-demo against a throwaway database', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('refusing a non-local TEST_DATABASE_URL');
    admin = postgres(url, { max: 1, onnotice: () => {} });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${DB}`);
    sql = postgres(urlFor(DB), { max: 1, prepare: false, onnotice: () => {} });
    db.current = drizzle(sql, { schema });
  });

  afterAll(async () => {
    await sql?.end();
    if (admin) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await sql.unsafe(FIXTURE);
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    const trigger = files.filter((f) => f.endsWith('_fix_fleet_sync_user_to_tms.sql'));
    const hr = files.filter((f) => f >= '2026102' && /^\d{8}T\d{4}_hr_/.test(f));
    for (const f of [...trigger, ...hr]) await applyMigration(f);
  }, 60_000);

  test('plan keeps nothing', async () => {
    const before = await everything();
    const res = run('plan');
    expect(res.stderr).toBe('');
    expect(res.stdout).toContain('employee DEMO-EMP-1 created');
    expect(await everything()).toEqual(before);
  });

  test('apply creates one employee in DEMO, a second run only moves the delivery to today, other companies never move', async () => {
    const before = await everything();
    applied();
    const first = await everything();
    for (const t of TABLES) expect(first[t]).toEqual(expect.arrayContaining(before[t]!));

    const { demo, reviewer } = await ids();
    expect(await sql`SELECT company_id::int, emp_no, user_id, status, basic_salary_sen::int AS pay, epf_enabled, socso_enabled, eis_enabled, pcb_enabled FROM public.hr_employees`)
      .toEqual([{ company_id: demo, emp_no: 'DEMO-EMP-1', user_id: reviewer, status: 'ACTIVE', pay: 0, epf_enabled: false, socso_enabled: false, eis_enabled: false, pcb_enabled: false }]);

    await backdate();
    expect(applied()).not.toContain('created');
    const dates = await demoDates();
    expect(dates.so).toBe(`${dates.today} ${dates.today}`);
    expect(dates.delivery).toBe(`${dates.today} ${dates.today} ${dates.today}`);
    expect(dates.trip).toBe(dates.today);
    const second = await everything();
    expect(counts(second)).toEqual(counts(first));
    for (const t of TABLES) expect(second[t]).toEqual(expect.arrayContaining(before[t]!));
  });

  test('a completed demo delivery is brought back to not delivered', async () => {
    applied();
    await sql.unsafe(`
      UPDATE scm.delivery_orders SET status = 'DELIVERED', delivered_at = now(), arrival_at = now(), signature_data = 'x',
        pod_r2_key = 'k', pod_photo_keys = '["k"]' WHERE do_number = 'DEMO-DO-1';
      UPDATE scm.mfg_sales_orders SET status = 'DELIVERED' WHERE doc_no = 'DEMO-SO-1';
      UPDATE scm.trips SET status = 'COMPLETED' WHERE trip_no = 'DEMO-TRIP-1';
      INSERT INTO scm.delivery_issues SELECT company_id, id FROM scm.delivery_orders;`);
    applied();
    expect((await sql`SELECT status, delivered_at, arrival_at, signature_data, pod_r2_key, pod_photo_keys::text AS photos
      FROM scm.delivery_orders WHERE do_number = 'DEMO-DO-1'`)[0])
      .toEqual({ status: 'LOADED', delivered_at: null, arrival_at: null, signature_data: null, pod_r2_key: null, photos: '[]' });
    expect((await sql`SELECT status FROM scm.mfg_sales_orders WHERE doc_no = 'DEMO-SO-1'`)[0]!.status).toBe('CONFIRMED');
    expect((await sql`SELECT status FROM scm.trips WHERE trip_no = 'DEMO-TRIP-1'`)[0]!.status).toBe('IN_PROGRESS');
    expect((await sql`SELECT company_id::int FROM scm.delivery_issues`).map((r) => r.company_id)).toEqual([1]);
  });

  test('an employee HR linked in DEMO is left as it is', async () => {
    applied();
    await sql`UPDATE public.hr_employees SET emp_no = 'ZZ0009', name = 'Renamed By HR', basic_salary_sen = 100`;
    const before = await everything();
    applied();
    expect((await everything())['public.hr_employees']).toEqual(before['public.hr_employees']);
  });

  test.each([
    ['the login is linked to an employee of another company', `INSERT INTO public.hr_employees (company_id, emp_no, name, user_id) SELECT 1, 'ZZ0001', 'Invented', id FROM public.users WHERE email = '${EMAIL}'`, 'outside DEMO'],
    ['its number belongs to a record that is not linked to the login', `UPDATE public.hr_employees SET user_id = NULL`, 'not linked to the review login'],
    ['the demo delivery is no longer crewed to the login', `UPDATE scm.delivery_order_crew SET driver_1_id = NULL`, "no longer the script's own record"],
    ['the demo trip number is in another company', `UPDATE scm.trips SET company_id = 1 WHERE trip_no = 'DEMO-TRIP-1'`, 'exists in another company'],
    ['the demo order number is in another company', `UPDATE scm.mfg_sales_orders SET company_id = 1 WHERE doc_no = 'DEMO-SO-1'`, 'exists in another company'],
  ])('stops and writes nothing when %s', async (_label, breakIt, words) => {
    applied();
    await backdate();
    await sql.unsafe(breakIt);
    const before = await everything();
    const res = run('apply');
    expect(res.status).toBe(1);
    expect(res.stderr).toContain(words.toLowerCase());
    expect(res.stderr).not.toContain(EMAIL);
    expect(await everything()).toEqual(before);
  });

  test('the punch clock opens for the account, and nothing of it reaches another company\'s payroll or HRIS', async () => {
    applied();
    const { demo, reviewer } = await ids();
    const { attendance } = await import('../src/routes/attendance');
    const app = new Hono<{ Variables: { user: unknown; companyId: number } }>();
    app.use('*', async (c, next) => {
      c.set('user', { id: reviewer, permissions: [] });
      c.set('companyId', demo);
      await next();
    });
    app.route('/', attendance as never);

    const me = await app.request('/me', {}, {});
    expect(await me.json()).toMatchObject({ linked: true, employee: { empNo: 'DEMO-EMP-1' } });
    const form = new FormData();
    form.set('action', 'CLOCK_IN');
    const punch = await app.request('/punch', { method: 'POST', body: form }, {});
    expect(await punch.json()).toMatchObject({ ok: true, action: 'CLOCK_IN' });

    const [other] = await sql<Array<{ id: number }>>`
      INSERT INTO public.hr_employees (company_id, emp_no, name) VALUES (1, 'ZZ0001', 'Invented Staff') RETURNING id::int`;
    await sql`INSERT INTO public.hr_attendance (company_id, employee_id, work_date, clock_in_at)
      VALUES (1, ${other!.id}, (now() AT TIME ZONE 'Asia/Kuala_Lumpur')::date, now())`;

    const { computePeriod } = await import('../src/routes/lib/hr-payroll-store');
    const today = (await demoDates()).today;
    const houzs = await computePeriod(db.current as never, 1, today.slice(0, 7), today);
    expect(houzs.map((p) => p.employeeId)).toEqual([other!.id]);

    const { runHrisAttendancePush } = await import('../src/routes/lib/hr-hris-push');
    const { resetDemoCompanyCache } = await import('../src/services/demoCompany');
    const push = async (lookup: () => Promise<unknown>) => {
      resetDemoCompanyCache();
      const sent: string[] = [];
      await runHrisAttendancePush(
        {
          HRIS_ATTENDANCE_KEY: 'k'.repeat(32),
          HRIS_ATTENDANCE_URL: 'https://zztest.invalid/attendance',
          STORE_REVIEW_COMPANY_CODE: 'DEMO',
          DB: { prepare: () => ({ bind: () => ({ first: lookup }) }) },
        } as never,
        new Date(),
        (async (_url: unknown, init: { body: string }) => {
          sent.push(...(JSON.parse(init.body) as { records: Array<{ employee_no: string }> }).records.map((r) => r.employee_no));
          return new Response('{}');
        }) as never,
      );
      return sent;
    };
    expect(await push(async () => ({ id: demo }))).toEqual(['ZZ0001']);
    await expect(push(async () => { throw new Error('down'); })).rejects.toThrow('nothing was sent');
  });
});
