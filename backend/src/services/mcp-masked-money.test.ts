import { describe, expect, it } from "vitest";
import { HIDDEN_MONEY, redactMoney } from "./mcp-access";
import { HIDDEN_MONEY_NOTE, hiddenFamilies, maskedKeysIn, maskHiddenMoney, maskingReads } from "./mcp-masked-money";
import { deliverySummaryReads, resolveWindow, salesSummaryReads, summariseSales, type Window } from "./mcp-quick";
import { runRound3Tool, type R3Read } from "./mcp-round3";

const NONE = { finance: false, productCost: false, pay: false, priceRules: false };

describe("money a person may not see prints hidden (no access), never 0", () => {
  it("redactMoney keeps the key and masks its value; null stays null", () => {
    const { value, removed } = redactMoney({ so: "ZZTEST-SO-1", totalSen: 900, marginSen: 0, unit_cost_sen: null, basic_salary: 3000 }, NONE);
    expect(value).toEqual({ so: "ZZTEST-SO-1", totalSen: 900, marginSen: HIDDEN_MONEY, unit_cost_sen: null, basic_salary: HIDDEN_MONEY });
    expect([...removed].sort()).toEqual(["basic_salary", "marginSen", "unit_cost_sen"]);
  });

  it("inventory stock value (total_value_sen, at cost) is cost: hidden without product-cost or finance sight", () => {
    expect(redactMoney({ item_code: "ZZTEST-A", total_qty: 3, total_value_sen: 9000 }, NONE).value).toEqual({ item_code: "ZZTEST-A", total_qty: 3, total_value_sen: HIDDEN_MONEY });
    expect(redactMoney({ total_value_sen: 9000 }, { ...NONE, productCost: true }).value).toEqual({ total_value_sen: 9000 });
    expect(hiddenFamilies(["total_value_sen"])).toEqual(["cost"]);
    expect(maskHiddenMoney({ totalValueRm: 90, totalQty: 3 }, ["cost"]).value).toMatchObject({ totalValueRm: HIDDEN_MONEY, totalQty: 3 });
  });

  it("a warehouse user (no product-cost or finance sight) gets every per-line stock value and COGS hidden", () => {
    const valuation = { rows: [{ item_code: "ZZTEST-A", qty: 4, value_sen: 12000 }], total_value_sen: 12000 };
    const analytics = { onHandValueSen: 50000, ownedValueSen: 40000, heldValueSen: 10000, cogsSen: 9000, trailingCogsSen: 27000, abc: { summary: { A: { skus: 2, valueSen: 30000 } } } };
    const warehouse = NONE;
    expect(redactMoney(valuation, warehouse).value).toEqual({ rows: [{ item_code: "ZZTEST-A", qty: 4, value_sen: HIDDEN_MONEY }], total_value_sen: HIDDEN_MONEY });
    expect(redactMoney(analytics, warehouse).value).toEqual({
      onHandValueSen: HIDDEN_MONEY,
      ownedValueSen: HIDDEN_MONEY,
      heldValueSen: HIDDEN_MONEY,
      cogsSen: HIDDEN_MONEY,
      trailingCogsSen: HIDDEN_MONEY,
      abc: { summary: { A: { skus: 2, valueSen: HIDDEN_MONEY } } },
    });
    expect(redactMoney(analytics, { ...NONE, productCost: true }).value).toEqual(analytics);
    expect(hiddenFamilies(["onHandValueSen", "value_sen"])).toEqual(["cost"]);
  });

  it("names the families behind the masked keys, credential keys name none", () => {
    expect(hiddenFamilies(["unit_cost_sen", "margin_pct"]).sort()).toEqual(["cost"]);
    expect(hiddenFamilies(["basic_salary"])).toEqual(["pay"]);
    expect(hiddenFamilies(["floor_price"])).toEqual(["priceRules"]);
    expect(hiddenFamilies(["password_hash", "api_key"])).toEqual([]);
    expect([...maskedKeysIn({ rows: [{ a: 1, costSen: HIDDEN_MONEY }], b: { marginPct: HIDDEN_MONEY } }, new Set())].sort()).toEqual(["costSen", "marginPct"]);
  });

  it("masks every field of a hidden family, a 0 and a partial total included, and the change % beside it", () => {
    const { value, masked } = maskHiddenMoney(
      { costRm: 0, grossProfitRm: 1200, grossProfitChangePct: 12, salesRm: 5000, noCostLast90Days: { count: 2, amountRm: 300 }, costedProducts: { products: 4 }, orders: 3 },
      ["cost"],
    );
    expect(masked).toBe(true);
    expect(value).toEqual({
      costRm: HIDDEN_MONEY,
      grossProfitRm: HIDDEN_MONEY,
      grossProfitChangePct: HIDDEN_MONEY,
      salesRm: 5000,
      noCostLast90Days: { count: 2, amountRm: 300 },
      costedProducts: { products: 4 },
      orders: 3,
      moneyNote: HIDDEN_MONEY_NOTE,
    });
  });

  it("leaves an answer alone when nothing is hidden", () => {
    const body = { costRm: 10 };
    expect(maskHiddenMoney(body, [])).toEqual({ value: body, masked: false });
  });

  it("sales_summary: a margin the person may not see is hidden, not dropped", () => {
    const w: Window = { from: "2026-12-01", to: "2026-12-20", label: "2026-12", months: 1, prev: { from: "2026-11-01", to: "2026-11-20" } };
    const s = (m: unknown) => ({ summary: { orders: 1, total_sales_sen: 100000, margin_pct: m } });
    expect(summariseSales(w, s(HIDDEN_MONEY), {}, null, null).goodsMarginPct).toBe(HIDDEN_MONEY);
    expect(summariseSales(w, s(31.5), {}, null, null).goodsMarginPct).toBe(31.5);
  });

  it("a quick answer read as a person with no cost sight never prints a cost as 0", async () => {
    const dashboard = { periods: [{ key: "2026-12", actual: { baseSen: 1000000, salesSen: 1000000, costOfSalesSen: 600000, grossProfitSen: 400000 } }] };
    const read = async (path: string): Promise<R3Read> => {
      if (path === "/api/scm/accounting/dashboard") return { ok: true, status: 200, value: redactMoney(dashboard, NONE).value, removed: [], target: path };
      return { ok: false, status: 403, message: "You don't have access to this.", note: "no access", target: path };
    };
    const o = await runRound3Tool({ read, origin: "https://erp.zztest.invalid", userId: 900001, now: Date.parse("2026-12-20T02:00:00Z") }, "company_report", { period: "month" });
    const text = o.result.content[0].text;
    expect(text).not.toMatch(/"(costOfSales|grossProfit)Rm":\s*[-\d]/);
    expect(text).not.toMatch(/"grossMarginPct":\s*[-\d]/);
    expect(text).toContain(HIDDEN_MONEY);
  });
});

