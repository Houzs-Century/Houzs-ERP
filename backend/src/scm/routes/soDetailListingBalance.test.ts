import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { fakeSb } from "../lib/fake-postgrest";
import { reports } from "./reports";

vi.mock("../middleware/auth", () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));

const line = (id: string, docNo: string, lineTotalSen: number, orderTotalSen: number, day: string, status: string, lineNo: number) => ({
  id, doc_no: docNo, company_id: 1, line_date: day, line_no: lineNo, item_code: id, total_sen: lineTotalSen,
  balance_sen: lineTotalSen, variants: null,
  mfg_sales_orders: { doc_no: docNo, so_date: day, status, local_total_sen: orderTotalSen, balance_sen: orderTotalSen },
});
const payment = (docNo: string, amountSen: number) => ({ company_id: 1, so_doc_no: docNo, amount_sen: amountSen, paid_at: "2026-12-01" });

type Listed = { id: string; balance_sen: number | null };
const list = async (items: ReturnType<typeof line>[], payments: ReturnType<typeof payment>[]) => {
  const app = new Hono();
  app.use("*", async (c, next) => {
    const set = (c as unknown as { set(k: string, v: unknown): void }).set.bind(c);
    set("supabase", fakeSb({ mfg_sales_order_items: items, mfg_sales_order_payments: payments }, {}, [], [], null));
    set("companyId", 1);
    set("houzsUser", { id: 1, position_name: null, permissions_set: new Set(["*"]) });
    set("user", { id: "u1" });
    await next();
  });
  app.route("/", reports);
  const res = await app.request("/sales-order-detail-listing", {}, {});
  expect(res.status).toBe(200);
  const { rows } = (await res.json()) as { rows: Listed[] };
  return rows.map((r) => [r.id, r.balance_sen]);
};

describe("Sales Order Details, balance", () => {
  it("shows nothing owed on an order its payments have settled", async () => {
    expect(await list([line("A1", "SO-A", 600, 1000, "2026-12-02", "CONFIRMED", 1), line("A2", "SO-A", 400, 1000, "2026-12-02", "CONFIRMED", 2)], [payment("SO-A", 700), payment("SO-A", 300)]))
      .toEqual([["A1", 0], ["A2", null]]);
  });

  it("puts what the order still owes on its first line only, so a column total is right", async () => {
    const rows = await list(
      [line("B1", "SO-B", 600, 1000, "2026-12-03", "CONFIRMED", 2), line("B2", "SO-B", 400, 1000, "2026-12-03", "CONFIRMED", 1), line("C1", "SO-C", 500, 500, "2026-12-01", "CONFIRMED", 1)],
      [payment("SO-B", 250)],
    );
    expect(rows).toEqual([["B2", 750], ["B1", null], ["C1", 500]]);
  });

  it("keeps an overpaid order negative, and reads an order with no total as 0", async () => {
    expect(await list([line("D1", "SO-D", 100, 100, "2026-12-03", "CONFIRMED", 1), line("E1", "SO-E", 0, 0, "2026-12-01", "CONFIRMED", 1)], [payment("SO-D", 150), payment("SO-E", 40)]))
      .toEqual([["D1", -50], ["E1", 0]]);
  });

  it.each(["DRAFT", "CANCELLED"])("owes nothing on a %s order", async (status) => {
    expect(await list([line("F1", "SO-F", 100, 100, "2026-12-03", status, 1)], [])).toEqual([["F1", 0]]);
  });
});
