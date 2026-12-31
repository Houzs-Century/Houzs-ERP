import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import assrApp from "./assr";

const ORDER = { DocNo: "SO-003743", DebtorName: "Acme Sdn Bhd", SalesLocation: "KL", InvAddr3: "SELANGOR", LastModified: "2025-01-23T11:42:15" };
const MIRRORED = { doc_no: "SO-003743", ref: null, debtor_name: "Acme Sdn Bhd", phone: null, doc_date: "2024-11-26", sales_agent: null, region: "WEST" };
const fetchMock = vi.fn();
let writes: string[];

beforeEach(() => {
  writes = [];
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); });

function pull(syncDisabled: string, perms = ["*"]) {
  const app = new Hono<{ Variables: Record<string, unknown> }>();
  app.use("*", async (c, next) => {
    c.set("user", { id: 7, permissions: perms, permissions_set: new Set(perms) });
    c.set("userId", 7);
    c.set("allowedCompanyIds", [1]);
    c.set("companyId", 1);
    await next();
  });
  app.route("/", assrApp);
  const statement = (sql: string) => ({
    bind: () => statement(sql),
    run: async () => { writes.push(sql); return { success: true, meta: {} }; },
    all: async () => ({ results: [] }),
    first: async () => (/FROM sales_orders\s+WHERE LOWER\(doc_no\)/.test(sql) ? MIRRORED : null),
  });
  const env = {
    DB: { prepare: statement },
    AUTOCOUNT_API_URL: "https://autocount.test",
    AUTOCOUNT_API_KEY: "k",
    AUTOCOUNT_SYNC_DISABLED: syncDisabled,
  };
  return app.request("/resync-so/SO-003743", { method: "POST" }, env);
}

describe("POST /resync-so/:docNo", () => {
  test.each(["true", "false"])("reads the one order into the list with AUTOCOUNT_SYNC_DISABLED=%s", async (flag) => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify([ORDER]), { status: 200 }));
    const res = await pull(flag);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, region: "WEST", mirrored: { doc_no: "SO-003743" } });
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(["https://autocount.test/SalesOrder/getSingle/SO-003743"]);
    expect(writes.some((sql) => /INSERT INTO sales_orders/.test(sql))).toBe(true);
  });

  test("a host that does not answer is reported as that, and nothing is written", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 530 }));
    const res = await pull("true");
    expect(res.status).toBe(502);
    expect(writes).toEqual([]);
  });

  test("a caller without service_cases.write reads nothing from AutoCount", async () => {
    const res = await pull("true", ["service_cases.read"]);
    expect(res.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
