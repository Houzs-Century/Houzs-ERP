import { beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import type { Env } from "../src/types";
import { fakeSb } from "../src/scm/lib/fake-postgrest";

const REVIEWER = "reviewer@example.com";
const STAFF = "staff@example.com";
/* The review account after someone changed its address: only the role says so. */
const MOVED = "moved@example.com";

/* The auth middleware's own session read, faked: the token names the person. */
vi.mock("../src/services/auth", async (original) => ({
  ...(await original<typeof import("../src/services/auth")>()),
  getUserBySession: async (_env: unknown, token: string) => ({
    id: token === "review-token" ? 2 : 3,
    email: token === "review-token" ? REVIEWER : token === "moved-token" ? MOVED : STAFF,
    role_name: token === "staff-token" ? "Staff" : "Store Review",
    name: "Invented",
    status: "active",
    permissions: [],
    permissions_set: new Set<string>(),
  }),
}));

const { app } = await import("../src/index");
const { auth, PUBLIC_API_PREFIXES } = await import("../src/middleware/auth");
const { default: itSupport } = await import("../src/routes/itSupport");
const gate = await import("../src/services/storeReviewGate");
const { demoCompanyCheck, resetDemoCompanyCache } = await import("../src/services/demoCompany");
const { postConnectContact } = await import("../src/services/connect");
const { sendEmail } = await import("../src/services/email");
const { provisionPersonalMailbox } = await import("../src/lib/mail-provision");
const { notifyDeliveryProblem } = await import("../src/scm/lib/delivery-problems");
const { dispatchOne } = await import("../src/scm/lib/autocount-outbox");
const { companiesFor } = await import("../src/scm/lib/venture-portal-catalogue");

type Answer = (sql: string, args: unknown[]) => unknown;

function fakeDb(answer: Answer) {
  const seen: string[] = [];
  const db = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const stmt = {
        bind: (...a: unknown[]) => ((args = a), stmt),
        first: async () => (seen.push(sql), answer(sql, args) ?? null),
        all: async () => (seen.push(sql), { results: (answer(sql, args) as unknown[]) ?? [] }),
        run: async () => (seen.push(sql), { success: true, meta: {} }),
      };
      return stmt;
    },
  };
  return { db: db as unknown as D1Database, seen };
}

/* Sessions are looked up by the hashed and the raw token; the raw one is the second bind. */
const sessions: Answer = (sql, args) => {
  if (!sql.includes("FROM sessions")) return null;
  if (args[1] === "review-token") return { email: REVIEWER, role_name: "Store Review" };
  if (args[1] === "moved-token") return { email: MOVED, role_name: "Store Review" };
  if (args[1] === "staff-token") return { email: STAFF, role_name: "Staff" };
  return null;
};

const envWith = (extra: Partial<Env>, answer: Answer = sessions) =>
  ({ DB: fakeDb(answer).db, ...extra }) as unknown as Env;

const locked = (answer: Answer = sessions) => envWith({ STORE_REVIEW_EMAIL: `  ${REVIEWER.toUpperCase()} ` }, answer);

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext;

const call = (
  target: { fetch: (r: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response> },
  env: Env,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
) =>
  target.fetch(
    new Request(`https://erp.test${path}`, {
      method,
      headers: { authorization: "Bearer review-token", ...headers },
      body: method === "GET" || method === "HEAD" ? undefined : body,
    }),
    env,
    ctx,
  );

const concrete = (path: string) => path.replace(/:[A-Za-z]+(\{[^}]*\})?\??/g, "x").replace(/\*/g, "x");
const routes = () => app.routes.filter((r) => r.method !== "ALL");

describe("who the setting names", () => {
  it("is nobody while the setting is absent or empty", () => {
    for (const env of [{}, { STORE_REVIEW_EMAIL: "" }, { STORE_REVIEW_EMAIL: "   " }]) {
      expect(gate.isStoreReviewEmail(env, "")).toBe(false);
      expect(gate.isStoreReviewEmail(env, REVIEWER)).toBe(false);
      expect(gate.storeReviewRefusal(env, { email: REVIEWER, role_name: "Staff" }, "GET", "/api/users")).toBeNull();
    }
  });

  it("is compared trimmed and lower-cased", () => {
    expect(gate.isStoreReviewEmail({ STORE_REVIEW_EMAIL: " Reviewer@Example.com " }, "REVIEWER@EXAMPLE.COM")).toBe(true);
    expect(gate.isStoreReviewEmail({ STORE_REVIEW_EMAIL: REVIEWER }, STAFF)).toBe(false);
  });

  it("also holds whoever has the Store Review role, whatever the setting says", () => {
    const moved = { email: MOVED, role_name: "Store Review" };
    for (const env of [{}, { STORE_REVIEW_EMAIL: "reviwer@example.com" }, { STORE_REVIEW_EMAIL: REVIEWER }]) {
      expect(gate.storeReviewRefusal(env, moved, "GET", "/api/users")?.body.code).toBe("store_review_scope");
      expect(gate.storeReviewRefusal(env, moved, "GET", "/api/companies")).toBeNull();
    }
  });

  it("leaves the database alone while the setting is absent", async () => {
    const small = new Hono<{ Bindings: Env }>();
    small.use("*", gate.storeReviewGate);
    small.post("/api/users", (c) => c.json({ reached: true }));
    const { db, seen } = fakeDb(sessions);
    const res = await call(small, { DB: db } as unknown as Env, "POST", "/api/users");
    expect(res.status).toBe(200);
    expect(seen).toEqual([]);
  });
});

