import { describe, expect, it } from "vitest";
import { figuresOf, totalsOf, trendOf, groupBy, drillOf, heldVsComing, isHeld, forecastShareOf, estimatedColumnsOf, forecastKindOf, projectCount, type OvProject } from "./projectOverviewModel";

const NO_SPLIT = { mattSofa: 0, bedframe: 0, accessories: 0 };

const p = (o: Partial<OvProject>): OvProject => ({
  id: 1, code: "P1", name: "Fair", brand: "AKEMI", organizer: "MLE", venue: "MV", state: "KL", stage: "draft",
  startDate: "2026-10-02", endDate: "2026-10-04", eventType: "Exhibition", sizeSqm: null,
  keyed: { income: 0, cogs: 0, rental: 0, commission: 0, setup: 0, transport: 0, merchandise: 0, other: 0, cogsMattSofa: 0, cogsBedframe: 0, cogsAccessories: 0, transportFee: 0, transportSetup: 0 },
  salesOrders: { sen: 0, costSen: 0, count: 0, costSplit: NO_SPLIT }, chatReport: null, pnl: null, collection: { totalSen: 0, paidSen: 0 }, ...o,
});

describe("a Showroom project's month rows (owner 2026-12-09)", () => {
  it("count as one project, while every fair row counts as one", () => {
    const months = ["2026-06", "2026-07", "2026-08"].map((month) =>
      p({ id: 9, month, salesOrders: { sen: 1000_00, costSen: 0, count: 1, costSplit: NO_SPLIT } }));
    expect(projectCount([...months, p({ id: 1 }), p({ id: 2, month: null })])).toBe(3);
    expect(totalsOf([...months, p({ id: 1 })])).toMatchObject({ projects: 2, sales: 3000 });
    expect(projectCount([p({}), p({})])).toBe(2);
  });

  it("a showroom reads from its orders if any month does; it has no sales only if no month has any", () => {
    const sold = p({ id: 9, month: "2026-07", salesOrders: { sen: 500_00, costSen: 0, count: 1, costSplit: NO_SPLIT } });
    const quiet = p({ id: 9, month: "2026-08" });
    expect(totalsOf([sold, quiet])).toMatchObject({ projects: 1, fromSalesOrders: 1, noSales: 0 });
    expect(totalsOf([quiet, p({ id: 9, month: "2026-09" })])).toMatchObject({ projects: 1, fromSalesOrders: 0, noSales: 1 });
  });
});

