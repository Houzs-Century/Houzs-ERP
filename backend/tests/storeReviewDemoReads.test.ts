import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/types";
import { fakeSb } from "../src/scm/lib/fake-postgrest";

/* Every record the app-store review account can read, asked for through the
   whole app with another company's records lying beside the demo ones. */

const REVIEWER = "reviewer@example.com";
const HOUZS = 1;
const DEMO = 9;
let granted = [DEMO];

vi.mock("../src/services/auth", async (original) => ({
  ...(await original<typeof import("../src/services/auth")>()),
  getUserBySession: async () => {
    const { addStoreReviewReads } = await import("../src/services/storeReviewRole");
    const permissions: string[] = [];
    const permissions_set = new Set<string>();
    const page_access: Record<string, "view"> = { projects: "view", "projects.calendar": "view", "scm.transportation": "view" };
    addStoreReviewReads("Store Review", permissions, permissions_set, page_access);
    return {
      id: 2, email: REVIEWER, role_name: "Store Review", name: "Store Reviewer", status: "active",
      position_name: "Outsource Transporter", permissions, permissions_set, page_access,
    };
  },
}));

const order = (company_id: number, doc_no: string) => ({
  company_id, doc_no, status: "CONFIRMED", debtor_name: `ZZTEST ${company_id}`, open_to_all: true,
  access_staff_ids: [], so_date: "2026-12-01", created_at: "2026-12-01T00:00:00Z", local_total_sen: 100,
});
const orders = [order(HOUZS, "ZZ-SO-HOUZS"), order(DEMO, "DEMO-SO-1")];
const payment = (company_id: number, id: string) => ({ company_id, id, so_doc_no: "DEMO-SO-1", amount_sen: 1 });

vi.mock("../src/db/supabase", async (original) => ({
  ...(await original<typeof import("../src/db/supabase")>()),
  getSupabaseService: () =>
    fakeSb({
      staff: [{ id: "s-review", user_id: 2 }],
      mfg_sales_orders: orders,
      mfg_sales_orders_with_payment_totals: orders,
      mfg_sales_order_items: [],
      mfg_sales_order_payments: [payment(HOUZS, "p-houzs"), payment(DEMO, "p-demo")],
    }),
}));

const { app } = await import("../src/index");
const { __resetCompanyContextCacheForTest } = await import("../src/middleware/companyContext");

const statements: { sql: string; args: unknown[] }[] = [];
let caseCompany = DEMO;

function db() {
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const answer = () => {
        statements.push({ sql, args });
        if (/FROM companies WHERE is_active/.test(sql)) return [{ id: HOUZS, code: "HOUZS" }, { id: DEMO, code: "DEMO" }];
        if (/FROM user_companies/.test(sql)) return granted.map((company_id) => ({ company_id }));
        if (/FROM assr_cases c[\s\S]*WHERE c\.id = \?/.test(sql)) return [{ id: 5, company_id: caseCompany, created_by: 2 }];
        return [];
      };
      const stmt = {
        bind: (...a: unknown[]) => ((args = a), stmt),
        first: async () => answer()[0] ?? null,
        all: async () => ({ results: answer() }),
        run: async () => (answer(), { success: true, meta: {} }),
      };
      return stmt;
    },
    batch: async (list: { all: () => unknown }[]) => Promise.all(list.map((s) => s.all())),
  } as unknown as D1Database;
}

const env = () =>
  ({ DB: db(), STORE_REVIEW_EMAIL: REVIEWER, STORE_REVIEW_COMPANY_CODE: "DEMO" }) as unknown as Env;
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

const get = async (path: string, headers: Record<string, string> = {}, e: Env = env()) => {
  const res = await app.fetch(
    new Request(`https://erp.test${path}`, { headers: { authorization: "Bearer review-token", ...headers } }),
    e,
    ctx,
  );
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

/* The header a reviewer could forge to ask for the real company. */
const ASK_HOUZS = { "x-company-id": String(HOUZS) };
const READS = [
  "/api/scm/mfg-sales-orders",
  "/api/scm/mfg-sales-orders/DEMO-SO-1",
  "/api/scm/mfg-sales-orders/DEMO-SO-1/payments",
  "/api/assr",
  "/api/assr/5",
  "/api/projects/calendar/events?from=2026-12-01&to=2026-12-31",
];

beforeEach(() => {
  __resetCompanyContextCacheForTest();
  statements.length = 0;
  granted = [DEMO];
  caseCompany = DEMO;
});

describe("the review account's demo reads", () => {
  it("lists only the demo company's Sales Orders, whatever company is asked for", async () => {
    for (const query of ["", "?summary=1", "?page=0"]) {
      const res = await get(`/api/scm/mfg-sales-orders${query}`, ASK_HOUZS);
      expect(res.status, `${query} ${JSON.stringify(res.body)}`).toBe(200);
      expect(res.body.salesOrders.map((o: { doc_no: string }) => o.doc_no)).toEqual(["DEMO-SO-1"]);
    }
  });

  it("opens the demo order with the demo company's payments only", async () => {
    expect((await get("/api/scm/mfg-sales-orders/DEMO-SO-1", ASK_HOUZS)).status).toBe(200);
    const pays = await get("/api/scm/mfg-sales-orders/DEMO-SO-1/payments", ASK_HOUZS);
    expect(pays.body.payments.map((p: { id: string }) => p.id)).toEqual(["p-demo"]);
  });

  it("opens no other order and no other read beside it", async () => {
    for (const path of ["ZZ-SO-HOUZS", "mine", "customer-search", "DEMO-SO-1/audit-log"]) {
      const res = await get(`/api/scm/mfg-sales-orders/${path}`);
      expect(res.status, path).toBe(403);
      expect(res.body.code).toBe("store_review_scope");
    }
    for (const path of ["/api/assr/people", "/api/assr/summary", "/api/projects/5", "/api/projects"]) {
      expect((await get(path)).status, path).toBe(403);
    }
  });

  it("reads Service Cases and calendar events of the demo company only", async () => {
    expect((await get("/api/assr", ASK_HOUZS)).status).toBe(200);
    const cases = statements.filter((s) => /FROM assr_cases c/.test(s.sql));
    expect(cases.length).toBeGreaterThan(0);
    for (const s of cases) expect(s.sql).toMatch(/company_id IN \(9\)/);

    statements.length = 0;
    expect((await get(READS[5]!, ASK_HOUZS)).status).toBe(200);
    const events = statements.filter((s) => /FROM project(s|_checklist c)\b/.test(s.sql) && /archived_at IS NULL/.test(s.sql));
    expect(events).toHaveLength(2);
    for (const s of events) expect(s.sql).toMatch(/p\.company_id = 9\b/);
  });

  it("answers another company's service case as not found", async () => {
    caseCompany = HOUZS;
    expect((await get("/api/assr/5")).status).toBe(404);
  });

  it("refuses all of them unless the account's company is the demo company and no other", async () => {
    for (const grants of [[HOUZS], [HOUZS, DEMO], []]) {
      granted = grants;
      for (const path of READS) {
        const res = await get(path);
        expect(res.status, `${grants} ${path}`).toBe(403);
      }
    }
  });

  it("refuses all of them while the demo company is not named", async () => {
    for (const path of READS) {
      const res = await get(path, {}, { DB: db(), STORE_REVIEW_EMAIL: REVIEWER } as unknown as Env);
      expect(res.status, path).toBe(403);
    }
  });
});
