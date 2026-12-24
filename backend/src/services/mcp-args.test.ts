import { beforeEach, describe, expect, it, vi } from "vitest";
import app, { MCP_TOOLS, setMcpApp } from "../routes/mcp";
import { readToolArgs } from "./mcp-args";
import { resolvePeriod, resolveSummaryWindow } from "./mcp-period";
import { summariseSupplierLateness } from "./mcp-faq";

vi.mock("./mcp-store", async (orig) => ({ ...(await orig<object>()), resolveAccessToken: async () => ({ tokenId: "t", clientId: "c", userId: 7 }), hasMcpAccess: async () => true, logCall: async () => undefined }));
vi.mock("./auth", async (orig) => ({ ...(await orig<object>()), getUserById: async () => ({ ...who, id: 7, status: "active", name: "Test", email: "t@example.com", page_access: {} }) }));
vi.mock("./mcp-ratelimit", async (orig) => ({ ...(await orig<object>()), rateLimitRefusal: async () => null, chargeExtraReads: async () => undefined }));

const who = vi.hoisted(() => ({ permissions_set: new Set(["*"]) }));

const tool = (name: string) => MCP_TOOLS.find((t) => t.name === name)!;
const read = (name: string, args: unknown) => readToolArgs(tool(name), args);
const why = (name: string, args: unknown) => {
  const r = read(name, args);
  return r.ok ? "" : r.message;
};

