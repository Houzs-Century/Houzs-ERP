import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { Hono } from "hono";
import { approvalsRoutes } from "./mcpAdmin-approvals";
import { runApprovedRow, type InnerCaller } from "./mcp";
import { UNDO_TOKEN_ID } from "../services/mcp-undo";
import { approvalCounts, approvalState, approvalView, BULK_MAX, bulkDecide, bulkIds, whyNotWaiting, type BulkDeps } from "../services/mcp-approvals";
import type { PendingAction } from "../services/mcp-store";

const NOW = Date.parse("2026-12-17T08:00:00Z");
const later = new Date(NOW + 3600_000).toISOString();
const earlier = new Date(NOW - 3600_000).toISOString();

const payload = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    method: "PATCH",
    path: "/api/scm/mfg-sales-orders/ZZTEST-SO-1",
    body: { remark: "ZZTEST new", total: 120 },
    fingerprint: { remark: JSON.stringify("ZZTEST old"), updated_at: JSON.stringify("x") },
    tier: "high",
    module: "sales",
    company: "HOUZS",
    summary: "Edit ZZTEST-SO-1\nCompany: HOUZS\nModule: sales; risk: high (money)\nChanges:\n- remark: ZZTEST old -> ZZTEST new\n- total: (not shown) -> 120",
    ...extra,
  });

const row = (over: Record<string, unknown>) => ({ id: "mcpx_1", kind: "route", payload_json: payload(), summary: "PATCH ...", created_at: earlier, expires_at: later, used_at: null, outcome: "awaiting_approval", outcome_note: null, ...over });

describe("approval list rows", () => {
  it("state: waiting until expiry, then expired; the person's click and the run end", () => {
    expect(approvalState(row({}), NOW)).toBe("waiting");
    expect(approvalState(row({ expires_at: earlier }), NOW)).toBe("expired");
    expect(approvalState(row({ outcome: "rejected", used_at: earlier }), NOW)).toBe("rejected");
    expect(approvalState(row({ outcome: "cancelled", used_at: earlier }), NOW)).toBe("rejected");
    expect(approvalState(row({ outcome: "approved", used_at: earlier }), NOW)).toBe("done");
    expect(approvalState(row({ outcome: "done", used_at: earlier }), NOW)).toBe("done");
    expect(approvalState(row({ outcome: "failed", used_at: earlier, outcome_note: "HTTP 409" }), NOW)).toBe("failed");
    expect(approvalState(row({ outcome: null }), NOW)).toBeNull();
  });

  it("before -> after per field from the stored fingerprint, title and the non-change lines", () => {
    const v = approvalView(row({}), NOW);
    expect(v).toMatchObject({ id: "mcpx_1", state: "waiting", title: "Edit ZZTEST-SO-1", module: "sales", tier: "high", company: "HOUZS" });
    expect(v?.pairs).toEqual([
      { field: "remark", before: "ZZTEST old", after: "ZZTEST new" },
      { field: "total", before: "(not shown)", after: "120" },
    ]);
    expect(v?.lines).toEqual(["Company: HOUZS", "Module: sales; risk: high (money)"]);
    const created = approvalView(row({ payload_json: payload({ fingerprint: null }) }), NOW);
    expect(created?.pairs[0]).toEqual({ field: "remark", before: "(not read: check it in the ERP)", after: "ZZTEST new" });
    const made = approvalView(row({ payload_json: payload({ fingerprint: null, method: "POST" }) }), NOW);
    expect(made?.pairs[0]).toEqual({ field: "remark", before: "(new record)", after: "ZZTEST new" });
  });

  it("only high-risk route writes are listed; the ERP's refusal shows as the result", () => {
    expect(approvalView(row({ payload_json: payload({ tier: "normal" }) }), NOW)).toBeNull();
    expect(approvalView(row({ kind: "email" }), NOW)).toBeNull();
    expect(approvalView(row({ payload_json: "not json" }), NOW)).toBeNull();
    const failed = approvalView(row({ outcome: "failed", used_at: earlier, outcome_note: "HTTP 409" }), NOW);
    expect(failed).toMatchObject({ state: "failed", result: "HTTP 409", decidedAt: earlier });
  });

  it("counts: Done holds the failed ones", () => {
    const items = [row({}), row({ outcome: "done", used_at: earlier }), row({ outcome: "failed", used_at: earlier }), row({ outcome: "rejected", used_at: earlier }), row({ expires_at: earlier })].map((r) => approvalView(r, NOW)!);
    expect(approvalCounts(items)).toEqual({ waiting: 1, done: 2, rejected: 1, expired: 1 });
  });
});

