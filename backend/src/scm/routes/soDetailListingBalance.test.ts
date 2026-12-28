import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { fakeSb } from "../lib/fake-postgrest";
import { reports } from "./reports";

vi.mock("../middleware/auth", () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));

const line = (id: string, docNo: string, lineTotalSen: number, orderTotalSen: number, day: string) => ({
  id, doc_no: docNo, company_id: 1, line_date: day, item_code: id, total_sen: lineTotalSen,
  balance_sen: lineTotalSen, payment_status: "Unchecked", variants: null,
  mfg_sales_orders: { doc_no: docNo, so_date: day, status: "CONFIRMED", local_total_sen: orderTotalSen, balance_sen: orderTotalSen },
});
const payment = (docNo: string, amountSen: number) => ({ company_id: 1, so_doc_no: docNo, amount_sen: amountSen, paid_at: "2026-12-01" });

type Listed = { id: string; balance_sen: number | null; payment_status: string | null };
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
  return rows.map((r) => [r.id, r.balance_sen, r.payment_status]);
};

describe("Sales Order Details, balance and payment status", () => {
  it("shows nothing owed on an order its payments have settled", async () => {
    expect(await list([line("A1", "SO-A", 600, 1000, "2026-12-02"), line("A2", "SO-A", 400, 1000, "2026-12-02")], [payment("SO-A", 700), payment("SO-A", 300)]))
      .toEqual([["A1", 0, "paid"], ["A2", null, "paid"]]);
  });

  it("puts what the order still owes on its first line only, so a column total is right", async () => {
    const rows = await list(
      [line("B1", "SO-B", 600, 1000, "2026-12-03"), line("B2", "SO-B", 400, 1000, "2026-12-03"), line("C1", "SO-C", 500, 500, "2026-12-01")],
      [payment("SO-B", 250)],
    );
    expect(rows).toEqual([["B1", 750, "partial"], ["B2", null, "partial"], ["C1", 500, "unpaid"]]);
  });

  it("keeps an overpaid order negative, and says nothing about an order with no total", async () => {
    expect(await list([line("D1", "SO-D", 100, 100, "2026-12-03"), line("E1", "SO-E", 0, 0, "2026-12-01")], [payment("SO-D", 150)]))
      .toEqual([["D1", -50, "paid"], ["E1", 0, null]]);
  });
});