describe("an argument the tool does not know is refused, never ignored", () => {
  it("names the wrong argument and the right ones, not the value", () => {
    const m = why("sales_summary", { month: "2026-11-SECRET" });
    expect(m).toContain('sales_summary has no "month". It takes: period, from, to, company.');
    expect(m).toContain("Nothing was looked up or changed");
    expect(m).not.toContain("SECRET");
  });
  it("every tool refuses an unknown name and still takes each of its own", () => {
    for (const t of MCP_TOOLS) {
      expect(why(t.name, { zz_unknown: 1 }), t.name).toContain('"zz_unknown"');
      const props = (t.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
      expect(read(t.name, Object.fromEntries(Object.keys(props).map((k) => [k, null]))).ok, t.name).toBe(true);
    }
  });
  it("keeps the older q for search, and company on every tool", () => {
    expect(read("search", { q: "sofa" })).toEqual({ ok: true, args: { query: "sofa" } });
    expect(read("confirm_action", { confirmationId: "x", company: "houzs" })).toEqual({ ok: true, args: { confirmationId: "x", company: "HOUZS" } });
  });
  it("a company it cannot read is refused, not answered for Houzs", () => {
    for (const v of ["2990's", "Houzs Century", "3", ["2990"]]) expect(why("so_overdue", { company: v }), String(v)).toContain('"company" takes one of: HOUZS, 2990');
    expect(read("so_overdue", { company: 2990 })).toEqual({ ok: true, args: { company: "2990" } });
  });
  it("a value of the wrong kind is read when it is plain, else refused", () => {
    expect(read("sales_summary", { period: 2026 })).toEqual({ ok: true, args: { period: "2026" } });
    expect(why("sales_summary", { period: ["2026-11"] })).toContain('"period" must be text');
    expect(read("uninvoiced_deliveries", { min_age_days: "31" })).toEqual({ ok: true, args: { min_age_days: 31 } });
    expect(why("uninvoiced_deliveries", { min_age_days: "a month" })).toContain('"min_age_days" must be a number');
    expect(read("erp_get", { path: "/api/x", all_pages: "true" })).toEqual({ ok: true, args: { path: "/api/x", all_pages: true } });
    expect(why("data_gaps", { since: "1/11/2026" })).toContain("real date");
    expect(why("data_gaps", { since: "2026-02-30" })).toContain("real date");
    expect(why("supplier_lateness", { period: "week" })).toContain("takes one of: 90d, month, this_month, last_month");
    expect(why("sales_summary", "2026-11")).toContain("object of named values");
  });
});

describe("the connector itself", () => {
  const call = async (name: string, args: unknown) => {
    const res = await app.request("/", { method: "POST", headers: { authorization: "Bearer test", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }, { DB: {} });
    return ((await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
  };
  beforeEach(() => vi.clearAllMocks());
  it("refuses a misspelled argument before the tool runs, and runs a correct one", async () => {
    const bad = await call("how_to", { ask: "create a DO" });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toContain('how_to has no "ask"');
    const good = await call("how_to", { question: "create a DO" });
    expect(good.isError).toBeFalsy();
    expect(good.content[0].text).toContain("do-create");
  });
});

describe("one set of period words", () => {
  const today = "2026-12-25";
  it("sales_summary and delivery_summary take the words the other tools take", () => {
    expect(resolveSummaryWindow({ period: "last_month" }, today)).toMatchObject({ from: "2026-11-01", to: "2026-11-30", prev: { from: "2026-10-01", to: "2026-10-31" } });
    expect(resolveSummaryWindow({ period: "Month" }, today)).toMatchObject({ from: "2026-12-01", to: today, prev: { from: "2026-11-01", to: "2026-11-25" } });
    expect(resolveSummaryWindow({ period: "week" }, today)).toMatchObject({ from: "2026-12-21", to: today, prev: { from: "2026-12-14", to: "2026-12-18" } });
    expect(resolveSummaryWindow({ period: "next month" }, today)).toBeNull();
    expect(resolveSummaryWindow({ period: "last_month", from: "2026-12-01", to: "2026-12-10" }, today)).toBeNull();
  });
  it("a date range still compares with the same dates one month earlier", () => {
    expect(resolveSummaryWindow({ from: "2026-12-01", to: "2026-12-10" }, today)?.prev).toEqual({ from: "2026-11-01", to: "2026-11-10" });
  });
  it("a period word together with a date range is refused, not half read", () => {
    expect(resolvePeriod({ period: "month", from: "2026-11-01", to: "2026-11-30" }, today)).toBeNull();
    expect(resolvePeriod({ period: "custom", from: "2026-11-01", to: "2026-11-30" }, today)?.from).toBe("2026-11-01");
  });
  it("supplier lateness for last month stops at the month's last day", () => {
    const po = (day: string) => ({ received_at: `${day}T03:00:00Z`, expected_at: "2026-11-01", supplier: { name: "S" } });
    const s = summariseSupplierLateness([po("2026-11-30"), po("2026-12-02")], [], "2026-11-01", "2026-11-30", today);
    expect(s).toMatchObject({ from: "2026-11-01", to: "2026-11-30", receivedPosInWindow: 1 });
  });
});

describe("lists, objects and the older name for a search", () => {
  const tool = { name: "zz", inputSchema: { type: "object", properties: { query: { type: "object" }, fields: { type: "array" }, date: { type: "string", description: "YYYY-MM-DD (default today)" } }, additionalProperties: false } };
  it("a filter sent as text is read as the filter, or refused; never dropped", () => {
    expect(readToolArgs(tool, { query: '{"status":"open"}', fields: '["a"]' })).toEqual({ ok: true, args: { query: { status: "open" }, fields: ["a"] } });
    for (const bad of [{ query: "status=open" }, { query: ["open"] }, { fields: "doc_no,total" }, { fields: { a: 1 } }]) expect(readToolArgs(tool, bad).ok, JSON.stringify(bad)).toBe(false);
  });
  it("a date it cannot read is refused", () => {
    for (const date of ["25/12/2026", "tomorrow", "2026-02-30"]) expect(readToolArgs(tool, { date }).ok, date).toBe(false);
    expect(readToolArgs(tool, { date: "2026-12-25" }).ok).toBe(true);
  });
  it("an empty query does not hide q, in either order", () => {
    const search = { name: "search", inputSchema: { type: "object", properties: { query: { type: "string" } }, additionalProperties: false } };
    for (const args of [{ query: null, q: "b" }, { q: "b", query: null }]) expect(readToolArgs(search, args)).toEqual({ ok: true, args: { query: "b" } });
  });
});

describe("what the connector hands to the answer", () => {
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await app.request("/", { method: "POST", headers: { authorization: "Bearer zz", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }, { DB: {} });
    return ((await res.json()) as { result: { content: { text: string }[] } }).result.content[0].text;
  };
  it("the booked revenue figure only for someone with finance access", async () => {
    expect(await call("metric_definition", { question: "revenue this month" })).toContain("erp.pnl.sales_rm");
    who.permissions_set = new Set();
    const out = await call("metric_definition", { question: "revenue this month" });
    who.permissions_set = new Set(["*"]);
    expect(out).not.toContain("erp.pnl.sales_rm");
    expect(out).toContain("needs finance access");
  });
  it("the period the person asked for", async () => {
    const asked: string[] = [];
    setMcpApp({ routes: [], fetch: (r) => (asked.push(r.url), Response.json({})) });
    await call("sales_summary", { period: "2026-10" });
    await call("delivery_summary", { period: "2026-09" });
    expect(asked.some((u) => u.includes("2026-10-01") || u.includes("2026-10"))).toBe(true);
    expect(asked.some((u) => u.includes("2026-09"))).toBe(true);
  });
});