type Seen = { sql: string; args: unknown[] };

function appAs(user: Record<string, unknown>, sessionOrigin: string | undefined, rows: Record<string, unknown>[], seen: Seen[]) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    (c as unknown as { set(k: string, v: unknown): void }).set("user", user);
    (c as unknown as { set(k: string, v: unknown): void }).set("sessionOrigin", sessionOrigin);
    await next();
  });
  app.route("/", approvalsRoutes);
  const DB = {
    prepare(sql: string) {
      let args: unknown[] = [];
      const st = {
        bind(...a: unknown[]) {
          args = a;
          return st;
        },
        all: async () => {
          seen.push({ sql, args });
          return { results: rows };
        },
      };
      return st;
    },
  };
  return (path: string) => app.request(path, { method: "GET" }, { DB });
}

const person = { id: 9, name: "ZZTEST Staff", email: "zztest@houzs.test", permissions: [], permissions_set: new Set<string>() };

describe("GET /me/approvals/list", () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it("own staff login only: a view-as or AI-token session reads nothing", async () => {
    const seen: Seen[] = [];
    expect((await appAs({ ...person, impersonator: { id: 1 } }, undefined, [], seen)("/me/approvals/list")).status).toBe(403);
    expect((await appAs(person, "mcp", [], seen)("/me/approvals/list")).status).toBe(403);
    expect(seen).toEqual([]);
  });

  it("reads only the person's own rows and filters by state, with every count", async () => {
    const seen: Seen[] = [];
    const rows = [row({ id: "a" }), row({ id: "b", outcome: "failed", used_at: earlier }), row({ id: "c", outcome: "done", used_at: earlier })];
    const get = appAs(person, undefined, rows, seen);
    const res = await get("/me/approvals/list?state=done");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: { id: string }[]; counts: Record<string, number> };
    expect(body.items.map((i) => i.id)).toEqual(["b", "c"]);
    expect(body.counts).toMatchObject({ waiting: 1, done: 2 });
    expect((body.items[0] as { requestedBy?: unknown }).requestedBy).toEqual({ name: "ZZTEST Staff", login: "zztest@houzs.test" });
    expect(seen[0].sql).toMatch(/WHERE user_id = \? AND kind = 'route'/);
    expect(seen[0].args[0]).toBe(9);
    expect((await get("/me/approvals/list?state=bogus")).status).toBe(400);
  });
});

