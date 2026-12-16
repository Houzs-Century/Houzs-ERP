import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import { approvalsRoutes } from "./mcpAdmin-approvals";
import { approvalCounts, approvalState, approvalView } from "../services/mcp-approvals";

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
    expect(created?.pairs[0]).toEqual({ field: "remark", before: "(new record)", after: "ZZTEST new" });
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
    expect(seen[0].sql).toMatch(/WHERE user_id = \? AND kind = 'route'/);
    expect(seen[0].args[0]).toBe(9);
    expect((await get("/me/approvals/list?state=bogus")).status).toBe(400);
  });
});
