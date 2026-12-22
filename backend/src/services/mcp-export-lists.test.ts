import { describe, expect, it } from "vitest";
import { EXPORT_LISTS, exportQuery, fetchAllRows, runRound3Tool, type R3Ctx } from "./mcp-round3";

const ctxOf = (answer: Record<string, unknown>, asked: unknown[] = []): R3Ctx =>
  ({
    now: Date.parse("2026-12-22T02:00:00Z"),
    origin: "https://zztest.invalid",
    read: async (path: string, q?: unknown) => {
      asked.push([path, q]);
      return { ok: true, status: 200, value: answer };
    },
  }) as unknown as R3Ctx;

describe("export_excel lists", () => {
  it("uses each page's own date filter names, and refuses dates where there are none", () => {
    expect(exportQuery(EXPORT_LISTS.stock_transfers, { from: "2026-12-01", to: "2026-12-22" })).toEqual({ ok: true, q: { dateFrom: "2026-12-01", dateTo: "2026-12-22" } });
    expect(exportQuery(EXPORT_LISTS.drivers, { from: "2026-12-01" })).toEqual({ ok: false, message: "This list has no date filter." });
    expect(exportQuery(EXPORT_LISTS.lorries, {})).toEqual({ ok: true, q: { active: "false" } });
  });

  it("order lines are kept by their own order date", async () => {
    const got = await fetchAllRows(ctxOf({ lines: [{ soDate: "2026-11-30" }, { soDate: "2026-12-05" }] }), EXPORT_LISTS.sales_order_lines, {}, { from: "2026-12-01" });
    expect(got).toMatchObject({ ok: true, rows: [{ soDate: "2026-12-05" }] });
  });

  it("a page that stops at a number of rows says the file is cut", async () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ id: i, status: "POSTED" }));
    const out = await runRound3Tool(ctxOf({ purchaseReturns: rows }), "export_excel", { list: "purchase_returns" });
    expect(JSON.stringify(out.result)).toMatch(/only the latest 300/);
  });

  it("a status the page cannot take is applied to the rows, and refused when the rows have none", async () => {
    const asked: unknown[] = [];
    const ctx = ctxOf({ products: [{ code: "A", status: "ACTIVE" }, { code: "B", status: "INACTIVE" }] }, asked);
    const out = await runRound3Tool(ctx, "export_excel", { list: "products", status: "active" });
    expect(JSON.stringify(out.result)).toMatch(/\\"rows\\":1/);
    expect(asked).toEqual([["/api/scm/mfg-products", {}]]);
    expect((await runRound3Tool(ctxOf({ holidays: [{ date: "2026-12-25" }] }), "export_excel", { list: "holidays", status: "x" })).status).toBe(400);
  });
});