describe("whyNotWaiting", () => {
  const base = { user_id: 9, outcome: "awaiting_approval", expires_at: later };

  it("says who, what state, or when it expired, in Malaysia time", () => {
    expect(whyNotWaiting(null, 9, NOW)).toMatch(/Not found/);
    expect(whyNotWaiting({ ...base, user_id: 4 }, 9, NOW)).toMatch(/someone else's/);
    expect(whyNotWaiting({ ...base, outcome: "done" }, 9, NOW)).toMatch(/Approved earlier/);
    expect(whyNotWaiting({ ...base, outcome: "rejected" }, 9, NOW)).toMatch(/Rejected earlier/);
    expect(whyNotWaiting({ ...base, outcome: "cancelled" }, 9, NOW)).toMatch(/Stopped earlier/);
    expect(whyNotWaiting({ ...base, outcome: null }, 9, NOW)).toMatch(/Not confirmed in the chat/);
    expect(whyNotWaiting({ ...base, expires_at: earlier }, 9, NOW)).toMatch(/Expired at 2026\/12\/17 15:00 \(Malaysia time\)/);
  });
});

describe("bulk Approve / Reject", () => {
  const pending = (id: string): PendingAction => ({ id, kind: "route", payload: {}, summary: `ZZTEST ${id}`, tokenId: "mcpt_zz" });

  function deps(over: Partial<BulkDeps> = {}) {
    const calls: string[] = [];
    const d: BulkDeps = {
      attachOf: async (id) => id === "mcpx_pdf",
      take: async (id, outcome) => {
        calls.push(`take ${id} ${outcome}`);
        return id === "mcpx_gone" ? null : pending(id);
      },
      why: async () => "why",
      run: async (row) => {
        calls.push(`run ${row.id}`);
        return row.id === "mcpx_bad" ? { ok: false, status: 409, text: "Not done: the record changed." } : { ok: true, status: 200, text: "Done." };
      },
      rejected: async (id) => {
        calls.push(`audit reject ${id}`);
      },
      ...over,
    };
    return { d, calls };
  }

  it("ids: 1 to 20 connector ids, duplicates dropped", () => {
    expect(bulkIds(["mcpx_a", "mcpx_a", "mcpx_b"])).toEqual(["mcpx_a", "mcpx_b"]);
    expect(bulkIds([])).toBeNull();
    expect(bulkIds("mcpx_a")).toBeNull();
    expect(bulkIds(["x; DROP"])).toBeNull();
    expect(bulkIds(Array.from({ length: BULK_MAX + 1 }, (_, i) => `mcpx_${i}`))).toBeNull();
  });

  it("approve: each taken once and run one after another with every check; a refusal is reported, the rest go on", async () => {
    const { d, calls } = deps();
    const r = await bulkDecide(d, ["mcpx_a", "mcpx_bad", "mcpx_gone", "mcpx_b"], "approve");
    expect(r.map((x) => [x.id, x.ok])).toEqual([["mcpx_a", true], ["mcpx_bad", false], ["mcpx_gone", false], ["mcpx_b", true]]);
    expect(calls).toEqual(["take mcpx_a approved", "run mcpx_a", "take mcpx_bad approved", "run mcpx_bad", "take mcpx_gone approved", "take mcpx_b approved", "run mcpx_b"]);
  });

  it("approve leaves a change whose PDF the ERP makes at Approve waiting: it is never taken", async () => {
    const { d, calls } = deps();
    const r = await bulkDecide(d, ["mcpx_pdf"], "approve");
    expect(r[0]).toMatchObject({ ok: false, done: false });
    expect(r[0].message).toMatch(/Approve it on its own/);
    expect(calls).toEqual([]);
  });

  it("reject: taken once, audited, nothing run", async () => {
    const { d, calls } = deps();
    const r = await bulkDecide(d, ["mcpx_a", "mcpx_pdf"], "reject");
    expect(r.every((x) => x.ok && !x.done)).toBe(true);
    expect(calls).toEqual(["take mcpx_a rejected", "audit reject mcpx_a", "take mcpx_pdf rejected", "audit reject mcpx_pdf"]);
  });

  it("route: own staff login only, and a bad request takes nothing", async () => {
    const seen: Seen[] = [];
    const post = (user: Record<string, unknown>, origin: string | undefined, body: unknown) => {
      const app = new Hono();
      app.use("*", async (c, next) => {
        (c as unknown as { set(k: string, v: unknown): void }).set("user", user);
        (c as unknown as { set(k: string, v: unknown): void }).set("sessionOrigin", origin);
        await next();
      });
      app.route("/", approvalsRoutes);
      const DB = { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ first: async () => (seen.push({ sql, args }), null), all: async () => (seen.push({ sql, args }), { results: [] }) }) }) };
      return app.request("/me/approvals/bulk", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }, { DB });
    };
    expect((await post({ ...person, impersonator: { id: 1 } }, undefined, { ids: ["mcpx_a"], decision: "approve" })).status).toBe(403);
    expect((await post(person, "mcp", { ids: ["mcpx_a"], decision: "approve" })).status).toBe(403);
    expect((await post(person, undefined, { ids: [], decision: "approve" })).status).toBe(400);
    expect((await post(person, undefined, { ids: ["mcpx_a"], decision: "maybe" })).status).toBe(400);
    expect(seen).toEqual([]);
  });
});

describe("hand-over routes: never through an AI token or a view-as session", () => {
  it("start, stop, list, colleagues, the stand-in's list and decisions all refuse before reading anything", async () => {
    const seen: Seen[] = [];
    const call = (user: Record<string, unknown>, origin: string | undefined, method: string, path: string) => {
      const app = new Hono();
      app.use("*", async (c, next) => {
        (c as unknown as { set(k: string, v: unknown): void }).set("user", user);
        (c as unknown as { set(k: string, v: unknown): void }).set("sessionOrigin", origin);
        await next();
      });
      app.route("/", approvalsRoutes);
      const DB = { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ first: async () => (seen.push({ sql, args }), null), all: async () => (seen.push({ sql, args }), { results: [] }), run: async () => (seen.push({ sql, args }), {}) }) }) };
      return app.request(path, { method, headers: { "content-type": "application/json" }, body: method === "POST" ? JSON.stringify({ delegateId: 7, until: "2026-12-20" }) : undefined }, { DB });
    };
    const routes: [string, string][] = [
      ["GET", "/me/delegation"],
      ["GET", "/me/delegation/colleagues?q=zz"],
      ["POST", "/me/delegation"],
      ["POST", "/me/delegation/mcpd_000000000000000000000000/stop"],
      ["GET", "/me/approvals/delegated"],
      ["POST", "/me/approvals/delegated/mcpx_a/approve"],
      ["POST", "/me/approvals/delegated/mcpx_a/reject"],
    ];
    for (const [m, p] of routes) {
      expect((await call(person, "mcp", m, p)).status, `${m} ${p} AI token`).toBe(403);
      expect((await call({ ...person, impersonator: { id: 1 } }, undefined, m, p)).status, `${m} ${p} view-as`).toBe(403);
    }
    expect(seen).toEqual([]);
  });
});

