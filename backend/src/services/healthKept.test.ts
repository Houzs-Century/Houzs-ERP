import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import type { MemorySample } from "./databaseMemory";
import { resetDemoCompanyCache } from "./demoCompany";

const reconcile = vi.fn();
const asked: string[] = [];
const db = {
  execute: async (query: unknown) => {
    asked.push(JSON.stringify(query));
    if (JSON.stringify(query).includes("client_errors")) return [{ hash: "h1", message: "boom for a@b.example", route: "/orders/SO-1", n: 3, people: 1, last_at: AT, crash: false, build: null, total: 1 }];
    return JSON.stringify(query).includes("audit_events") ? [{ audit_24h: 4, audit_7d: 30, sensitive_24h: 1 }] : [{ x: 1 }];
  },
  transaction: async (work: (tx: unknown) => unknown) => work(db),
};
vi.mock("../db/client", () => ({ getDb: () => db }));
vi.mock("../db/supabase", () => ({ getSupabaseService: () => ({}), isSupabaseConfigured: () => true }));
vi.mock("../scm/lib/reconcile-ledger", () => ({ reconcileLedger: () => reconcile() }));

const { callsSection, countsOf, foldMemoryHour, memorySection, readHealthKept, refreshHealthKept, stockCard, stockCheckDue, stockRows } = await import("./healthKept");

const DAY = Date.parse("2026-11-08T10:05:00Z");
const NIGHT = Date.parse("2026-11-08T18:05:00Z");
const AT = new Date(DAY).toISOString();
const SET = { AE_QUERY_TOKEN: "test-token", CF_ACCOUNT_ID: "acc" };
const issue = (n: number, companyId = 1) => ({ docType: "GRN", id: String(n), docNo: `GRN-TEST-${n}`, status: "POSTED", companyId });

const withKv = (over: Partial<Env> = {}) => {
  const store = new Map<string, string>();
  const SESSION_CACHE = {
    get: async (key: string) => JSON.parse(store.get(key) ?? "null"),
    put: async (key: string, value: string) => void store.set(key, value),
  };
  return { env: { SESSION_CACHE, ...over } as unknown as Env, store };
};

