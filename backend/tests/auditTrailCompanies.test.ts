import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import type { Env } from "../src/types";
import audit from "../src/routes/audit";

const DB = {
  prepare: (sql: string) => {
    const results = sql.includes("FROM companies") ? [{ id: 1 }, { id: 2 }] : [];
    const q = { bind: () => q, all: async () => ({ results }), first: async () => ({ count: 0 }) };
    return q;
  },
} as unknown as Env["DB"];

const open = async (permissions: string[], companies: number[] | undefined, unread = false) => {
  const app = new Hono<{ Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("user", { id: 1, permissions, permissions_set: new Set(permissions) } as unknown as Parameters<typeof c.set<"user">>[1]);
    (c.set as (k: string, v: unknown) => void)("allowedCompanyIds", companies);
    if (unread) c.set("companyGrantsUnread", true);
    await next();
  });
  app.route("/audit", audit);
  return (await app.request("/audit", {}, { DB } as Env)).status;
};

describe("the change history of every company", () => {
  test("opens for someone who works in all of them, and for full access", async () => {
    expect(await open(["settings.manage"], [1, 2])).toBe(200);
    expect(await open(["*"], [1])).toBe(200);
  });

  test("is refused to someone who works in only some, or whose companies are not known", async () => {
    expect(await open(["settings.manage"], [1])).toBe(403);
    expect(await open(["settings.manage"], [])).toBe(403);
    expect(await open(["settings.manage"], undefined)).toBe(403);
    expect(await open(["settings.manage"], [1, 2], true)).toBe(403);
  });
});