describe("Everyone view routes: Super Admin, own login only", () => {
  it("refuse an AI token, view-as, a connector admin without `*` and staff, before reading anything", async () => {
    const seen: Seen[] = [];
    const call = (user: Record<string, unknown>, origin: string | undefined, method: string, path: string) => {
      const app = new Hono();
      app.use("*", async (c, next) => {
        (c as unknown as { set(k: string, v: unknown): void }).set("user", user);
        (c as unknown as { set(k: string, v: unknown): void }).set("sessionOrigin", origin);
        await next();
      });
      app.route("/", approvalsRoutes);
      const DB = { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ first: async () => (seen.push({ sql, args }), null), all: async () => (seen.push({ sql, args }), { results: [] }), run: async () => (seen.push({ sql, args }), {}) }) }) };
      return app.request(path, { method }, { DB });
    };
    const superAdmin = { ...person, permissions: ["*"], permissions_set: new Set(["*"]) };
    const connectorAdmin = { ...person, permissions: ["ai_connector.manage"], permissions_set: new Set(["ai_connector.manage"]) };
    for (const [m, p] of [
      ["GET", "/me/approvals/everyone"],
      ["POST", "/me/approvals/everyone/mcpx_a/stop"],
    ] as const) {
      expect((await call(superAdmin, "mcp", m, p)).status, `${m} ${p} AI token`).toBe(403);
      expect((await call({ ...superAdmin, impersonator: { id: 1 } }, undefined, m, p)).status, `${m} ${p} view-as`).toBe(403);
      expect((await call(connectorAdmin, undefined, m, p)).status, `${m} ${p} admin without *`).toBe(403);
      expect((await call(person, undefined, m, p)).status, `${m} ${p} staff`).toBe(403);
    }
    expect(seen).toEqual([]);
    expect((await call(superAdmin, undefined, "GET", "/me/approvals/everyone")).status).toBe(200);
  });
});

describe("every Approve path runs an undo row as an undo (review of #6628, 2026-12-17)", () => {
  const fakeDb = (sqls: string[]) => ({
    prepare: (sql: string) => {
      const step = { first: async () => (sqls.push(sql), null), all: async () => (sqls.push(sql), { results: [] }), run: async () => (sqls.push(sql), { meta: { changes: 0 } }) };
      return { ...step, bind: () => step };
    },
  });
  const pending = (tokenId: string): PendingAction => ({ id: "mcpx_zztest", tokenId, userId: 7, kind: "route", payload: { method: "PATCH", path: "/api/scm/mfg-sales-orders/ZZTEST-SO-1", body: { remark: "ZZTEST" }, undoOf: tokenId === UNDO_TOKEN_ID ? "mcpx_zzdone" : undefined }, summary: "ZZTEST", createdAt: 0, expiresAt: Date.now() + 3600_000, usedAt: null } as unknown as PendingAction);
  const caller = (sqls: string[]): InnerCaller => ({ env: { DB: fakeDb(sqls) } as unknown as InnerCaller["env"], ctx: {}, origin: "https://erp.test" });

  it("runApprovedRow: an undo row never takes the AI-connection check of a route write; any other row does", async () => {
    const undoSql: string[] = [];
    const undo = await runApprovedRow(caller(undoSql), 7, pending(UNDO_TOKEN_ID));
    expect(undo.ok).toBe(false);
    expect(undo.text).not.toMatch(/disconnected/);
    expect(undoSql.some((q) => /mcp_oauth_clients/.test(q))).toBe(true);
    const routeSql: string[] = [];
    const route = await runApprovedRow(caller(routeSql), 7, pending("tok_zztest"));
    expect(route.text).toMatch(/disconnected/);
  });
});
