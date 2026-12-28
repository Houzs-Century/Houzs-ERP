// A request for the AI Connector is told to the people who hold the permission
// to answer it, never to the person asking.
import { env } from "cloudflare:test";
import { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import mcpAdminRoutes from "../src/routes/mcpAdmin";
import { MCP_ADMIN_PERMISSION } from "../src/services/mcp-store";
import { createNoticeTables, notices, seedPerson, seedRole } from "./lib/noticeTables";

beforeAll(async () => {
  await createNoticeTables();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS mcp_access (user_id INTEGER)").run();
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS mcp_access_requests (id TEXT PRIMARY KEY, user_id INTEGER, reason TEXT, status TEXT, created_at TEXT)").run();
  await seedRole(931, [MCP_ADMIN_PERMISSION]);
  await seedRole(932, ["*"]);
  await seedRole(933, []);
  await seedPerson(9301, 931);
  await seedPerson(9302, 932);
  await seedPerson(9303, 933);
});

describe("asking for the AI Connector", () => {
  it("tells the permission holder, not a wildcard role and not the asker", async () => {
    const app = new Hono<{ Variables: { user: unknown } }>();
    app.use("*", async (c, next) => {
      c.set("user", { id: 9303, name: "Asker", email: "p9303@test.local", permissions: [], permissions_set: new Set<string>() });
      await next();
    });
    app.route("/", mcpAdminRoutes as never);
    const res = await app.request("/me/request", { method: "POST", body: "{}" }, env);
    expect(res.status).toBe(200);
    expect((await notices()).map((n) => n.to)).toEqual([[9301]]);
  });
});
