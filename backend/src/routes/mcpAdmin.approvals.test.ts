import { describe, it, expect } from "vitest";
import { Hono } from "hono";
import mcpAdminRoutes from "./mcpAdmin";
import { cancelTool, confirmTool, runApprovedAction, runApprovedRow } from "./mcp";
import * as store from "../services/mcp-store";
import { ACTIONS_KEY } from "../services/mcp-store";
import type { PendingAction } from "../services/mcp-store";
import { UNDO_TOKEN_ID } from "../services/mcp-undo";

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

  it("does not count the person's day at all: no cap refuses the action (owner 2026-12-25)", async () => {
    const seen: Seen[] = [];
    const db = fakeDb(seen, (sql) => (/SUM\(weight\)/.test(sql) ? { n: 9999 } : null));
    const r = await runApprovedAction(caller(db), 9, row);
    expect(r.status).toBe(403);
    const undo = await runApprovedRow(caller(db), 9, { ...row, tokenId: UNDO_TOKEN_ID }).catch(() => ({ status: 0 }));
    expect(undo.status).not.toBe(429);
    expect(seen.some((s) => /SUM\(weight\)/.test(s.sql))).toBe(false);
    expect(Object.keys(store)).not.toContain("confirmedLastDay");
  });

  it("the yes in the chat is not counted against the day either (owner 2026-12-25)", async () => {
    const seen: Seen[] = [];
    const stored = { id: "mcpx_9", kind: "route", payload_json: JSON.stringify({ method: "PATCH", path: "/api/zztest-no-such-route/1", body: {} }), summary: "ZZTEST" };
    const db = fakeDb(seen, (sql) => (/SUM\(|COUNT\(/i.test(sql) ? { n: 9999 } : /mcp_pending_actions/.test(sql) ? stored : null));
    const on = { prepare: (sql: string) => (/FROM app_settings/.test(sql) ? { bind: () => ({ all: async () => ({ results: [{ key: ACTIONS_KEY, value: "true" }] }) }) } : db.prepare(sql)) };
    const c = { env: { DB: on }, req: { url: "https://erp.example.com/mcp", header: () => undefined }, get: () => undefined } as unknown as Parameters<typeof confirmTool>[0];
    const id = { user: { id: 9, email: "zz@example.com", name: "ZZ", permissions_set: new Set<string>() }, tokenId: "mcpt_conn", clientId: "zz" } as unknown as Parameters<typeof confirmTool>[1];
    const out = await confirmTool(c, id, "tok", "mcpx_9");
    expect(out).toMatchObject({ status: 400, note: "route not writable" });
    expect(seen.some((s) => /(SUM|COUNT)\([\s\S]*mcp_pending_actions/i.test(s.sql))).toBe(false);
  });

  it("a second yes gets the first answer back and writes nothing; an id that is not theirs gets the neutral refusal", async () => {
    for (const [stored, status, says] of [[{ outcome: "done", outcome_note: "HTTP 201", used_at: "2026-12-25T02:00:00Z", expires_at: "2026-12-25T02:10:00Z" }, 200, /^Already done .*Do not propose it again/], [null, 404, /^Houzs ERP has no confirmation with that id/]] as const) {
      const seen: Seen[] = [];
      const db = fakeDb(seen, (sql) => (/^\s*SELECT outcome, outcome_note/.test(sql) ? stored : null));
      const on = { prepare: (sql: string) => (/FROM app_settings/.test(sql) ? { bind: () => ({ all: async () => ({ results: [{ key: ACTIONS_KEY, value: "true" }] }) }) } : db.prepare(sql)) };
      const c = { env: { DB: on }, req: { url: "https://erp.example.com/mcp", header: () => undefined }, get: () => undefined } as unknown as Parameters<typeof confirmTool>[0];
      const id = { user: { id: 9, email: "zz@example.com", name: "ZZ", permissions_set: new Set<string>() }, tokenId: "mcpt_conn", clientId: "zz" } as unknown as Parameters<typeof confirmTool>[1];
      const out = await confirmTool(c, id, "tok", "mcpx_9");
      expect(out.status).toBe(status);
      expect(out.result.content[0]?.text).toMatch(says);
      expect((await cancelTool(c, id, "mcpx_9")).result.content[0]?.text).toMatch(says);
      expect(seen.find((s) => /SELECT outcome, outcome_note/.test(s.sql))?.args).toEqual(["mcpx_9", "mcpt_conn", 9]);
      expect(seen.some((s) => /INSERT INTO mcp_pending_actions/.test(s.sql))).toBe(false);
    }
  });

  it("an ERP error before anything was sent is not done; the person is never sent to look for a save that cannot exist", async () => {
    const c = { env: { DB: { prepare: (sql: string) => { if (/FROM app_settings/.test(sql)) return { bind: () => ({ all: async () => ({ results: [{ key: ACTIONS_KEY, value: "true" }] }) }) }; throw new Error("db down"); } } }, req: { url: "https://erp.example.com/mcp", header: () => undefined }, get: () => undefined } as unknown as Parameters<typeof confirmTool>[0];
    const id = { user: { id: 9, permissions_set: new Set<string>() }, tokenId: "mcpt_conn", clientId: "zz" } as unknown as Parameters<typeof confirmTool>[1];
    const out = await confirmTool(c, id, "tok", "mcpx_9");
    expect(out.status).toBe(500);
    expect(out.result.content[0]?.text).toMatch(/^Not done: .*before anything was sent/);
  });

  it("refuses when the AI connection that proposed it was revoked, before minting a token", async () => {
    const seen: Seen[] = [];
    const db = fakeDb(seen, () => null);
    const r = await runApprovedAction(caller(db), 9, row);
    expect(r).toMatchObject({ ok: false, status: 403 });
    const live = seen.find((s) => /FROM mcp_tokens WHERE id = \? AND user_id = \? AND revoked_at IS NULL/.test(s.sql));
    expect(live?.args.slice(0, 2)).toEqual(["mcpt_conn", 9]);
    expect(seen.some((s) => /INSERT INTO mcp_tokens/.test(s.sql))).toBe(false);
  });

  it("deletes the token minted for the click instead of leaving a revoked row", async () => {
    const seen: Seen[] = [];
    const db = fakeDb(seen, (sql) => (/SELECT id FROM mcp_tokens WHERE id = \?/.test(sql) ? { id: "mcpt_conn" } : null));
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

  it("the live AI connection is the owner's; the click's token is the stand-in's", async () => {
    const seen: Seen[] = [];
    const db = fakeDb(seen, (sql) => (/SELECT id FROM mcp_tokens WHERE id = \?/.test(sql) ? { id: "mcpt_owner" } : null));
    await runApprovedAction(caller(db), 7, row, undefined, 41).catch(() => undefined);
    const live = seen.find((s) => /FROM mcp_tokens WHERE id = \? AND user_id = \? AND revoked_at IS NULL/.test(s.sql));
    expect(live?.args.slice(0, 2)).toEqual(["mcpt_owner", 41]);
    const minted = seen.find((s) => /INSERT INTO mcp_tokens/.test(s.sql));
    expect(minted?.args[1]).toBe(7);
  });

  it("without forOwner nothing changes: both are the person's own", async () => {
    const seen: Seen[] = [];
    const db = fakeDb(seen, (sql) => (/SELECT id FROM mcp_tokens WHERE id = \?/.test(sql) ? { id: "mcpt_owner" } : null));
    await runApprovedAction(caller(db), 7, row).catch(() => undefined);
    expect(seen.find((s) => /FROM mcp_tokens WHERE id = \? AND user_id = \?/.test(s.sql))?.args[1]).toBe(7);
  });
});
