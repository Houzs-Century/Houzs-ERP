import { readFile } from 'node:fs/promises';
import { PgDialect } from 'drizzle-orm/pg-core';
import postgres, { type TransactionSql } from 'postgres';
import { afterAll, describe, expect, test } from 'vitest';
import type { DB } from '../src/db/client';
import { closeRefusedClock, readRefusedClocks } from '../src/routes/lib/hr-refused-clocks';
import { assertDisposableTestDatabase } from './lib/doc-no-fixture';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;
const UNDO = new Error('rollback');

describePg('Finance and HR work lists on a real database', () => {
  const sql = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
  const dialect = new PgDialect();
  afterAll(() => sql.end());

  async function fresh(ddl: string, work: (tx: TransactionSql, db: DB) => Promise<void>) {
    assertDisposableTestDatabase(url);
    await sql.begin(async (tx) => {
      await tx.unsafe(ddl);
      const execute = (q: Parameters<PgDialect['sqlToQuery']>[0]) => {
        const built = dialect.sqlToQuery(q);
        return tx.unsafe(built.sql, built.params as never[]);
      };
      await work(tx, { execute } as unknown as DB);
      throw UNDO;
    }).catch((e: unknown) => { if (e !== UNDO) throw e; });
  }

  test('the new right goes to the two Finance roles only, and applying it twice changes nothing more', async () => {
    const migration = await readFile(new URL('../src/db/migrations-pg/20270101T1900_connect_payment_entered.sql', import.meta.url), 'utf8');
    await fresh(`CREATE SCHEMA IF NOT EXISTS scm;
      DROP TABLE IF EXISTS public.roles, scm.connect_payment_pushes CASCADE;
      CREATE TABLE public.roles (name text, permissions text);
      INSERT INTO public.roles VALUES ('Finance', '["a"]'), ('Finance Executive', '["b","a"]'), ('IT Admin', '["a"]');
      CREATE TABLE scm.connect_payment_pushes (id int); INSERT INTO scm.connect_payment_pushes VALUES (1);`, async (tx) => {
      await tx.unsafe(migration);
      await tx.unsafe(migration);
      const roles = await tx<{ name: string; permissions: string }[]>`SELECT name, permissions FROM public.roles ORDER BY name`;
      expect(roles.map((r) => [r.name, (JSON.parse(r.permissions) as string[]).sort()])).toEqual([
        ['Finance', ['a', 'scm.connect_payment.close']], ['Finance Executive', ['a', 'b', 'scm.connect_payment.close']], ['IT Admin', ['a']],
      ]);
      expect([...await tx`SELECT entered_at, entered_by FROM scm.connect_payment_pushes`]).toEqual([{ entered_at: null, entered_by: null }]);
    });
  });

  test('HR sees the refused records of its own company, a shared number in both, an unknown number in both, and closes one of its own', async () => {
    await fresh(`CREATE SCHEMA IF NOT EXISTS scm;
      DROP TABLE IF EXISTS public.hr_employees, scm.transfer_log CASCADE;
      CREATE TABLE public.hr_employees (company_id bigint, emp_no text, name text);
      INSERT INTO public.hr_employees VALUES (1, 't001 ', 'One'), (2, 'T002', 'Two'), (1, 'T003', 'Three here'), (2, 'T003', 'Three there');
      CREATE TABLE scm.transfer_log (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), transfer text, item_key text, status text, reason text,
        queued_at timestamptz DEFAULT now(), updated_at timestamptz, closed_at timestamptz, closed_by bigint);
      INSERT INTO scm.transfer_log (transfer, item_key, status, reason) VALUES
        ('hris_clock', 'T001|2026-12-19T01:00:00.000Z', 'refused', 'a shift cannot be longer than 16 hours'),
        ('hris_clock', 'T002|2026-12-19T01:00:00.000Z', 'refused', 'this employee had left or is archived'),
        ('hris_clock', 'T003|2026-12-19T01:00:00.000Z', 'refused', 'x'), ('hris_clock', 'T999|2026-12-19T01:00:00.000Z', 'refused', 'x'),
        ('hris_clock', 'T001|2026-12-18T01:00:00.000Z', 'closed', 'x'), ('connect_signal', 'T001|x', 'refused', 'x');`, async (tx, db) => {
      const now = new Date('2026-12-20T04:00:00Z');
      const one = await readRefusedClocks(db, 1, now);
      expect(one.map((r) => [r.empNo, r.name]).sort()).toEqual([['T001', 'One'], ['T003', 'Three here'], ['T999', null]]);
      const two = await readRefusedClocks(db, 2, now);
      expect(two.map((r) => r.empNo).sort()).toEqual(['T002', 'T003', 'T999']);
      const other = two.find((r) => r.empNo === 'T002')!;
      expect(await closeRefusedClock(db, 1, other.id, 7)).toBeNull();
      expect(await closeRefusedClock(db, 2, other.id, 7)).toBe('T002|2026-12-19T01:00:00.000Z');
      expect(await closeRefusedClock(db, 2, other.id, 7)).toBeNull();
      expect([...await tx`SELECT status, closed_by::int AS by FROM scm.transfer_log WHERE id = ${other.id}`]).toEqual([{ status: 'closed', by: 7 }]);
    });
  });
});