describe("Project Overview figures", () => {
  it("uses the keyed books when they exist", () => {
    const f = figuresOf(p({ keyed: { income: 10000, cogs: 4000, rental: 2000, commission: 500, setup: 0, transport: 0, merchandise: 0, other: 0, cogsMattSofa: 0, cogsBedframe: 0, cogsAccessories: 0, transportFee: 0, transportSetup: 0 }, salesOrders: { sen: 999_00, costSen: 1_00, count: 1, costSplit: NO_SPLIT } }));
    expect(f).toMatchObject({ salesSource: "keyed", sales: 10000, cogs: 4000, gp: 6000, np: 3500, cogsFromSalesOrders: false });
  });

  it("falls back to the Sales Orders — amount for sales, cost for COGS — until the event is settled", () => {
    const f = figuresOf(p({ keyed: { income: 0, cogs: 0, rental: 2000, commission: 0, setup: 0, transport: 0, merchandise: 0, other: 0, cogsMattSofa: 0, cogsBedframe: 0, cogsAccessories: 0, transportFee: 0, transportSetup: 0 }, salesOrders: { sen: 8000_00, costSen: 3000_00, count: 3, costSplit: NO_SPLIT } }));
    expect(f).toMatchObject({ salesSource: "sales_orders", sales: 8000, cogs: 3000, gp: 5000, np: 3000, cogsFromSalesOrders: true });
  });

  it("an event with neither shows its booked cost as a loss and says so", () => {
    const f = figuresOf(p({ keyed: { income: 0, cogs: 0, rental: 2000, commission: 0, setup: 0, transport: 0, merchandise: 0, other: 0, cogsMattSofa: 0, cogsBedframe: 0, cogsAccessories: 0, transportFee: 0, transportSetup: 0 } }));
    expect(f).toMatchObject({ salesSource: "none", sales: 0, np: -2000 });
    expect(totalsOf([p({}), p({ salesOrders: { sen: 100_00, costSen: 0, count: 1, costSplit: NO_SPLIT } })])).toMatchObject({ projects: 2, noSales: 1, fromSalesOrders: 1, sales: 100 });
  });

  it("trend buckets by event start; groups largest sales first", () => {
    const ps = [p({ id: 1, startDate: "2026-09-10", salesOrders: { sen: 500_00, costSen: 0, count: 1, costSplit: NO_SPLIT } }), p({ id: 2, startDate: "2026-10-01", brand: "ZANOTTI", salesOrders: { sen: 900_00, costSen: 0, count: 1, costSplit: NO_SPLIT } })];
    const t = trendOf(ps, "2026-10-17", "month");
    expect(t).toHaveLength(12);
    expect(t.at(-1)).toMatchObject({ key: "2026-10", sales: 900 });
    expect(t.at(-2)).toMatchObject({ key: "2026-09", sales: 500 });
    expect(trendOf(ps, "2026-10-17", "quarter").at(-1)).toMatchObject({ key: "2026-Q4", sales: 900 });
    expect(groupBy(ps, (x) => x.brand).map((g) => g.key)).toEqual(["ZANOTTI", "AKEMI"]);
  });
  it("drills year, quarter, month, week by event start", () => {
    const ps = [p({ id: 1, startDate: "2025-03-10", salesOrders: { sen: 100_00, costSen: 0, count: 1, costSplit: NO_SPLIT } }), p({ id: 2, startDate: "2026-10-09", salesOrders: { sen: 900_00, costSen: 0, count: 1, costSplit: NO_SPLIT } }), p({ id: 3, startDate: "2026-10-30", salesOrders: { sen: 50_00, costSen: 0, count: 1, costSplit: NO_SPLIT } })];
    expect(drillOf(ps, { level: "years" }, "2026-10-17").map((b) => [b.key, b.sales])).toEqual([["2025", 100], ["2026", 950]]);
    expect(drillOf(ps, { level: "quarters", year: 2026 }, "2026-10-17").map((b) => b.sales)).toEqual([0, 0, 0, 950]);
    expect(drillOf(ps, { level: "months", year: 2026, quarter: 4 }, "2026-10-17")[0]).toMatchObject({ key: "2026-10", sales: 950, next: { level: "weeks", month: "2026-10" } });
    const yr = drillOf(ps, { level: "yearMonths", year: 2026 }, "2026-10-17");
    expect(yr).toHaveLength(12);
    expect(yr[9]).toMatchObject({ key: "2026-10", sales: 950 });
    expect(drillOf(ps, { level: "weeks", month: "2026-10" }, "2026-10-17").map((b) => [b.label, b.sales])).toEqual([["10/01–10/07", 0], ["10/08–10/14", 900], ["10/15–10/21", 0], ["10/22–10/31", 50]]);
  });

  it("an event with no COGS keyed splits its Sales Orders' cost by product group; what no line accounts for stays apart", () => {
    const t = totalsOf([p({ salesOrders: { sen: 1000_00, costSen: 400_00, count: 2, costSplit: { mattSofa: 250_00, bedframe: 100_00, accessories: 40_00 } } })]);
    expect(t).toMatchObject({ cogs: 400, cogsMattSofa: 250, cogsBedframe: 100, cogsAccessories: 40, cogsFromSo: 10 });
  });

  it("the event page's P&L wins when sent: costs follow the orders, service revenue beside sales", () => {
    const pnl = { fromOrders: true, sales: 73670, serviceRevenue: 500, cogs: { mattSofa: 19939, bedframe: 9960, accessories: 2752.7, other: 0 },
      rental: 38400, setup: 0, transportSetup: 0, others: 0, transportFee: 2946.8, commission: 10313.8, merchandise: 1473.4 };
    const f = figuresOf(p({ pnl }));
    expect(f).toMatchObject({ sales: 73670, serviceRevenue: 500, rental: 38400, commission: 10313.8, merchandise: 1473.4, transport: 2946.8 });
    expect(f.cogs).toBeCloseTo(32651.7, 2);
    expect(f.np).toBeCloseTo(73670 + 500 - 32651.7 - 38400 - 2946.8 - 10313.8 - 1473.4, 2);
    expect(totalsOf([p({ pnl })])).toMatchObject({ cogsMattSofa: 19939, transportFee: 2946.8, serviceRevenue: 500 });
  });
});


