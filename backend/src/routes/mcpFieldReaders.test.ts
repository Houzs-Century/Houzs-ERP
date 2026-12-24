import { drizzle } from "drizzle-orm/pg-proxy";
import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthUser } from "../services/auth";
import { MCP_INNER_HEADER, mcpInnerSecret } from "../services/mcp-inner";

const ran = vi.hoisted((): { sql: string; params: unknown[] }[] => []);
vi.mock("../db/client", () => ({
  getDb: () => {
    const db = drizzle((sql, params) => {
      ran.push({ sql, params });
      if (/^insert into "pos_event_links"/i.test(sql)) return Promise.resolve({ rows: [[1]] });
      const picked = [...(/^select (.*?) from "pos_event_(links|cashiers)"/i.exec(sql)?.[1] ?? "").matchAll(/"([a-z_]+)"(?=,|$)/g)].map((m) => m[1]);
      const known: Record<string, unknown> = { id: 1, link_id: 1, project_id: 7, cashier_id: 3, name: "ZZ Ali", code: "C03" };
      if (picked.length) return Promise.resolve({ rows: [picked.map((c) => known[c] ?? null)] });
      if (/FROM projects/.test(sql)) return Promise.resolve({ rows: [{ id: 7, code: "ZZ-P7", name: "ZZ Fair" }] });
      return Promise.resolve({ rows: [] });
    });
    const run = db.execute.bind(db);
    return Object.assign(db, { execute: async (q: Parameters<typeof run>[0]) => ((await run(q)) as unknown as { rows: unknown[] }).rows });
  },
}));

import recordReads from "./mcpRecordReads";
import { posAdmin } from "./pos-admin";

const user = { id: 9, permissions: ["*"], permissions_set: new Set(["*"]), page_access: {} } as unknown as AuthUser;
const row = { id: 3, code: "C03", name: "ZZ Ali", phone: "012", working_hours_note: null, role: "PARTTIME", active: true, updated_at: "a", pin_hash: "ZZPINHASH", bank_note: "ZZBANK", address: "zztest@houzs.test", label: "ZZ" };

function app(companyId: number) {
  const asked: { sql: string; binds: unknown[] }[] = [];
  const DB = { prepare: (sql: string) => ({ bind: (...binds: unknown[]) => ({ all: () => (asked.push({ sql, binds }), Promise.resolve({ results: [row] })), first: () => Promise.resolve(null) }) }) };
  const a = new Hono<{ Bindings: Record<string, unknown>; Variables: { user: AuthUser; companyId: number; allowedCompanyIds: number[] } }>();
  a.use("*", async (c, next) => {
    c.set("user", user);
    c.set("companyId", companyId);
    c.set("allowedCompanyIds", [companyId]);
    await next();
  });
  a.route("/api/record-reads", recordReads);
  a.route("/api/pos-admin", posAdmin);
  const get = (path: string) => a.request(path, { headers: { [MCP_INNER_HEADER]: mcpInnerSecret() } }, { DB });
  const put = (path: string, body: unknown) => a.request(path, { method: "PUT", body: JSON.stringify(body), headers: { "content-type": "application/json" } }, { DB });
  return { asked, get, put };
}

beforeEach(() => void ran.splice(0));

describe("what the readers behind the opened fields really hand over (review 2026-12-25)", () => {
  it.each(["pos-cashiers", "mailboxes"])("%s: only this company's record, and never a PIN or a bank note", async (slug) => {
    const h = app(2);
    const res = await h.get(`/api/record-reads/${slug}/3`);
    const text = await res.text();
    expect(res.status, text).toBe(200);
    expect(text).not.toMatch(/ZZPINHASH|ZZBANK|pin_hash|bank_note/);
    expect(h.asked[0].sql).toContain("company_id = 2");
    expect(h.asked[0].binds).toEqual(["3"]);
  });

  it("the event reader asks for that one event of this company", async () => {
    const res = await app(2).get("/api/pos-admin/events/7");
    const text = await res.text();
    expect(res.status, text).toBe(200);
    expect(ran.some((r) => /from "pos_event_cashiers"/.test(r.sql)), "the cashiers are read inside, so leaving them out is a choice").toBe(true);
    expect(text, "but never handed over").not.toMatch(/ZZ Ali|cashier/);
    const event = ran.find((r) => /FROM projects/.test(r.sql));
    expect(event?.sql).toMatch(/p\.company_id = \$1/);
    expect(event?.params[0]).toBe(2);
    expect(event?.sql).toMatch(/AND p\.id = \$\d+/);
  });

  it("an event saved without its catalogue scope keeps the one it has", async () => {
    await app(2).put("/api/pos-admin/events/7", { receipt_header: "ZZ" });
    const saved = ran.find((r) => /^insert into "pos_event_links"/i.test(r.sql));
    const update = saved?.sql.split(/do update set/i)[1] ?? "";
    expect(update).toContain('"receipt_header"');
    expect(update).not.toContain('"catalog_scope"');
  });
});
