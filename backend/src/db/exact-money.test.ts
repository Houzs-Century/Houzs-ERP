import { describe, expect, it } from "vitest";
import { rewriteDialect, toPgPlaceholders } from "./d1-compat";
import { exactMoneyRow } from "./exact-money";

describe("exactMoneyRow", () => {
  it("reads the text of an exact column as the number a float column gave", () => {
    const row = { id: 7, total_sales: "589034.05", misc_cost: "0.30", license_fee: "12.00", rental: 1800.5, notes: "12.50" };
    expect(exactMoneyRow(row, ["total_sales", "misc_cost", "license_fee", "rental"])).toEqual(
      { id: 7, total_sales: 589034.05, misc_cost: 0.3, license_fee: 12, rental: 1800.5, notes: "12.50" });
  });

  it("leaves a number, a null, an empty text and a word as they are", () => {
    const row = { amount: 19.99, a: null as string | null, b: "", c: "n/a", d: " " };
    expect(exactMoneyRow(row, ["amount", "a", "b", "c", "d", "absent"])).toEqual(row);
  });

  it("returns a copy and passes a missing row through", () => {
    const row = { amount: "5.10" };
    expect(exactMoneyRow(row, ["amount"])).not.toBe(row);
    expect(row.amount).toBe("5.10");
    expect(exactMoneyRow(null, ["amount"])).toBeNull();
    expect(exactMoneyRow(undefined, ["amount"])).toBeUndefined();
  });

  it("sums exact columns read this way without joining text", () => {
    const rows = [{ amount: "0.10" }, { amount: "0.20" }].map((r) => exactMoneyRow(r, ["amount"]));
    const total = rows.reduce((t, r) => t + (r.amount as unknown as number), 0);
    expect(Math.round(total * 100)).toBe(30);
  });
});

describe("the float read of an exact column", () => {
  it("reaches Postgres as written", () => {
    const sql = "SELECT COALESCE(SUM(CAST(l.amount AS DOUBLE PRECISION)), 0) AS total FROM project_finance_lines l WHERE l.project_id = ?";
    expect(toPgPlaceholders(rewriteDialect(sql))).toBe(sql.replace("?", "$1"));
  });
});