describe("Project Overview — future events in three layers (owner 2026-11-18)", () => {
  const pnl = (o: Partial<NonNullable<OvProject["pnl"]>>): NonNullable<OvProject["pnl"]> => ({
    fromOrders: false, sales: 0, serviceRevenue: 0, cogs: { mattSofa: 0, bedframe: 0, accessories: 0, other: 0 },
    rental: 0, setup: 0, transportSetup: 0, others: 0, transportFee: 0, commission: 0, merchandise: 0, ...o,
  });

  it("a future event's layered figures count, and the totals split into Actual / Forecast / Last event", () => {
    const future = p({ id: 2, startDate: "2027-01-10", endDate: "2027-01-12", pnl: pnl({
      sales: 90000, rental: 12000, cogs: { mattSofa: 30000, bedframe: 0, accessories: 0, other: 0 },
      layers: { estimated: true, lastEvent: { id: 1, code: "P0" }, split: {
        sales: { actual: 0, forecast: 90000, last_event: 0 },
        cost: { actual: 0, forecast: 0, last_event: 42000 },
        net: { actual: 0, forecast: 90000, last_event: -42000 },
      } },
    }) });
    const past = p({ id: 3, pnl: pnl({ sales: 10000, rental: 2000 }) });
    const t = totalsOf([future, past]);
    expect(t.sales).toBe(100000);
    expect(t.np).toBe(90000 - 42000 + 8000);
    expect(t.estimated).toBe(1);
    expect(t.split.sales).toEqual({ actual: 10000, forecast: 90000, last_event: 0 });
    expect(t.split.cost).toEqual({ actual: 2000, forecast: 0, last_event: 42000 });
    expect(t.split.net.actual + t.split.net.forecast + t.split.net.last_event).toBe(t.np);
  });

  it("a period in the future includes the events that start in it", () => {
    const ps = [p({ id: 4, startDate: "2027-02-03", pnl: pnl({ sales: 5000 }) }), p({ id: 5, startDate: "2026-10-02", pnl: pnl({ sales: 1 }) })];
    const inNextQuarter = ps.filter((x) => !!x.startDate && x.startDate >= "2027-01-01" && x.startDate <= "2027-03-31");
    expect(totalsOf(inNextQuarter)).toMatchObject({ projects: 1, sales: 5000 });
  });
});

describe("Project Overview - this month cut at today (owner 2026-11-19)", () => {
  const so = (rm: number) => ({ salesOrders: { sen: rm * 100, costSen: 0, count: 1, costSplit: NO_SPLIT } });
  it("splits held from still to come, an event starting today counted as held", () => {
    const s = heldVsComing([
      p({ id: 1, startDate: "2026-11-06", ...so(1000) }),
      p({ id: 2, startDate: "2026-11-19", ...so(500) }),
      p({ id: 3, startDate: "2026-11-27", ...so(300) }),
    ], "2026-11-19");
    expect(s?.held).toMatchObject({ projects: 2, sales: 1500 });
    expect(s?.coming).toMatchObject({ projects: 1, sales: 300 });
  });
  it("needs no split when every event is on one side of today", () => {
    expect(heldVsComing([p({ startDate: "2026-10-02" })], "2026-11-19")).toBeNull();
    expect(heldVsComing([p({ startDate: "2026-12-02" })], "2026-11-19")).toBeNull();
  });
});

