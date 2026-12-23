import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import mcpAdminRoutes from "./mcpAdmin";
import { runApprovedAction } from "./mcp";
import type { PendingAction } from "../services/mcp-store";

type Seen = { sql: string; args: unknown[] };

function fakeDb(seen: Seen[], answer: (sql: string) => unknown) {
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      const st = {
        bind(...a: unknown[]) {
          args = a;
          return st;
        },
        first: async () => {
          seen.push({ sql, args });
          return answer(sql);
        },
        run: async () => {
          seen.push({ sql, args });
          return { success: true };
        },
        all: async () => {
          seen.push({ sql, args });
          return { results: [] };
        },
      };
      return st;
    },
  };
}

function appAs(user: Record<string, unknown>, sessionOrigin: string | undefined, seen: Seen[]) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    (c as unknown as { set(k: string, v: unknown): void }).set("user", user);
    (c as unknown as { set(k: string, v: unknown): void }).set("sessionOrigin", sessionOrigin);
    await next();
  });
  app.route("/", mcpAdminRoutes);
  const env = { DB: fakeDb(seen, () => null) };
  return { req: (method: string, path: string) => app.request(path, { method }, env) };
}

const person = { id: 9, name: "Staff", email: "staff@houzs.test", permissions: [], permissions_set: new Set<string>() };

describe("ERP approval list: only the person's own staff login (review 2026-12-15, item 3)", () => {
  it("a view-as (impersonated) session cannot list or Approve, and nothing is read or taken", async () => {
    const seen: Seen[] = [];
    const a = appAs({ ...person, impersonator: { id: 1, email: "boss@houzs.test", name: "Boss" } }, undefined, seen);
    expect((await a.req("GET", "/me/approvals")).status).toBe(403);
    expect((await a.req("POST", "/me/approvals/mcpx_1/approve")).status).toBe(403);
    expect((await a.req("POST", "/me/approvals/mcpx_1/reject")).status).toBe(403);
    expect(seen).toEqual([]);
  });

  it("an MCP-token session cannot Approve either; the person's own login reaches the list", async () => {
    const seen: Seen[] = [];
    expect((await appAs(person, "mcp", seen).req("POST", "/me/approvals/mcpx_1/approve")).status).toBe(403);
    expect(seen).toEqual([]);
    const own = await appAs({ ...person, impersonator: null }, undefined, seen).req("POST", "/me/approvals/mcpx_1/approve");
    expect(own.status).toBe(404);
    expect(seen.some((s) => /UPDATE mcp_pending_actions SET used_at/.test(s.sql))).toBe(true);
  });
});

describe("the Approve click (review 2026-12-15, nits)", () => {
  const row: PendingAction = { id: "mcpx_1", kind: "route", payload: { method: "PATCH", path: "/api/assr/42", body: { priority: "high" } }, summary: "PATCH /api/assr/42", tokenId: "mcpt_conn" };
  const caller = (db: unknown) => ({ env: { DB: db }, origin: "https://erp.example.com" }) as unknown as Parameters<typeof runApprovedAction>[0];

  it("refuses past the daily cap of confirmed actions, before minting a token", async () => {
    const seen: Seen[] = [];
    const db = fakeDb(seen, (sql) => (/SUM\(weight\), 0\) AS n FROM mcp_pending_actions/.test(sql) ? { n: 501 } : null));
    const r = await runApprovedAction(caller(db), 9, row);
    expect(r).toMatchObject({ ok: false, status: 429 });
    expect(seen.some((s) => /INSERT INTO mcp_tokens/.test(s.sql))).toBe(false);
    expect(seen.some((s) => /SET outcome = \?, outcome_note = \?/.test(s.sql) && s.args[1] === "daily limit")).toBe(true);
  });

  it("refuses when the AI connection that proposed it was revoked, before minting a token", async () => {
    const seen: Seen[] = [];
    const db = fakeDb(seen, (sql) => (/SUM\(weight\)/.test(sql) ? { n: 1 } : null));
    const r = await runApprovedAction(caller(db), 9, row);
    expect(r).toMatchObject({ ok: false, status: 403 });
    const live = seen.find((s) => /FROM mcp_tokens WHERE id = \? AND user_id = \? AND revoked_at IS NULL/.test(s.sql));
    expect(live?.args.slice(0, 2)).toEqual(["mcpt_conn", 9]);
    expect(seen.some((s) => /INSERT INTO mcp_tokens/.test(s.sql))).toBe(false);
  });

  it("deletes the token minted for the click instead of leaving a revoked row", async () => {
    const seen: Seen[] = [];
    const db = fakeDb(seen, (sql) => (/SUM\(weight\)/.test(sql) ? { n: 1 } : /SELECT id FROM mcp_tokens WHERE id = \?/.test(sql) ? { id: "mcpt_conn" } : null));
    await runApprovedAction(caller(db), 9, row).catch(() => undefined);
    const minted = seen.find((s) => /INSERT INTO mcp_tokens/.test(s.sql));
    expect(minted).toBeTruthy();
    const drop = seen.find((s) => /DELETE FROM mcp_tokens WHERE client_id = \? AND \(id = \? OR revoked_at IS NOT NULL\)/.test(s.sql));
    expect(drop?.args).toEqual(["erp-approval", minted?.args[0]]);
    expect(seen.some((s) => /UPDATE mcp_tokens SET revoked_at/.test(s.sql))).toBe(false);
  });
});

describe("the Approve click of a stand-in (forOwner)", () => {
  const row: PendingAction = { id: "mcpx_2", kind: "route", payload: { method: "PATCH", path: "/api/assr/42", body: { priority: "high" } }, summary: "PATCH /api/assr/42", tokenId: "mcpt_owner" };
  const caller = (db: unknown) => ({ env: { DB: db }, origin: "https://erp.example.com" }) as unknown as Parameters<typeof runApprovedAction>[0];

  it("the daily cap and the live AI connection are the owner's; the click's token is the stand-in's", async () => {
    const seen: Seen[] = [];
    const db = fakeDb(seen, (sql) => (/SUM\(weight\)/.test(sql) ? { n: 1 } : /SELECT id FROM mcp_tokens WHERE id = \?/.test(sql) ? { id: "mcpt_owner" } : null));
    await runApprovedAction(caller(db), 7, row, undefined, 41).catch(() => undefined);
    const cap = seen.find((s) => /SUM\(weight\), 0\) AS n FROM mcp_pending_actions/.test(s.sql));
    expect(cap?.args[0]).toBe(41);
    const live = seen.find((s) => /FROM mcp_tokens WHERE id = \? AND user_id = \? AND revoked_at IS NULL/.test(s.sql));
    expect(live?.args.slice(0, 2)).toEqual(["mcpt_owner", 41]);
    const minted = seen.find((s) => /INSERT INTO mcp_tokens/.test(s.sql));
    expect(minted?.args[1]).toBe(7);
  });

  it("without forOwner nothing changes: all three are the person's own", async () => {
    const seen: Seen[] = [];
    const db = fakeDb(seen, (sql) => (/SUM\(weight\)/.test(sql) ? { n: 1 } : /SELECT id FROM mcp_tokens WHERE id = \?/.test(sql) ? { id: "mcpt_owner" } : null));
    await runApprovedAction(caller(db), 7, row).catch(() => undefined);
    expect(seen.find((s) => /SUM\(weight\), 0\) AS n FROM mcp_pending_actions/.test(s.sql))?.args[0]).toBe(7);
    expect(seen.find((s) => /FROM mcp_tokens WHERE id = \? AND user_id = \?/.test(s.sql))?.args[1]).toBe(7);
  });
});
