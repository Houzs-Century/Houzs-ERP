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
let paymentNo = 0;
const payment = (docNo: string, amountSen: number) => ({ id: `p${++paymentNo}`, company_id: 1, so_doc_no: docNo, amount_sen: amountSen, paid_at: "2026-12-01" });

type Listed = { id: string; balance_sen: number | null };
const listAndReads = async (items: ReturnType<typeof line>[], payments: ReturnType<typeof payment>[]) => {
  const orders = [...new Map(items.map((i) => [i.doc_no, { ...i.mfg_sales_orders, company_id: i.company_id }])).values()];
  const sb = fakeSb({ mfg_sales_order_items: items, mfg_sales_orders: orders, mfg_sales_order_payments: payments }, {}, [], [], null);
  return { rows: await listFrom(sb, ""), reads: sb.reads };
};
const listFrom = async (sb: ReturnType<typeof fakeSb>, query: string) => {
  const app = new Hono();
  app.use("*", async (c, next) => {
    const set = (c as unknown as { set(k: string, v: unknown): void }).set.bind(c);
    set("supabase", sb);
    set("companyId", 1);
    set("houzsUser", { id: 1, position_name: null, permissions_set: new Set(["*"]) });
    set("user", { id: "u1" });
    await next();
  });
  app.route("/", reports);
  const res = await app.request(`/sales-order-detail-listing${query}`, {}, {});
  expect(res.status).toBe(200);
  const { rows } = (await res.json()) as { rows: Listed[] };
  return rows.map((r) => [r.id, r.balance_sen]);
};

const list = async (...args: Parameters<typeof listAndReads>) => (await listAndReads(...args)).rows;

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

describe("Sales Order Details, reads", () => {
  it("lists newest line date first, then order number down, line number up with blanks last, then id", async () => {
    const items = [
      line("a", "SO-1", 1, 1, "2026-12-01", "CONFIRMED", 1),
      { ...line("b", "SO-2", 1, 1, "2026-12-03", "CONFIRMED", 1), line_no: null as unknown as number },
      line("d", "SO-2", 1, 1, "2026-12-03", "CONFIRMED", 2),
      line("c", "SO-2", 1, 1, "2026-12-03", "CONFIRMED", 2),
      line("e", "SO-3", 1, 1, "2026-12-03", "CONFIRMED", 5),
      line("f", "SO-1", 1, 1, "2026-12-04", "CONFIRMED", 9),
    ];
    expect((await list(items, [])).map(([id]) => id)).toEqual(["f", "e", "c", "d", "b", "a"]);
  });

  it("reads lines, orders and payments once each, however many orders there are", async () => {
    const items = Array.from({ length: 450 }, (_, i) => line(`L${String(i).padStart(4, "0")}`, `SO-${String(i).padStart(4, "0")}`, 100, 100, "2026-12-01", "CONFIRMED", 1));
    const { rows, reads } = await listAndReads(items, items.map((i) => payment(i.doc_no, 40)));
    expect(rows).toHaveLength(450);
    expect(rows.every(([, balance]) => balance === 60)).toBe(true);
    expect(reads).toHaveLength(3);
  });

  it("leaves out another company's lines and any line whose order is not there", async () => {
    const other = { ...line("x", "SO-X", 1, 1, "2026-12-01", "CONFIRMED", 1), company_id: 2 };
    const sb = fakeSb({
      mfg_sales_order_items: [line("a", "SO-1", 1, 1, "2026-12-01", "CONFIRMED", 1), line("g", "SO-GONE", 1, 1, "2026-12-01", "CONFIRMED", 1), other],
      mfg_sales_orders: [{ company_id: 1, doc_no: "SO-1", status: "CONFIRMED", local_total_sen: 1 }, { company_id: 2, doc_no: "SO-X", status: "CONFIRMED", local_total_sen: 1 }],
      mfg_sales_order_payments: [],
    }, {}, [], [], null);
    expect(await listFrom(sb, "")).toEqual([["a", 1]]);
  });
});
