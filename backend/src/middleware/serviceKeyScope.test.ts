import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import type { Env } from "../types";
import { auth } from "./auth";

const DASH = "zztest-dashboard-key-0001";
const CONNECT = "zztest-connect-key-0001";

function app(extra: Record<string, string> = {}) {
  const a = new Hono<{ Bindings: Env }>();
  a.use("/api/*", auth);
  a.all("/api/*", (c) => c.json({ ok: true, user: (c.get("user") as { id: number }).id }));
  const env = { DASHBOARD_API_KEY: DASH, CONNECT_SERVICE_TOKEN: CONNECT, ...extra } as unknown as Env;
  return (method: string, path: string, key: string) =>
    a.request(path, { method, headers: { Authorization: `Bearer ${key}` } }, env);
}

describe("security audit ERP-27: static service keys are scoped", () => {
  it("the Connect key reaches only /api/connect/* and the org-sync reads", async () => {
    const call = app();
    expect((await call("POST", "/api/connect/payments", CONNECT)).status).toBe(200);
    expect((await call("GET", "/api/users", CONNECT)).status).toBe(200);
    expect((await call("GET", "/api/users/12/companies", CONNECT)).status).toBe(200);
    for (const [method, path] of [
      ["PATCH", "/api/users/12"],
      ["POST", "/api/users/invite"],
      ["GET", "/api/users/12/activity"],
      ["GET", "/api/scm/mfg-sales-orders"],
      ["POST", "/api/roles"],
    ]) {
      expect((await call(method, path, CONNECT)).status, `${method} ${path}`).toBe(403);
    }
  });

  it("the dashboard key reads, and writes only when the Worker opts in", async () => {
    const call = app();
    expect((await call("GET", "/api/scm/mfg-sales-orders", DASH)).status).toBe(200);
    expect((await call("POST", "/api/roles", DASH)).status).toBe(403);
    expect((await call("DELETE", "/api/users/3", DASH)).status).toBe(403);
    const opted = app({ DASHBOARD_API_KEY_ALLOW_WRITES: "1" });
    expect((await opted("POST", "/api/roles", DASH)).status).toBe(200);
  });
});
