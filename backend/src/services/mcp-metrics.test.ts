import { describe, expect, it } from "vitest";
import { booksFreshness, matchMetrics, metricById, METRICS, myIso, NOT_DEFINED, staleChecks, valueAt, withMetric, withMetricsResult } from "./mcp-metrics";

const NOW = Date.parse("2026-12-20T02:00:00Z");

describe("metric paths", () => {
  it("reads nested keys, array items and [key=value] selectors whose value has dots", () => {
    const b = { a: { b: [{ x: 1 }, { x: 2 }] }, metrics: [{ metric: "erp.sales.amount_rm", value: 5 }], sections: [{ title: "Your open service cases", count: 3 }] };
    expect(valueAt(b, "a.b.1.x")).toBe(2);
    expect(valueAt(b, "metrics.[metric=erp.sales.amount_rm].value")).toBe(5);
    expect(valueAt(b, "sections.[title=Your open service cases].count")).toBe(3);
    expect(valueAt(b, "a.missing.x")).toBeUndefined();
  });
});

describe("withMetric and freshness", () => {
  it("a live metric is as of now in Malaysia time and never stale", () => {
    const m = withMetric("erp.sales.amount_rm", 5000, { now: NOW });
    expect(m).toMatchObject({ metric: "erp.sales.amount_rm", value: 5000, as_of: "2026-12-20T10:00:00+08:00", stale: false });
    expect(m.definition).toBe(metricById("erp.sales.amount_rm")?.definition_text);
    expect(myIso(NOW)).toBe("2026-12-20T10:00:00+08:00");
  });

  it("books are stale when a month past its grace has no posted sales, and not before", () => {
    const m = metricById("erp.pnl.sales_rm")!;
    expect(booksFreshness({ months: ["2026-11"], profitAndLoss: { salesRm: 0 } }, m, "2026-12-20")).toMatchObject({ stale: true });
    expect(booksFreshness({ months: ["2026-11"], profitAndLoss: { salesRm: 0 } }, m, "2026-12-10")).toEqual({ stale: false });
    expect(booksFreshness({ months: ["2026-11"], profitAndLoss: { salesRm: 12 } }, m, "2026-12-20")).toEqual({ stale: false });
    expect(booksFreshness({ months: ["2026-12"], profitAndLoss: null }, m, "2026-12-20")).toEqual({ stale: false });
  });

  it("an unknown metric id is a programming error", () => {
    expect(() => withMetric("erp.no.such", 1, { now: NOW })).toThrow(/not in backend\/mcp\/metrics.json/);
  });
});

describe("withMetricsResult", () => {
  const ok = (body: unknown) => ({ result: { content: [{ type: "text" as const, text: JSON.stringify(body) }] }, status: 200 });
  it("adds as_of and metrics to a number tool's answer", () => {
    const o = withMetricsResult("so_overdue", ok({ overdue: 2, valueRm: 50 }), NOW);
    const b = JSON.parse(o.result.content[0].text);
    expect(b.as_of).toBe("2026-12-20T10:00:00+08:00");
    expect(b.metrics.map((m: { metric: string }) => m.metric)).toEqual(["erp.sales.so_overdue", "erp.sales.so_overdue_rm"]);
    expect(o.status).toBe(200);
  });
  it("leaves errors, other tools and non-JSON text alone", () => {
    const err = { result: { content: [{ type: "text" as const, text: "You don't have access" }], isError: true } };
    expect(withMetricsResult("so_overdue", err, NOW)).toBe(err);
    const other = ok({ a: 1 });
    expect(withMetricsResult("search", other, NOW)).toBe(other);
    const cut = { result: { content: [{ type: "text" as const, text: "{\"a\":1 [cut" }] } };
    expect(withMetricsResult("hr_leave", cut, NOW)).toBe(cut);
  });
  it("a passthrough tool gets as_of but no metrics", () => {
    const b = JSON.parse(withMetricsResult("hr_leave", ok({ leave: [] }), NOW).result.content[0].text);
    expect(b.as_of).toBeDefined();
    expect(b.metrics).toBeUndefined();
  });
});

describe("matchMetrics", () => {
  it("finds the metric a question names, rarer words first", () => {
    expect(matchMetrics("What is our gross margin?")?.[0]?.id).toBe("erp.pnl.gross_margin_pct");
    expect(matchMetrics("How much do we owe suppliers?")?.[0]?.id).toBe("erp.ap.total_rm");
    expect(matchMetrics("How many service cases are past deadline?")?.[0]?.id).toBe("erp.service.past_deadline");
  });
  it("no registered metric = empty, no meaningful words = null", () => {
    expect(matchMetrics("What is our customer lifetime value?")).toEqual([]);
    expect(matchMetrics("how many?")).toBeNull();
    expect(NOT_DEFINED).toBe("not defined in Houzs ERP");
  });
  it("every metric is found by its own label", () => {
    for (const m of METRICS) expect(matchMetrics(m.label)?.map((x) => x.id), m.id).toContain(m.id);
  });
});

describe("staleChecks", () => {
  it("last month posted, not posted, and unreadable", () => {
    const posted = { periods: [{ key: "2026-11", actual: { salesSen: 100 } }] };
    expect(staleChecks({ value: posted }, "2026-12-20")[0]).toMatchObject({ check: "books_posted", month: "2026-11", posted: true, stale: false });
    expect(staleChecks({ value: { periods: [] } }, "2026-12-20")[0]).toMatchObject({ posted: false, stale: true });
    expect(staleChecks({ value: { periods: [] } }, "2026-12-05")[0]).toMatchObject({ posted: false, stale: false });
    expect(staleChecks({ unavailable: "You don't have access to the finance dashboard." }, "2026-12-20")[0]).toMatchObject({ stale: null });
  });
});
