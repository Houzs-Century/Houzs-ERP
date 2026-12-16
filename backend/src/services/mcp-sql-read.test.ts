import { describe, expect, it } from "vitest";
import { SQL_READ_CALLS, sqlCallRefusal } from "./mcp-sql-read";
import { alertSwitches, dollarParams, loadAlertItems } from "./mcp-alerts-store";
import { ALERT_TYPE_KEYS } from "./mcp-alerts";

describe("sqlRead call allowlist (round-3 review 2026-12-17)", () => {
  it("every query my_alerts sends through sqlRead passes", async () => {
    const seen: string[] = [];
    const q = async (text: string) => {
      seen.push(text);
      return [];
    };
    await alertSwitches(q);
    await loadAlertItems(q, new Set(ALERT_TYPE_KEYS), "2026-12-17", Date.parse("2026-12-17T00:00:00Z"), { forUser: 7, companyId: 1 });
    expect(seen.length).toBeGreaterThan(3);
    for (const t of seen) expect(sqlCallRefusal(dollarParams(t)), t).toBeNull();
  });

  it("any call not listed is refused, whatever its name or spelling", () => {
    for (const q of [
      "SELECT pg_create_physical_replication_slot('zz')",
      "SELECT pg_drop_replication_slot('zz')",
      "SELECT * FROM pg_replication_origin_create('zz')",
      "SELECT some_new_function(1)",
      'SELECT "pg_advisory_lock"(1)',
      'SELECT "COUNT"(1)',
      "SELECT pg_catalog.count(1)",
      "SELECT public.exec_sql('x')",
      "SELECT 1 -- x",
      "SELECT 1 /* x */",
      "SELECT $$x$$",
      "SELECT $t$x$t$",
      "SELECT E'\\x'",
      "SELECT U&'x'",
      "SELECT 'unclosed",
    ]) expect(sqlCallRefusal(q), q).not.toBeNull();
  });

  it("strings are skipped, listed calls and keywords pass", () => {
    expect(sqlCallRefusal("SELECT count(*), COALESCE(sum(x), 0) FROM t WHERE a IN (SELECT b FROM u) AND note = 'pg_advisory_lock(1) -- not run' AND d < now() - interval '1 day'")).toBeNull();
    expect(sqlCallRefusal("SELECT lower(name), date_trunc('day', at)::date, x::numeric(10,2) FROM t WHERE y = $1 AND z = 'it''s'")).toBeNull();
    expect(SQL_READ_CALLS.has("pg_advisory_lock")).toBe(false);
  });
});
