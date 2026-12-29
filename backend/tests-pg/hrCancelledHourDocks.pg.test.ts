import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

/** The cancelled columns and restore-cancelled-hour-docks.mjs against a throwaway database:
 *  the script marks what HR cancelled and nothing that is docked now moves. */

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const DB = 'hr_cancelled_hour_docks';
const SCRIPT = fileURLToPath(new URL('../scripts/restore-cancelled-hour-docks.mjs', import.meta.url));
const migrationsDir = fileURLToPath(new URL('../src/db/migrations-pg/', import.meta.url));

let admin: Sql;
let sql: Sql;

function urlFor(name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

async function migrationSql(suffix: string): Promise<string> {
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(suffix));
  if (files.length !== 1) throw new Error(`expected exactly one *${suffix} migration, found ${files.length}: ${files.join(', ')}`);
  return readFile(join(migrationsDir, files[0]!), 'utf8');
}

function run(env: Record<string, string>) {
  return spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', timeout: 25_000, env: { PATH: process.env.PATH, DATABASE_URL: urlFor(DB), ...env } });
}
const plan = () => run({ MODE: 'plan' });
const apply = (rows: string) => run({ MODE: 'apply', CONFIRM: 'KEEP THE CANCELLED DOCKS CANCELLED', EXPECT_ROWS: rows });

const docks = async () =>
  (await sql<Array<{ r: string }>>`
    SELECT concat_ws(' ', company_id, employee_id, work_date, hours, source, cancelled_by, to_char(cancelled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS')) AS r
      FROM hr_hour_deductions ORDER BY employee_id, work_date`).map((x) => x.r);

const cancel = (employee: number, day: string, hours: string, at: string) => sql`
  INSERT INTO audit_events (created_at, actor_id, action, entity_type, entity_id, meta)
  VALUES (${at}, 30, 'hr.hour_deductions.undo', 'hr_employee', ${String(employee)}, ${JSON.stringify({ employee_id: employee, work_date: day, hours, source: 'AUTO' })})`;

describePg('restore-cancelled-hour-docks against a throwaway database', () => {
  beforeAll(async () => {
    const parsed = new URL(url);
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') throw new Error('refusing a non-local TEST_DATABASE_URL');
    admin = postgres(url, { max: 1, onnotice: () => {} });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${DB}`);
    sql = postgres(urlFor(DB), { max: 1, prepare: false, onnotice: () => {} });
    await sql.unsafe('CREATE TABLE public.users (id serial PRIMARY KEY); CREATE TABLE public.departments (id serial PRIMARY KEY);');
    for (const m of ['0006_audit_events.sql', '_hr_employees.sql', '_hr_attendance.sql', '_hr_working_hours.sql']) await sql.unsafe(await migrationSql(m));
    await sql`INSERT INTO hr_employees (company_id, emp_no, name) VALUES (1, 'ZZ1', 'Zz One'), (2, 'ZZ2', 'Zz Two')`;
    await sql`INSERT INTO hr_hour_deductions (company_id, employee_id, work_date, hours, source) VALUES (1, 1, '2026-12-01', 1.5, 'AUTO')`;
    const cancelled = await migrationSql('_hr_hour_deductions_cancelled.sql');
    await sql.unsafe(cancelled);
    await sql.unsafe(cancelled);
  });

  afterAll(async () => {
    await sql?.end();
    if (admin) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await admin.end();
    }
  });

  beforeEach(async () => {
    await sql`DELETE FROM hr_hour_deductions WHERE NOT (employee_id = 1 AND work_date = '2026-12-01')`;
    await sql`DELETE FROM audit_events`;
    await cancel(1, '2026-12-03', '0.47', '2026-12-28T06:52:18.5Z');
    await cancel(2, '2026-11-26', '4.50', '2026-12-28T09:35:00Z');
    await cancel(1, '2026-12-01', '9.00', '2026-12-28T07:00:00Z');
  });

  const DOCKED = '1 1 2026-12-01 1.50 AUTO';

  test('the migration leaves a dock on file docked', async () => {
    expect(await docks()).toEqual([DOCKED]);
  });

  test('plan writes nothing and names nobody', async () => {
    const res = plan();
    expect(res.stderr).toBe('');
    expect(res.stdout).toContain('3 cancels in the audit log; 2 to put back as cancelled (4.97h); 1 already have a dock row; 0 cannot be read');
    expect(res.stdout).not.toMatch(/Zz|ZZ|2026-1/);
    expect(await docks()).toEqual([DOCKED]);
  });

  test('apply keeps each in its own company with who and when, leaves the dock on file, and a second run finds none', async () => {
    const res = apply('2');
    expect(res.stdout).toContain('verified on a fresh connection: 2 rows cancelled; still docked 1 rows / 1.50h, as before');
    expect(res.status).toBe(0);
    const after = [DOCKED, '1 1 2026-12-03 0.47 AUTO 30 2026-12-28 06:52:18', '2 2 2026-11-26 4.50 AUTO 30 2026-12-28 09:35:00'];
    expect(await docks()).toEqual(after);
    expect(plan().stdout).toContain('0 to put back as cancelled (0h); 3 already have a dock row');
    expect(await docks()).toEqual(after);
  });

  test('apply writes nothing when the figure is not the plan\'s, or is missing', async () => {
    for (const rows of ['57', '']) {
      expect(apply(rows).status).toBe(1);
      expect(await docks()).toEqual([DOCKED]);
    }
  });
});
