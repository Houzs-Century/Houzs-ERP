import { Hono, type MiddlewareHandler } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { __resetCompanyContextCacheForTest, companyContext, NO_SUCH_COMPANY } from "../middleware/companyContext";
import mcp, { setMcpApp, readAs } from "../routes/mcp";
import type { Env } from "../types";
import { cutKeepingNumbers, newNumbers, newNumbersText } from "./mcp-outcome";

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

describe("the refusal says so, whatever the tool", () => {
  const call = async (env: unknown, name: string, args: Record<string, unknown>) => {
    const res = await mcp.request("/", { method: "POST", headers: { authorization: "Bearer tok", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) }, env as Env);
    return ((await res.json()) as { result: { isError?: boolean; content: { text: string }[] } }).result;
  };
  const NEW = { method: "POST", path: "/api/scm/suppliers", body: { code: "ZZ-1", name: "ZZTEST" } };
  it("no tool answers 'all clear', and no card is made", async () => {
    const env = { DB: db([1]) };
    for (const [name, args] of [["daily_brief", { company: "2990" }], ["po_overdue", { company: "2990" }], ["pending_approvals", { company: "2990" }], ["propose_change", { ...NEW, company: "2990" }], ["propose_job", { title: "zz", steps: [{ ...NEW, company: 2990 }, NEW] }]] as const) {
      const out = await call(env, name, args);
      expect(out.isError, name).toBe(true);
      expect(out.content[0].text, name).toContain(`${NO_SUCH_COMPANY} (2990)`);
    }
    expect(seen).toEqual([]);
    expect(pending).toEqual([]);
  });
  it("a call that names no company still works", async () => {
    expect((await call({ DB: db([1]) }, "propose_change", NEW)).isError).toBeFalsy();
  });
});

describe("when the ERP cannot read which companies the person has", () => {
  const broken = (what: RegExp) => ({ prepare: (sql: string) => { const st = { bind: () => st, all: async () => { if (what.test(sql)) throw new Error("zz"); return { results: /from companies/i.test(sql) ? [{ id: 1, code: "HOUZS", name: "H" }, { id: 2, code: "2990", name: "2" }] : [{ company_id: 1 }] }; }, first: async () => null, run: async () => ({ success: true }) }; return st; } });
  it("a named company is not answered from another one", async () => {
    for (const what of [/from companies/i, /from user_companies/i]) {
      __resetCompanyContextCacheForTest();
      const r = await readAs({ env: { DB: broken(what) } as unknown as Env, ctx: undefined, origin: "https://erp.test" }, "tok", "/api/scm/mfg-sales-orders", undefined, "2990");
      expect(r).toMatchObject({ ok: false, status: 409 });
    }
    expect(seen).toEqual([]);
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
  it("adding to a purchase order that exists is not called new, and a phone is never a number", () => {
    expect(newNumbers({ poNumber: "ZZ-PO-1" }, { targetPoId: "u" })).toEqual([]);
    expect(newNumbers({ phone: "012-3456789" }, {})).toEqual([]);
    expect(newNumbers({ receipt: { receiptNumber: "ZZ-OR-1" } }, {})).toEqual(["ZZ-OR-1"]);
  });
  it("is never cut short by a long warning", () => {
    const out = cutKeepingNumbers(`Partly done. ${"w".repeat(280)}. New in the ERP: ZZ-GRN-2612-0001.`, 300);
    expect(out).toHaveLength(300);
    expect(out).toMatch(/^Partly done\. .* New in the ERP: ZZ-GRN-2612-0001\.$/);
  });
  it("is one short sentence, and nothing when there is none", () => {
    expect(newNumbersText([])).toBe("");
    expect(newNumbersText(["A-1", "A-2", "A-3", "A-4", "A-5", "A-6"])).toBe(" New in the ERP: A-1, A-2, A-3, A-4, A-5 and 1 more.");
  });
});
