import { Hono, type MiddlewareHandler } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetCompanyContextCacheForTest, companyContext, NO_SUCH_COMPANY } from "../middleware/companyContext";
import mcp, { setMcpApp, readAs } from "../routes/mcp";
import type { Env } from "../types";
import { newNumbers, newNumbersText } from "./mcp-outcome";

const pending: { payload: Record<string, unknown>; summary: string }[] = [];
vi.mock("./mcp-store", async (orig) => ({
  ...(await orig<object>()),
  resolveAccessToken: async () => ({ tokenId: "t", clientId: "c", userId: 7 }),
  hasMcpAccess: async () => true,
  logCall: async () => undefined,
  actionSwitches: async () => ({ master: true, meeting: true, email: true, mail_reply: true, note: true }),
  moduleSwitches: async (_db: unknown, mods: readonly string[]) => Object.fromEntries(mods.map((m) => [m, { on: true, high: true }])),
  createPendingAction: async (_db: unknown, row: { payload: Record<string, unknown>; summary: string }) => (pending.push(row), "zz1"),
}));
vi.mock("./auth", async (orig) => ({ ...(await orig<object>()), getUserById: async () => ({ id: 7, status: "active", name: "ZZTEST", email: "zztest@houzs.test", permissions: ["*"], permissions_set: new Set(["*"]), page_access: {} }) }));
vi.mock("./mcp-ratelimit", async (orig) => ({ ...(await orig<object>()), rateLimitRefusal: async () => null, chargeExtraReads: async () => undefined }));

const db = (granted: number[]) => ({
  prepare: (sql: string) => {
    const stmt = {
      bind: () => stmt,
      all: async () => ({ results: /from companies/i.test(sql) ? [{ id: 1, code: "HOUZS", name: "Houzs" }, { id: 2, code: "2990", name: "2990" }] : /from user_companies/i.test(sql) ? granted.map((company_id) => ({ company_id })) : [] }),
      first: async () => null,
      run: async () => ({ success: true }),
    };
    return stmt;
  },
});

const seen: string[] = [];
function erp() {
  const app = new Hono<{ Variables: { user: { id: number } } }>();
  app.use("*", async (c, next) => {
    c.set("user", { id: 7 });
    await next();
  });
  app.use("*", companyContext as unknown as MiddlewareHandler);
  app.get("*", (c) => {
    seen.push(String(c.get("companyCode")));
    return c.json({ rows: [], company: String(c.get("companyCode")) });
  });
  return app;
}

const read = (granted: number[], company: string | null) => readAs({ env: { DB: db(granted) } as unknown as Env, ctx: undefined, origin: "https://erp.test" }, "tok", "/api/scm/mfg-sales-orders", undefined, company);

beforeEach(() => {
  __resetCompanyContextCacheForTest();
  pending.length = 0;
  seen.length = 0;
  setMcpApp(erp() as unknown as Parameters<typeof setMcpApp>[0]);
});

describe("a company the person may not use", () => {
  it("is refused, never answered from their usual company", async () => {
    const r = await read([1], "2990");
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(r.ok ? "" : r.message).toContain(`${NO_SUCH_COMPANY} (2990)`);
    expect(seen).toEqual([]);
  });
  it("one they may use, and no company at all, still work", async () => {
    expect((await read([1, 2], "2990")).ok).toBe(true);
    expect((await read([1], null)).ok).toBe(true);
    expect(seen).toEqual(["2990", "HOUZS"]);
  });
  it("the ERP's own screens keep their behaviour: a stale pick falls back", async () => {
    const res = await erp().request("/api/x", { headers: { "X-Company-Id": "2990" } }, { DB: db([1]) });
    expect(await res.json()).toMatchObject({ company: "HOUZS" });
  });
});

describe("a card names the company even when the person did not", () => {
  const propose = async (granted: number[], args: Record<string, unknown>) => {
    const res = await mcp.request("/", { method: "POST", headers: { authorization: "Bearer tok", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "propose_change", arguments: args } }) }, { DB: db(granted) });
    return ((await res.json()) as { result: { content: { text: string }[] } }).result.content[0].text;
  };
  const vendor = { method: "POST", path: "/api/scm/suppliers", body: { code: "ZZ-1", name: "ZZTEST" } };
  it("prints it and stores it, so the approval cannot run in another one", async () => {
    for (const [granted, code] of [[[1, 2], "HOUZS"], [[2], "2990"]] as const) {
      const out = await propose([...granted], vendor);
      expect(out, out).toContain(`Company: ${code}`);
      expect(pending.at(-1)?.payload.company).toBe(code);
    }
  });
});

describe("the number of what was opened", () => {
  it("is read from the named fields only", () => {
    expect(newNumbers({ id: "u", grnNumber: "ZZ-GRN-2612-0001" }, {})).toEqual(["ZZ-GRN-2612-0001"]);
    expect(newNumbers({ created: [{ grnNumber: "ZZ-GRN-1", poNumber: "ZZ-PO-1" }, { grnNumber: "ZZ-GRN-2", poNumber: "ZZ-PO-1" }] }, {})).toEqual(["ZZ-GRN-1", "ZZ-GRN-2"]);
    expect(newNumbers({ docNo: "call 012-3456789 now", secret: "ZZ-1" }, {})).toEqual([]);
    expect(newNumbers({ docNo: "ZZ-SO-1" }, { fromDocNo: "ZZ-SO-1" })).toEqual([]);
  });
  it("is one short sentence, and nothing when there is none", () => {
    expect(newNumbersText([])).toBe("");
    expect(newNumbersText(["A-1", "A-2", "A-3", "A-4", "A-5", "A-6"])).toBe(" New in the ERP: A-1, A-2, A-3, A-4, A-5 and 1 more.");
  });
});
