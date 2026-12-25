import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const url = process.env.TEST_DATABASE_URL ?? "";
const describePg = url ? describe : describe.skip;
const migrationsDir = fileURLToPath(new URL("../src/db/migrations-pg/", import.meta.url));

describePg("hr_late_adjustments migration", () => {
  let sql: Sql;

  beforeAll(async () => {
    const parsed = new URL(url);
    if (!["127.0.0.1", "localhost"].includes(parsed.hostname) || parsed.pathname !== "/houzs_test") throw new Error("PG integration tests require the local disposable houzs_test database");
    sql = postgres(url, { max: 1, onnotice: () => {} });
    await sql.unsafe(`
      DROP TABLE IF EXISTS public.hr_late_adjustments;
      DROP TABLE IF EXISTS public.hr_pay_rule_versions;
      CREATE TABLE public.hr_pay_rule_versions (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, company_id bigint NOT NULL, effective_from date NOT NULL, rules jsonb NOT NULL, note text);
      INSERT INTO public.hr_pay_rule_versions (company_id, effective_from, rules) VALUES
        (1, '2026-01-01', '{"lateGraceMin":10,"shiftStartMin":540}'),
        (1, '2026-11-23', '{"lateGraceMin":10,"shiftStartMin":540,"sundayOtMultiplier":2}'),
        (2, '2026-01-01', '{"lateGraceMin":15}');`);
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith("_hr_late_adjustments.sql"));
    expect(files).toHaveLength(1);
    const migration = await readFile(join(migrationsDir, files[0]), "utf8");
    await sql.unsafe(migration);
    await sql.unsafe(migration);
  });

  afterAll(async () => {
    await sql.unsafe("DROP TABLE IF EXISTS public.hr_late_adjustments; DROP TABLE IF EXISTS public.hr_pay_rule_versions;");
    await sql.end();
  });

  test("only a company on 10 minutes gets one version from 2026-12-23, its other rules kept", async () => {
    const rows = await sql`SELECT company_id::int AS company_id, rules FROM public.hr_pay_rule_versions WHERE effective_from = '2026-12-23'`;
    expect(rows).toEqual([{ company_id: 1, rules: { lateGraceMin: 9, shiftStartMin: 540, sundayOtMultiplier: 2 } }]);
  });

  test("one adjustment per employee per day, never negative", async () => {
    await sql`INSERT INTO public.hr_late_adjustments (company_id, employee_id, work_date, late_min, reason) VALUES (1, 7, '2026-12-24', 0, 'x')`;
    await expect(sql`INSERT INTO public.hr_late_adjustments (company_id, employee_id, work_date, late_min, reason) VALUES (1, 7, '2026-12-24', 5, 'x')`).rejects.toThrow(/uq_hr_late_adjustments_day/);
    await expect(sql`INSERT INTO public.hr_late_adjustments (company_id, employee_id, work_date, late_min, reason) VALUES (1, 8, '2026-12-24', -1, 'x')`).rejects.toThrow(/check constraint/);
  });
});
