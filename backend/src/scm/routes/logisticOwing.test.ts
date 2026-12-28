import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { fakeSb } from "../lib/fake-postgrest";
import { todayMyt } from "../lib/my-time";
import { logisticOverview } from "./logistic-overview";

vi.mock("../middleware/auth", () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => { await next(); } }));

const emptyStatement = { bind: () => emptyStatement, all: async () => ({ results: [] }), first: async () => null };
const daysAgo = (n: number) => new Date(Date.parse(`${todayMyt()}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

const order = (docNo: string, totalSen: number, paidSen: number) => ({
  doc_no: docNo, company_id: 1, status: "DELIVERED", local_total_sen: totalSen,
  balance_sen: totalSen, paid_total_sen: paidSen, balance_sen_live: totalSen - paidSen,
});
const delivery = (docNo: string, daysOld: number) => ({
  id: `do-${docNo}`, company_id: 1, so_doc_no: docNo, status: "DELIVERED", delivered_at: daysAgo(daysOld), do_date: daysAgo(daysOld), local_total_sen: 0,
});

const readOwing = async (orders: ReturnType<typeof order>[], deliveries: ReturnType<typeof delivery>[]) => {
  const app = new Hono();
  app.use("*", async (c, next) => {
    const set = (c as unknown as { set(k: string, v: unknown): void }).set.bind(c);
    set("supabase", fakeSb({ mfg_sales_orders: orders, mfg_sales_orders_with_payment_totals: orders, delivery_orders: deliveries }, {}, [], [], null));
    set("companyId", 1);
    set("houzsUser", { id: 7, position_name: "Logistic Manager", permissions_set: new Set(["scm.transportation"]) });
    set("user", { id: "u1" });
    await next();
  });
  app.route("/", logisticOverview);
  const res = await app.request("/", {}, { DB: { prepare: () => emptyStatement } });
  expect(res.status).toBe(200);
  const body = (await res.json()) as Record<"deliveredOwing" | "deliveredOwingOver30", { count: number; balanceSen: number; oldestDays: number }>;
  return { all: body.deliveredOwing, over30: body.deliveredOwingOver30 };
};

describe("Logistic Overview, delivered and still owing", () => {
  it("leaves out an order its payments have settled", async () => {
    const r = await readOwing([order("SO-PAID", 1000, 1000)], [delivery("SO-PAID", 40)]);
    expect(r.all).toEqual({ count: 0, balanceSen: 0, oldestDays: 0 });
    expect(r.over30).toEqual({ count: 0, balanceSen: 0, oldestDays: 0 });
  });

  it("counts a part-paid order at what is left, and only the old one as over 30 days", async () => {
    const r = await readOwing(
      [order("SO-OLD", 1000, 700), order("SO-NEW", 500, 0), order("SO-OVER", 100, 150)],
      [delivery("SO-OLD", 40), delivery("SO-NEW", 5), delivery("SO-OVER", 60)],
    );
    expect(r.all).toEqual({ count: 2, balanceSen: 800, oldestDays: 40 });
    expect(r.over30).toEqual({ count: 1, balanceSen: 300, oldestDays: 40 });
  });
});