describe("Project Overview - held means real sales (owner 2026-11-19)", () => {
  const layered = (forecast: number, last: number): OvProject["pnl"] => ({
    fromOrders: false, sales: forecast + last, serviceRevenue: 0, cogs: { mattSofa: 0, bedframe: 0, accessories: 0, other: 0 },
    rental: 0, setup: 0, transportSetup: 0, others: 0, transportFee: 0, commission: 0, merchandise: 0,
    layers: { estimated: true, split: { sales: { actual: 0, forecast, last_event: last }, cost: { actual: 0, forecast: 0, last_event: 0 }, net: { actual: 0, forecast, last_event: last } }, lastEvent: null },
  });
  it("an event that opened today with its sales still on the last event is still to come", () => {
    expect(isHeld(p({ startDate: "2026-11-19", pnl: layered(0, 36964) }), "2026-11-19")).toBe(false);
    expect(isHeld(p({ startDate: "2026-11-17" }), "2026-11-19")).toBe(true);
    expect(isHeld(p({ startDate: "2026-11-27" }), "2026-11-19")).toBe(false);
  });
  it("forecast share of a bucket", () => {
    expect(forecastShareOf({ sales: 200, split: { sales: { actual: 100, forecast: 50, last_event: 50 }, cost: { actual: 0, forecast: 0, last_event: 0 }, net: { actual: 0, forecast: 0, last_event: 0 } } })).toBe(0.5);
    expect(forecastShareOf({ sales: 0, split: { sales: { actual: 0, forecast: 0, last_event: 0 }, cost: { actual: 0, forecast: 0, last_event: 0 }, net: { actual: 0, forecast: 0, last_event: 0 } } })).toBe(0);
  });
});

describe("Project Overview - which cells are a forecast (owner 2026-11-19)", () => {
  const withSources = (sources: Record<string, "actual" | "forecast" | "last_event">): OvProject => p({
    pnl: {
      fromOrders: true, sales: 100, serviceRevenue: 0, cogs: { mattSofa: 0, bedframe: 0, accessories: 0, other: 0 },
      rental: 0, setup: 0, transportSetup: 0, others: 0, transportFee: 0, commission: 0, merchandise: 0,
      layers: { estimated: true, lastEvent: null, sources, split: { sales: { actual: 100, forecast: 0, last_event: 0 }, cost: { actual: 0, forecast: 0, last_event: 0 }, net: { actual: 100, forecast: 0, last_event: 0 } } },
    },
  });
  it("only Setup borrowed: only the Setup column is shaded", () => {
    expect(estimatedColumnsOf(withSources({ sales: "actual", setup: "last_event", rental: "actual" }))).toEqual(["setup"]);
  });
  it("typed beats the last event in a column; a real column has none", () => {
    const x = withSources({ setup: "last_event", cogs_matt_sofa: "forecast", cogs_bedframe: "last_event", rental: "actual" });
    expect(forecastKindOf(x, "setup")).toBe("last");
    expect(forecastKindOf(x, "cogs")).toBe("typed");
    expect(forecastKindOf(x, "rental")).toBeNull();
  });
  it("COGS and transport lines fold into their column, in table order", () => {
    expect(estimatedColumnsOf(withSources({ transport_fee: "last_event", setup: "forecast", cogs_bedframe: "last_event", transport_setup_dismantle: "last_event" }))).toEqual(["cogs", "setup", "transport"]);
    expect(estimatedColumnsOf(withSources({ sales: "actual" }))).toEqual([]);
  });
});