describe("every mount in index.ts", () => {
  it("has the gate registered before the first route handler", () => {
    const at = app.routes.findIndex((r) => r.handler === gate.storeReviewGate);
    const first = app.routes.findIndex((r) => r.method !== "ALL");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(first);
  });

  it("has a real route behind every allowed line", () => {
    for (const entry of gate.STORE_REVIEW_ALLOWED) {
      const [method, path] = entry.split(" ");
      /* A spelled-out order number is served by the route's `:docNo`. */
      const wanted = concrete(path).replace("DEMO-SO-1", "x");
      const hit = routes().some(
        (r) => r.method === method && concrete(r.path).replace(/\/+$/, "") === wanted,
      );
      expect(hit, entry).toBe(true);
    }
  });

  it("refuses the review account on every route that is not on the list", async () => {
    const env = locked();
    const reached: string[] = [];
    let refused = 0;
    for (const r of routes()) {
      const path = concrete(r.path);
      if (!path.startsWith("/api/") || gate.storeReviewAllows(r.method, path)) continue;
      const res = await call(app, env, r.method, path);
      const code = res.status === 403 ? ((await res.json()) as { code?: string }).code : null;
      if (code === "store_review_scope") refused += 1;
      else reached.push(`${r.method} ${r.path} -> ${res.status}`);
    }
    expect(reached).toEqual([]);
    expect(refused).toBeGreaterThan(500);
  }, 120_000);

  it("refuses the account changes mounted before the sign-in middleware", async () => {
    for (const [method, path] of [
      ["POST", "/api/auth/me/password"],
      ["PATCH", "/api/auth/me"],
      ["POST", "/api/auth/logout-all"],
      ["POST", "/api/totp/setup"],
      ["POST", "/api/mcp"],
      ["POST", "/api/pos/pin-login"],
      ["GET", "/api/pos/sales-staff"],
      ["GET", "/api/scm/drivers"],
      ["GET", "/api/scm/lorries"],
      ["GET", "/api/announcements"],
      ["GET", "/api/not-written-yet"],
    ]) {
      const res = await call(app, locked(), method, path);
      expect(res.status, `${method} ${path}`).toBe(403);
    }
  });

  it("cannot be switched off by a header or the body", async () => {
    const res = await call(
      app,
      locked(),
      "POST",
      "/api/auth/me/password",
      { "x-email": STAFF, "x-company-id": "1", "x-session-pass": "junk", "content-type": "application/json" },
      JSON.stringify({ email: STAFF, user: { email: STAFF } }),
    );
    expect(res.status).toBe(403);
  });

  it("lets another person through, and a request with no session", async () => {
    const small = new Hono<{ Bindings: Env }>();
    small.use("*", gate.storeReviewGate);
    small.post("*", (c) => c.json({ reached: true }));
    for (const path of ["/api/users", "/api/pos/pin-login"]) {
      expect((await call(small, locked(), "POST", path, { authorization: "Bearer staff-token" })).status).toBe(200);
      expect((await call(small, locked(), "POST", path, { authorization: "" })).status).toBe(200);
    }
  });

  it("holds the role with a misspelt setting, on the routes before the sign-in check too", async () => {
    const env = envWith({ STORE_REVIEW_EMAIL: "reviwer@example.com" });
    for (const [method, path] of [["POST", "/api/auth/me/password"], ["POST", "/api/mcp"], ["GET", "/api/users"]]) {
      const res = await call(app, env, method, path, { authorization: "Bearer moved-token" });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
  });

  it("holds the role's account changes with the setting removed", async () => {
    for (const [method, path] of [
      ["PATCH", "/api/auth/me"],
      ["POST", "/api/auth/me/password"],
      ["POST", "/api/auth/logout-all"],
      ["GET", "/api/users"],
    ]) {
      const res = await call(app, envWith({}), method, path, { authorization: "Bearer moved-token" });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(((await res.json()) as { code?: string }).code).toBe("store_review_scope");
    }
  });

  it("when the account cannot be looked up, holds only what the sign-in check will not see", async () => {
    const small = new Hono<{ Bindings: Env }>();
    small.use("*", gate.storeReviewGate);
    small.post("*", (c) => c.json({ reached: true }));
    const broken = locked(() => {
      throw new Error("down");
    });
    const headers = { authorization: "Bearer never-seen" };
    expect((await call(small, broken, "POST", "/api/users", headers)).status).toBe(200);
    for (const path of ["/api/auth/me/password", "/api/pos/pin-login", "/api/mcp"]) {
      expect((await call(small, broken, "POST", path, headers)).status, path).toBe(503);
    }
  });

  it("looks the account up only where the sign-in check will not see it", async () => {
    const small = new Hono<{ Bindings: Env }>();
    small.use("*", gate.storeReviewGate);
    small.all("*", (c) => c.json({ reached: true }));
    const lookups = async (method: string, path: string) => {
      const { db, seen } = fakeDb(sessions);
      const env = { DB: db, STORE_REVIEW_EMAIL: REVIEWER } as unknown as Env;
      await call(small, env, method, path, { authorization: `Bearer ${method}-${path}` });
      return seen.length;
    };
    for (const [method, path] of [["GET", "/api/users"], ["POST", "/api/scm/grns"], ["GET", "/api/scm/product-models/x"]]) {
      expect(await lookups(method, path), `${method} ${path}`).toBe(0);
    }
    for (const [method, path] of [["PATCH", "/api/auth/me"], ["POST", "/api/mcp"], ["GET", "/api/pos/sales-staff"]]) {
      expect(await lookups(method, path), `${method} ${path}`).toBe(1);
    }
  });

  it("counts every path the sign-in middleware waves through as before it", () => {
    for (const p of PUBLIC_API_PREFIXES) {
      expect(gate.isPreAuthPath(p), p).toBe(true);
      expect(gate.isPreAuthPath(`${p}/x`), p).toBe(true);
    }
  });

  it("counts every route mounted before the sign-in middleware as before it", () => {
    const signIn = app.routes.findIndex((r) => r.handler === auth);
    expect(signIn).toBeGreaterThan(-1);
    const missed = app.routes
      .slice(0, signIn)
      .filter((r) => r.method !== "ALL" && !gate.isPreAuthPath(concrete(r.path)))
      .map((r) => `${r.method} ${r.path}`);
    expect(missed).toEqual([]);
  });
});

describe("request account removal", () => {
  it("answers the review account as sent, and calls nothing outside", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const small = new Hono<{ Bindings: Env }>();
    small.use("/api/*", auth);
    small.route("/api/it-support", itSupport);
    const read = await call(small, locked(), "GET", "/api/it-support/account-removal");
    expect(await read.json()).toEqual({ sentAt: null });
    const sent = await call(small, locked(), "POST", "/api/it-support/account-removal");
    expect(sent.status).toBe(201);
    expect(Date.parse(((await sent.json()) as { sentAt: string }).sentAt)).not.toBeNaN();
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});

describe("the sign-in middleware applies the same refusal", () => {
  const small = new Hono<{ Bindings: Env }>();
  small.use("/api/*", auth);
  small.get("/api/users", (c) => c.json({ reached: true }));
  small.get("/api/companies", (c) => c.json({ reached: true }));

  it("refuses an unlisted route and serves a listed one", async () => {
    expect((await call(small, locked(), "GET", "/api/users")).status).toBe(403);
    expect((await call(small, locked(), "GET", "/api/companies")).status).toBe(200);
    expect((await call(small, locked(), "GET", "/api/users", { authorization: "Bearer staff-token" })).status).toBe(200);
  });

  it("changes nothing while the setting is absent", async () => {
    const res = await call(small, envWith({}), "GET", "/api/users", { authorization: "Bearer staff-token" });
    expect(res.status).toBe(200);
  });
});

describe("no company mailbox for the review account", () => {
  it("makes none, and writes nothing", async () => {
    const { db, seen } = fakeDb(() => ({ name: "Store Reviewer", email_alias: null, email: REVIEWER }));
    const moved = fakeDb(() => ({ name: "Store Reviewer", email_alias: null, email: MOVED, role_name: "Store Review" }));
    expect(await provisionPersonalMailbox({ DB: moved.db } as unknown as Env, 2)).toBeNull();
    expect(moved.seen).toHaveLength(1);
    const env = { DB: db, STORE_REVIEW_EMAIL: REVIEWER } as unknown as Env;
    expect(await provisionPersonalMailbox(env, 2)).toBeNull();
    expect(await provisionPersonalMailbox(env, 2, "asked@example.com")).toBeNull();
    expect(seen).toHaveLength(2);
    expect(seen.every((sql) => sql.startsWith("SELECT"))).toBe(true);
  });
});

describe("nothing leaves for the demo company", () => {
  const DEMO_ID = 9;
  const companies: Answer = (sql) => {
    if (sql.includes("FROM companies WHERE")) return { id: DEMO_ID };
    if (sql.includes("FROM companies")) return [{ id: 1, code: "HOUZS" }, { id: DEMO_ID, code: "DEMO" }];
    if (sql.includes("app_settings")) return sql.includes("SELECT") ? { value: '{"value":true}' } : null;
    return null;
  };
  const demoEnv = (extra: Partial<Env> = {}) => envWith({ STORE_REVIEW_COMPANY_CODE: " demo ", ...extra }, companies);

  beforeEach(() => {
    resetDemoCompanyCache();
    vi.unstubAllGlobals();
  });

  it("names it by code or id, and nothing while the setting is absent", async () => {
    expect(await demoCompanyCheck({}, "DEMO")).toBe("real");
    expect(await demoCompanyCheck(demoEnv(), "DEMO")).toBe("demo");
    expect(await demoCompanyCheck(demoEnv(), DEMO_ID)).toBe("demo");
    expect(await demoCompanyCheck(demoEnv(), String(DEMO_ID))).toBe("demo");
    expect(await demoCompanyCheck(demoEnv(), 1)).toBe("real");
    expect(await demoCompanyCheck(demoEnv(), null)).toBe("real");
    resetDemoCompanyCache();
    expect(await demoCompanyCheck({ STORE_REVIEW_COMPANY_CODE: "DEMO" }, 1)).toBe("unknown");
  });

  it("WhatsApp through Connect", async () => {
    const fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const env = { ...demoEnv(), CONNECT_WEBHOOK_URL: "https://chat.example.com", CONNECT_WEBHOOK_KEY: "k" };
    const contact = { phone: "+60100000000", name: "Invented", automation: "x", attributes: {} };
    expect((await postConnectContact(env, contact, DEMO_ID)).ok).toBe(false);
    expect((await postConnectContact(env, contact, "DEMO")).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await postConnectContact(env, contact, 1)).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("document email, while sign-in mail still goes", async () => {
    const fetchMock = vi.fn(async () => new Response('{"id":"re_1"}', { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const env = demoEnv({ RESEND_API_KEY: "test-key", EMAIL_FROM: "ERP <no-reply@example.com>" } as Partial<Env>);
    const mail = { to: "buyer@example.com", subject: "s", html: "<p>h</p>", companyCode: String(DEMO_ID) };
    for (const purpose of ["delivery_order", "purchase_order", "generic"] as const) {
      expect(await sendEmail(env, { ...mail, purpose })).toEqual({ status: "skipped", reason: "demo company" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await sendEmail(env, { ...mail, purpose: "password_reset" })).status).toBe("sent");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("AutoCount write-back", async () => {
    const sb = fakeSb({ autocount_outbox: [{ id: "a1", status: "pending" }] });
    const fetchImpl = vi.fn();
    await dispatchOne(
      demoEnv(),
      sb as never,
      { id: "a1", company_id: DEMO_ID, op: "create_so", doc_type: "SO", doc_no: "DEMO-SO-1", payload: { body: {} } } as never,
      fetchImpl as never,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
    expect((sb.tables.autocount_outbox as Array<{ status: string }>)[0].status).toBe("skipped");
  });

  it("Venture Portal snapshots", async () => {
    const sb = fakeSb({}) as never;
    expect(await companiesFor(demoEnv(), sb, [1, DEMO_ID])).toEqual([1]);
    expect(await companiesFor({}, sb, [1, DEMO_ID])).toEqual([1, DEMO_ID]);
  });

  it("the delivery-problem notice to the Operation desks", async () => {
    const { db, seen } = fakeDb(companies);
    await notifyDeliveryProblem(
      { DB: db, STORE_REVIEW_COMPANY_CODE: "DEMO" } as unknown as Env,
      { companyId: DEMO_ID, doNumber: "DEMO-DO-1", soDocNo: null, customer: null, kinds: ["x"], reasons: [], note: null, reporterId: 2, holds: false },
    );
    expect(seen.filter((sql) => !sql.includes("FROM companies"))).toEqual([]);
  });
});