describe("sales_summary and delivery_summary mask what a read hid", () => {
  const w = resolveWindow({ period: "2026-11" }, "2026-12-17");
  const fair = (marginPct: unknown) => ({ summary: { orders: 2, total_amount_sen: 300000, total_selling_sen: 280000, margin_pct: marginPct }, rows: [{ so_date: "2026-11-03", amount_sen: 300000, venue: "ZZTEST Showroom" }] });
  type Read = { ok: true; value: unknown };

  it("a sales person without cost sight: the margin reads hidden and the answer carries the note", async () => {
    if (!w) throw new Error("window");
    const m = maskingReads(async (path: string): Promise<Read> => ({ ok: true, value: redactMoney(path.includes("fair-report") ? fair(31.5) : {}, NONE).value }));
    const o = await salesSummaryReads(m.read, w);
    const body = m.mask(o.body()) as Record<string, unknown>;
    expect(body.goodsMarginPct).toBe(HIDDEN_MONEY);
    expect(body.salesRm).toBe(3000);
    expect(body.moneyNote).toBe(HIDDEN_MONEY_NOTE);
  });

  it("nothing hidden, nothing changed", async () => {
    if (!w) throw new Error("window");
    const m = maskingReads(async (path: string): Promise<Read> => ({ ok: true, value: path.includes("fair-report") ? fair(31.5) : {} }));
    const o = await salesSummaryReads(m.read, w);
    expect(m.mask(o.body())).toEqual(o.body());
    const d = maskingReads(async (): Promise<Read> => ({ ok: true, value: { period: { doCount: 1, doAmountSen: 50000 }, doNoCost: { count: 1, amountSen: 50000 } } }));
    const od = await deliverySummaryReads(d.read, w, "2026-11-01");
    expect(d.mask(od.body())).toEqual(od.body());
  });
});