beforeEach(() => {
  asked.length = 0;
  reconcile.mockReset().mockResolvedValue({ asOf: AT, issueCount: 60, issues: Array.from({ length: 60 }, (_, i) => issue(i)) });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the stock check", () => {
  beforeEach(resetDemoCompanyCache);

  it("runs at night only, once after a good run and about once an hour after a bad one", () => {
    expect(stockCheckDue(null, NIGHT)).toBe(true);
    expect(stockCheckDue(null, DAY)).toBe(false);
    const tried = { tried_at: "2026-11-08T18:00:00Z", read_at: null, count: 0, issues: [] };
    expect(stockCheckDue(tried, NIGHT)).toBe(false);
    expect(stockCheckDue(tried, NIGHT + 3_600_000)).toBe(true);
    expect(stockCheckDue({ ...tried, read_at: tried.tried_at }, NIGHT + 3_600_000)).toBe(false);
  });

  it("keeps the true count and a short list", async () => {
    const { env } = withKv();
    await refreshHealthKept(env, NIGHT);
    const { stock } = await readHealthKept(env);
    expect(stock?.count).toBe(60);
    expect(stock?.issues).toHaveLength(50);
    expect(stockCard(stock, NIGHT)).toMatchObject({ value: "60", status: "warning" });
    expect(stockRows(stock, NIGHT)).toHaveLength(51);
  });

  it("the app-store demo company's documents are not counted", async () => {
    const DB = { prepare: () => ({ bind: () => ({ first: async () => ({ id: 5 }) }) }) } as unknown as D1Database;
    const { env } = withKv({ STORE_REVIEW_COMPANY_CODE: "DEMO", DB });
    reconcile.mockResolvedValue({ asOf: AT, issueCount: 2, issues: [issue(1), issue(2, 5)] });
    await refreshHealthKept(env, NIGHT);
    expect((await readHealthKept(env)).stock).toMatchObject({ count: 1, issues: [{ name: "GRN GRN-TEST-1" }] });
  });

  it("nothing is kept when the demo company cannot be looked up", async () => {
    const { env } = withKv({ STORE_REVIEW_COMPANY_CODE: "DEMO" });
    await refreshHealthKept(env, NIGHT);
    expect((await readHealthKept(env)).stock).toMatchObject({ read_at: null, count: 0 });
  });

  it("a run that fails keeps the last good figures and waits before the next try", async () => {
    const { env, store } = withKv();
    store.set("health:stock-check", JSON.stringify({ tried_at: "2026-11-07T18:00:00Z", read_at: "2026-11-07T18:00:00Z", count: 2, issues: [] }));
    reconcile.mockRejectedValue(new Error("slow"));
    await refreshHealthKept(env, NIGHT);
    expect((await readHealthKept(env)).stock).toMatchObject({ count: 2, tried_at: new Date(NIGHT).toISOString() });
    await refreshHealthKept(env, NIGHT + 300_000);
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it("a list that was cut short is not counted", async () => {
    const { env } = withKv();
    reconcile.mockResolvedValue({ asOf: AT, issueCount: 0, issues: [], truncated: true });
    await refreshHealthKept(env, NIGHT);
    expect(stockCard((await readHealthKept(env)).stock, NIGHT)).toMatchObject({ value: "Not measured", status: "warning" });
  });

  it("is never green when it was not read or is old", () => {
    expect(stockCard(null, DAY)).toMatchObject({ value: "Not measured", status: "off" });
    const old = { tried_at: "2026-11-01T18:00:00Z", read_at: "2026-11-01T18:00:00Z", count: 0, issues: [] };
    expect(stockCard(old, DAY)).toMatchObject({ value: "Not measured", status: "warning" });
    expect(stockRows(old, DAY)).toMatchObject([{ status: "not_measured" }]);
    expect(stockCard({ ...old, read_at: AT }, DAY)).toMatchObject({ value: "0", status: "ok" });
  });
});

describe("server calls", () => {
  const route = { method: "GET", route: "/api/x", n: "100", p50: 100, p95: 4000, p99: 5000, max_ms: 6000, over_slow: "10", total_ms: 10_000, db_pts: "0", db_ms_sum: 0, db_n_sum: 0 };
  const answer = (sql: string) =>
    sql.includes("index1 = 'egress'") ? [{ host: "api.test", n: "4", failures: "1", total_ms: 2000, max_ms: 900 }]
      : sql.includes("count() AS points") ? [{ n: "100", points: "9", first_at: "a", last_at: "b" }]
      : sql.includes("blob6 AS company") ? [{ ...route, method: "POST", company: "2" }] : [route];

  it("are read once an hour and name the list, the period and the company", async () => {
    const ask = vi.fn(async (_url: string, init: RequestInit) => Response.json({ data: answer(String(init.body)) }));
    vi.stubGlobal("fetch", ask);
    const { env } = withKv(SET);
    await refreshHealthKept(env, DAY);
    await refreshHealthKept(env, DAY + 300_000);
    expect(ask).toHaveBeenCalledTimes(7);
    const section = callsSection(env, (await readHealthKept(env)).calls, DAY);
    expect(section).toMatchObject({ status: "ok", total: 7 });
    expect(section.summary).toContain("10% of 100 calls in 24 hours");
    expect(section.rows.find((r) => r.view === "Saving, by company")).toMatchObject({ name: "POST /api/x", company: "Company no. 2", slow_ms: 4000, slow_share: "10.0%" });
    expect(section.rows.at(-1)).toMatchObject({ view: "Calls to other services", name: "api.test", count: 4, failed: 1 });
  });

  it("say when they are not set up, refused or old", async () => {
    expect(callsSection({} as Env, null, DAY).status).toBe("off");
    vi.stubGlobal("fetch", async () => new Response("no", { status: 403 }));
    const { env } = withKv(SET);
    await refreshHealthKept(env, DAY);
    expect(callsSection(env, (await readHealthKept(env)).calls, DAY)).toMatchObject({ status: "not_measured", summary: "Cloudflare did not give the figures" });
    const old = { tried_at: AT, section: { status: "ok" as const, summary: "", read_at: "2026-11-08T01:00:00Z", total: 0, rows: [] } };
    expect(callsSection(env, old, DAY).status).toBe("not_measured");
  });
});

describe("memory by hour", () => {
  const sample = (left: number): MemorySample => ({
    at: AT, tight: false, memory: { ok: true, totalBytes: 100, availableBytes: left, swapTotalBytes: 100, swapUsedBytes: 20, load1: 1.5, connections: 9 },
    sessions: { groups: [{ account: "app", app: "pool", state: "idle", count: 7 }], longest: null },
  });

  it("keeps the worst figure of the hour", () => {
    expect(foldMemoryHour(AT, [sample(40), sample(5)])).toMatchObject({ free: 5, swap: 20, tight: true, connections: 9 });
  });

  it("an hour with no record is not measured", () => {
    const empty = foldMemoryHour("2026-11-08T09:00:00.000Z", []);
    expect(memorySection([foldMemoryHour(AT, [sample(40)]), empty], AT)).toMatchObject({ status: "ok", rows: [{ status: "ok" }, { status: "not_measured", note: "Nothing was recorded in this hour" }] });
    expect(memorySection([], AT).status).toBe("not_measured");
  });
});

describe("change counts", () => {
  it("are kept for the next report and left out when old", async () => {
    const { env } = withKv();
    await refreshHealthKept(env, DAY);
    const { counts } = await readHealthKept(env);
    expect(countsOf(counts, DAY)).toEqual({ audit_24h: 4, audit_7d: 30, sensitive_24h: 1 });
    expect(countsOf(counts, DAY + 4 * 3_600_000)).toEqual({});
    expect(asked.filter((text) => text.includes("audit_events"))).toHaveLength(1);
  });
});

describe("errors of 7 days", () => {
  it("are read once an hour and kept without personal data", async () => {
    const { env, store } = withKv();
    await refreshHealthKept(env, DAY);
    await refreshHealthKept(env, DAY + 300_000);
    expect(asked.filter((text) => text.includes("client_errors"))).toHaveLength(1);
    expect((await readHealthKept(env)).errors).toMatchObject({ at: AT, total: 1, rows: [{ place: "/orders/:id", message: "boom for [email address]" }] });
    expect(store.get("health:week-errors")).not.toContain("b.example");
  });
});

describe("a key store that does not answer", () => {
  it("does not hold up the report", async () => {
    const limit = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    const env = { SESSION_CACHE: { get: () => new Promise(() => {}) } } as unknown as Env;
    const reading = readHealthKept(env);
    limit.abort();
    expect(await reading).toEqual({ calls: null, stock: null, memory: [], counts: null, errors: null });
  });
});
