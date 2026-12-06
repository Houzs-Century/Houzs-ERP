import type { Sql } from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import { withEgressCaller } from "../lib/rest-egress";
import { countPoolerBytes, sqlTable } from "./pooler-egress";

const LOG_DAY = new Date("2026-12-09T03:00:00Z");
const OTHER_DAY = new Date("2026-12-10T00:00:01Z");
const ROWS = [{ doc_no: "SO-1", note: "x".repeat(40) }];

class FakeQuery extends Promise<unknown> {
  execute() {
    return this;
  }
}

function query(rows: unknown) {
  return new FakeQuery((resolve) => resolve(rows));
}

function fakeSql(): Sql {
  const sql = Object.assign((..._args: unknown[]) => query(ROWS), {
    unsafe: (_text: string) => query(ROWS),
    begin: async (fn: (tx: Sql) => Promise<unknown>) => fn(sql as unknown as Sql),
    json: (x: unknown) => ({ json: x }),
  });
  return sql as unknown as Sql;
}

describe("pooler-egress", () => {
  afterEach(() => vi.restoreAllMocks());

  it("names the first table a statement touches", () => {
    expect(sqlTable('SELECT * FROM "mfg_sales_orders" s JOIN x ON true')).toBe("mfg_sales_orders");
    expect(sqlTable("insert into public.announcements (a) values ($1)")).toBe("public.announcements");
    expect(sqlTable("select 1")).toBe("-");
  });

  it("logs each awaited query once with table, caller, rows and bytes, inside and outside a transaction", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const sql = countPoolerBytes(fakeSql(), LOG_DAY);
    const got = await withEgressCaller("GET /api/scm/so/:id", async () => {
      const a = await sql`SELECT * FROM mfg_sales_orders WHERE id = ${1}`;
      const b = await sql.unsafe("select * from purchase_orders");
      const c = await sql.begin(async (tx) => tx.unsafe("update stock_lots set x = 1"));
      return [a, b, c];
    });
    expect(got).toEqual([ROWS, ROWS, ROWS]);
    const bytes = JSON.stringify(ROWS).length;
    expect(log.mock.calls.map((c) => c[0])).toEqual([
      { msg: "pooler-bytes", table: "mfg_sales_orders", caller: "GET /api/scm/so/:id", rows: 1, bytes },
      { msg: "pooler-bytes", table: "purchase_orders", caller: "GET /api/scm/so/:id", rows: 1, bytes },
      { msg: "pooler-bytes", table: "stock_lots", caller: "GET /api/scm/so/:id", rows: 1, bytes },
    ]);
  });

  it("never fails a query because its result cannot be counted", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const raw = fakeSql();
    const big = [{ n: BigInt(1) }];
    const sql = countPoolerBytes(Object.assign(raw, { unsafe: () => query(big) }), LOG_DAY);
    expect(await sql.unsafe("select * from t")).toBe(big);
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ table: "t", rows: -1, bytes: -1 }));
  });

  it("leaves helpers that are not queries alone", () => {
    const sql = countPoolerBytes(fakeSql(), LOG_DAY);
    expect(sql.json({ a: 1 })).toEqual({ json: { a: 1 } });
  });

  it("returns the client untouched and logs nothing on any other day", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const raw = fakeSql();
    const sql = countPoolerBytes(raw, OTHER_DAY);
    expect(sql).toBe(raw);
    await sql`SELECT * FROM t`;
    expect(log).not.toHaveBeenCalled();
  });
});
