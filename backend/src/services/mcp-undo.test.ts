import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import mcpAdminRoutes from "../routes/mcpAdmin";
import { matchRoute, routeWritable } from "./mcp-route-catalog";
import { undoPlanFor, type DoneChange } from "./mcp-undo";
import type { PendingAction } from "./mcp-store";
import type { Env } from "../types";

const PATH = "/api/fleet-maintenance/breakdowns/ZZTEST-1";
const route = matchRoute("PATCH", PATH)!.route;
const row = (payload: Record<string, unknown>): PendingAction => ({ id: "mcpx_zz", kind: "route", summary: "ZZTEST", payload: { method: "PATCH", path: PATH, beforePath: PATH, ...payload } });
const done = (body: Record<string, unknown>, before: unknown, after: unknown): DoneChange => ({ route, tier: "normal", company: "HOUZS", before, after, body });

describe("undoPlanFor: only a plain field edit of one record that can be read again", () => {
  it("keeps each field's value before and the value read back after", () => {
    const u = undoPlanFor(row({}), done({ notes: "ZZTEST after" }, { case: { notes: "ZZTEST before" } }, { case: { notes: "ZZTEST after (saved)" } }));
    expect(u).toEqual({ plan: { method: "PATCH", path: PATH, company: "HOUZS", beforePath: PATH, fields: [{ key: "notes", before: "ZZTEST before", after: "ZZTEST after (saved)" }] } });
  });

  it("no plan for an undo, a create or action, no read-back, an unknown before value, or a list", () => {
    expect(undoPlanFor(row({ undoOf: "mcpx_a" }), done({ notes: "x" }, { notes: "y" }, { notes: "x" }))).toEqual({ reason: "This is an undo." });
    expect(undoPlanFor(row({ method: "POST" }), done({ notes: "x" }, null, null))).toMatchObject({ reason: expect.stringMatching(/nothing is deleted/) });
    expect(undoPlanFor(row({ beforePath: null }), done({ notes: "x" }, null, null))).toMatchObject({ reason: expect.stringMatching(/cannot be read back/) });
    expect(undoPlanFor(row({}), done({ notes: "x" }, { other: 1 }, { notes: "x" }))).toMatchObject({ reason: expect.stringMatching(/before the change is not known/) });
    expect(undoPlanFor(row({}), done({ notes: ["a"] }, { notes: [] }, { notes: ["a"] }))).toMatchObject({ reason: expect.stringMatching(/lines or a list/) });
    expect(undoPlanFor(row({}), done({}, {}, {}))).toEqual({ reason: "Nothing to put back." });
  });
});

const user = { id: 9, name: "ZZTEST Staff", email: "zztest@houzs.test", status: "active", permissions: ["*"], permissions_set: new Set(["*"]) };
const noDb = { prepare: () => { throw new Error("no database call expected"); } } as unknown as Env["DB"];

function appAs(u: Record<string, unknown>, sessionOrigin?: string) {
  const app = new Hono();
  app.use("*", async (c, next) => {
    (c as unknown as { set(k: string, v: unknown): void }).set("user", u);
    (c as unknown as { set(k: string, v: unknown): void }).set("sessionOrigin", sessionOrigin);
    await next();
  });
  app.route("/", mcpAdminRoutes);
  return (method: string, path: string) => app.request(path, { method }, { DB: noDb });
}

describe("Undo is only from the person's own ERP login, never by the AI", () => {
  it("an AI Connector session or a view-as session is refused before anything is read", async () => {
    expect((await appAs(user, "mcp")("POST", "/me/ai-changes/mcpx_zz/undo")).status).toBe(403);
    expect((await appAs(user, "mcp")("GET", "/me/ai-changes")).status).toBe(403);
    expect((await appAs({ ...user, impersonator: { id: 2, email: "zztest-boss@houzs.test", name: "ZZTEST Boss" } })("POST", "/me/ai-changes/mcpx_zz/undo")).status).toBe(403);
  });

  it("the undo route is not a write the connector can propose", () => {
    expect(matchRoute("POST", "/api/mcp-admin/me/ai-changes/mcpx_zz/undo")?.route.tier ?? "never").toBe("never");
    expect(routeWritable("POST", "/api/mcp-admin/me/ai-changes/mcpx_zz/undo")).toBe(false);
  });
});
