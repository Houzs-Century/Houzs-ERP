import { describe, expect, it } from "vitest";
import { clampSoPage, soPageOnlyFunnelKeys, soServerFunnels, withSoFunnelSeeds } from "./so-list-server-funnels";

/* Owner 2026-10-17: BRANDING = ZANOTTI on the Sales Orders list filtered only the
   loaded 50 rows (9 left) while the footer kept "1-50 of 3,465 · 70 pages"; then
   every column funnel was to run over all orders. */
describe("Sales Order list column funnels", () => {
  it("pushes Branding, Customer Name and Currency on their own params and every header column through cols", () => {
    expect(soServerFunnels({ branding: ["ZANOTTI"], debtor_name: ["ALICE"], currency: ["MYR"], status: ["DRAFT"], city: ["KL", "—"] }))
      .toEqual({ debtorNames: ["ALICE"], currencies: ["MYR"], brandings: ["ZANOTTI"], cols: { status: ["DRAFT"], city: ["KL", "—"] } });
  });

  it("reads an empty or cleared funnel as no server filter", () => {
    expect(soServerFunnels({ branding: [], status: [] })).toEqual({ debtorNames: undefined, currencies: undefined, brandings: undefined, cols: undefined });
  });

  it("sends a date range as the range and the plain values as ticks", () => {
    const cond = "dateRange:2026-01-01..2026-01-31";
    expect(soServerFunnels({ so_date: [cond] }).cols).toBeUndefined();
    expect(soServerFunnels({ so_date: [cond, "2026-02-01"] }).cols).toEqual({ so_date: ["2026-02-01"] });
    expect(soPageOnlyFunnelKeys({ so_date: [cond] })).toEqual([]);
    expect(soServerFunnels({ so_date: [cond] })).toMatchObject({ from: "2026-01-01", to: "2026-01-31" });
  });

  it("names only the set funnels the server cannot answer as page-only", () => {
    expect(soPageOnlyFunnelKeys({ branding: ["ZANOTTI"], status: ["DRAFT"], stock_status: ["READY"], salesperson: [] })).toEqual(["stock_status"]);
    expect(soPageOnlyFunnelKeys({ branding: ["ZANOTTI"], city: ["KL"] })).toEqual([]);
  });

  it("seeds each server column with the server's values, leaving a column's own seed alone", () => {
    const cols = [{ key: "city" }, { key: "branding", filterSeedValues: ["ZANOTTI"] }, { key: "stock_status" }];
    expect(withSoFunnelSeeds({ city: ["JB", "KL"], branding: ["X"] }, cols))
      .toEqual([{ key: "city", filterSeedValues: ["JB", "KL"] }, { key: "branding", filterSeedValues: ["ZANOTTI"] }, { key: "stock_status" }]);
    expect(withSoFunnelSeeds(undefined, cols)).toBe(cols);
  });

  it("brings a page past the filtered set back to its last page", () => {
    expect(clampSoPage(69, 120, 50)).toBe(2);
    expect(clampSoPage(1, 120, 50)).toBe(1);
    expect(clampSoPage(5, 0, 50)).toBe(0);
  });
});

describe("Sales Order list column conditions (owner 2026-12-10)", () => {
  const M = String.fromCharCode(1);
  it("sends Doc No find / range, contains on a text column and a date range on a date column to the server", () => {
    const cf = {
      doc_no: [`${M}docRange:HC-SO-2612-001..HC-SO-2612-030`],
      city: [`${M}textContains:ipo`, "Ipoh"],
      processing_date: [`${M}dateRange:2026-12-01..2026-12-31`],
    };
    expect(soServerFunnels(cf).cols).toEqual({
      doc_no: [`${M}docRange:HC-SO-2612-001..HC-SO-2612-030`],
      city: [`${M}textContains:ipo`, "Ipoh"],
      processing_date: [`${M}dateRange:2026-12-01..2026-12-31`],
    });
    expect(soPageOnlyFunnelKeys(cf)).toEqual([]);
  });
  it("sends a quick date range as its days", () => {
    const sent = soServerFunnels({ customer_delivery_date: [`${M}preset:today`] }).cols?.customer_delivery_date[0] ?? "";
    expect(sent.slice(1)).toMatch(/^dateRange:\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/);
  });
  it("keeps a condition the server cannot answer page-local, never dropped", () => {
    const cf = { amount: [`${M}numRange:100..200`], salesperson: [`${M}textContains:ali`] };
    expect(soServerFunnels(cf).cols).toBeUndefined();
    expect(soPageOnlyFunnelKeys(cf)).toEqual(["amount", "salesperson"]);
  });
});
