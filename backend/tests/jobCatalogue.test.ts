// Lives in tests/ because it reads the source tree, and backend/src is
// typechecked against the Workers runtime where node:fs does not exist.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DB_CRON_JOBS, JOB_CADENCE_MIN } from "../src/services/jobHealth";

describe("JOB_CADENCE_MIN", () => {
  it("names exactly the jobs scheduled() tracks, so none reads as missed or never run", () => {
    const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
    const tracked = [...src.matchAll(/track\("([a-z0-9-]+)"/g)].map((m) => m[1]).sort();
    expect([...tracked, ...DB_CRON_JOBS].sort()).toEqual(Object.keys(JOB_CADENCE_MIN).sort());
  });

  it("names a pg_cron job only when a *_pg_cron.sql migration schedules it under that name", () => {
    const dir = new URL("../src/db/migrations-pg/", import.meta.url);
    const sql = readdirSync(dir).filter((f) => f.endsWith("_pg_cron.sql")).map((f) => readFileSync(new URL(f, dir), "utf8")).join("\n");
    for (const job of DB_CRON_JOBS) expect(sql).toContain(`cron.schedule(\n  '${job}'`);
  });
});
