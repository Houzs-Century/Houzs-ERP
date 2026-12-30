import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import assrApp from "../src/routes/assr";

const COMPANIES = [{ id: 1, code: "HOUZS" }, { id: 2, code: "2990" }];
const MIRROR_ROW = { doc_no: "SO-000123", ref: "ZNT6732", debtor_name: "Customer", doc_date: "2026-01-01", company_code: "HOUZS" };

function fakeDb(orderCompany) {
  const statements = [];
  const DB = {
    prepare(sql) {
      const statement = { sql, binds: [] };
      statements.push(statement);
      const self = {
        bind(...binds) { statement.binds = binds; return self; },
        async all() {
          if (/SELECT name FROM users/.test(sql)) return { results: [{ name: "Own Name" }] };
          if (/FROM sales_orders/.test(sql)) return { results: [MIRROR_ROW] };
          return { results: [] };
        },
        async first() {
          if (/FROM scm\."mfg_sales_orders" o/.test(sql)) return orderCompany ? { company_id: orderCompany } : null;
          return null;
        },
      };
      return self;
    },
  };
  return { DB, statements };
}

function call(path, user, orderCompany, allowed = [1]) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", { id: 7101, permissions: [], permissions_set: new Set(), ...user });
    c.set("companies", COMPANIES);
    c.set("companyId", allowed[0]);
    c.set("allowedCompanyIds", allowed);
    await next();
  });
  app.route("/", assrApp);
  const db = fakeDb(orderCompany);
  return app.request(path, {}, { DB: db.DB }).then(async (res) => ({ status: res.status, body: await res.json(), statements: db.statements }));
}

const REP = { position_name: "Sales Executive" };
const SERVICE_STAFF = { position_name: "Service Admin" };

const erpSearch = (statements) => statements.find((s) => /FROM scm\."mfg_sales_orders" so/.test(s.sql));
const mirrorSearches = (statements) => statements.filter((s) => /FROM sales_orders/.test(s.sql));

describe("Service Case order search", () => {
  test("a salesperson's ERP orders are narrowed to the order list's rule", async () => {
    const { statements } = await call("/search-so?q=ta", REP);
    expect(erpSearch(statements).sql).toContain("so.open_to_all IS TRUE OR EXISTS");
    expect(erpSearch(statements).sql).toContain("st.user_id IN (7101)");
  });

  test("a salesperson searching a name reads only AutoCount orders carrying their own name", async () => {
    const { statements } = await call("/search-so?q=ta", REP);
    const searches = mirrorSearches(statements);
    expect(searches).toHaveLength(1);
    expect(searches[0].sql).toContain("LOWER(COALESCE(sales_agent, '')) LIKE ?");
    expect(searches[0].binds).toContain("%own name%");
  });

  test("a whole order or reference number still finds any AutoCount order, without its phone", async () => {
    const { statements, body } = await call("/search-so?q=SO-000123", REP);
    const exact = mirrorSearches(statements).find((s) => s.sql.includes("LOWER(doc_no) = ?"));
    expect(exact.sql).not.toContain("phone");
    expect(exact.binds).toEqual(["so-000123", "so-000123"]);
    expect(body.results.map((r) => r.doc_no)).toContain("SO-000123");
  });

  test.each([
    ["service staff", SERVICE_STAFF],
    ["a salesperson ticked to see every salesperson's orders", { ...REP, can_view_other_sales: true }],
    ["a sales director", { position_name: "Sales Director" }],
  ])("%s still searches every order", async (_who, user) => {
    const { statements } = await call("/search-so?q=ta", user);
    expect(erpSearch(statements).sql).not.toContain("open_to_all");
    const searches = mirrorSearches(statements);
    expect(searches).toHaveLength(1);
    expect(searches[0].sql).toContain("phone");
    expect(searches[0].sql).not.toContain("sales_agent, '')) LIKE");
  });
});

describe("Service Case order items", () => {
  test("an order of a company the caller is not granted answers 404", async () => {
    const { status } = await call("/lookup-items/2990-SO-1", SERVICE_STAFF, 2);
    expect(status).toBe(404);
  });

  test("an order of a granted company still lists its items", async () => {
    const { status, body } = await call("/lookup-items/HC-SO-1", SERVICE_STAFF, 1);
    expect(status).toBe(200);
    expect(body.items).toEqual([]);
  });
});

const CASE_ROW = {
  id: 41, assr_no: "ASSR-41", doc_no: "HC-SO-9", stage: "triage", status: "open", priority: "high",
  complaint_issue: "ZZTEST complaint text", issue_category: "others", complained_date: "2026-12-01",
  created_at: "2026-12-01", item_code: "ZZ-1", created_by_name: "ZZTEST Colleague", customer_name: "ZZTEST Customer",
};

async function warnings(user, { myOrder = false, myCase = false } = {}) {
  const DB = {
    prepare(sql) {
      const self = {
        bind() { return self; },
        async all() { return { results: /FROM assr_cases c/.test(sql) ? [{ ...CASE_ROW }] : [] }; },
        async first() {
          if (/SELECT 1 AS ok FROM scm\."mfg_sales_orders" o/.test(sql)) return myOrder ? { ok: 1 } : null;
          if (/SELECT 1 AS ok FROM assr_cases/.test(sql)) return myCase ? { ok: 1 } : null;
          return null;
        },
        async run() { return {}; },
      };
      return self;
    },
  };
  const app = new Hono();
  app.use("*", async (c, next) => {
    c.set("user", { id: 7101, permissions: [], permissions_set: new Set(), ...user });
    c.set("companies", COMPANIES);
    c.set("companyId", 1);
    c.set("allowedCompanyIds", [1]);
    await next();
  });
  app.route("/", assrApp);
  const list = await app.request("/so-cases/HC-SO-9", {}, { DB });
  const create = await app.request("/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ doc_no: "HC-SO-9", complaint_issue: "x", issue_category: "others", item_code: "ZZ-1" }),
  }, { DB });
  return { list: await list.json(), createStatus: create.status, create: await create.json() };
}

describe("the warning that a case is already open on an order", () => {
  test("stays for a salesperson outside the order, without the complaint or the customer", async () => {
    const { list, createStatus, create } = await warnings(REP);
    expect(list.cases).toEqual([{
      id: 41, assr_no: "ASSR-41", doc_no: "HC-SO-9", stage: "triage", status: "open",
      complained_date: "2026-12-01", created_at: "2026-12-01",
    }]);
    expect(createStatus).toBe(409);
    expect(create.error).toBe("duplicate_open_case");
    expect(create.message).toContain("#41");
    expect(create.existing).toEqual([expect.objectContaining({ id: 41, customerName: null })]);
    expect(JSON.stringify([list, create])).not.toMatch(/ZZTEST/);
  });

  test.each([
    ["the salesperson whose order it is", REP, { myOrder: true }],
    ["a salesperson whose own case it is", REP, { myCase: true }],
    ["service staff", SERVICE_STAFF, {}],
    ["a sales director", { position_name: "Sales Director" }, {}],
  ])("%s still reads the details", async (_who, user, reach) => {
    const { list, create } = await warnings(user, reach);
    expect(list.cases[0].complaint_issue).toBe("ZZTEST complaint text");
    expect(create.existing[0].customerName).toBe("ZZTEST Customer");
  });
});
