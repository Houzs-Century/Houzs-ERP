import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { redactLogPath } from "../src/middleware/requestLog";
import { clientIp, visitorIp } from "../src/middleware/rateLimit";
import { isStoredTokenKey, storedTokenKey, storedTokenPair } from "../src/services/storedToken";
import { pruneExpiredAuthRequests } from "../src/services/mcp-store";

const req = (h: Record<string, string>) => ({ req: { header: (n: string) => h[n] ?? h[n.toLowerCase()] } });

describe("ERP-23: tokens in URL paths never reach the request log", () => {
  test.each([
    ["/api/auth/reset/abcDEF123_-xyz", "/api/auth/reset/:token"],
    ["/api/auth/invite/abcDEF123_-xyz", "/api/auth/invite/:token"],
    ["/api/survey/Zx9", "/api/survey/:token"],
    ["/api/public/do-scan/ab12cd34ef/advance", "/api/public/do-scan/:token/advance"],
    ["/api/public/track-order/q3J8vN2xT0aBcD4eFgH5iw", "/api/public/track-order/:token"],
    ["/api/public/region-calendar/tok123/events/9/schedule/s4", "/api/public/region-calendar/:token/events/9/schedule/s4"],
    ["/api/public/brand-calendar/tok", "/api/public/brand-calendar/:token"],
    ["/api/public/contractor-calendar/tok/ics", "/api/public/contractor-calendar/:token/ics"],
    ["/api/public/print-preview/abc/file.pdf", "/api/public/print-preview/:token/file.pdf"],
    ["/api/public/meetings/bookings/tok/cancel", "/api/public/meetings/bookings/:token/cancel"],
    ["/api/public/meetings/links/code1", "/api/public/meetings/links/:token"],
    ["/api/mcp/brief/unsubscribe/tok", "/api/mcp/brief/unsubscribe/:token"],
  ])("%s", (raw, logged) => {
    expect(redactLogPath(raw)).toBe(logged);
  });

  test("ordinary paths and the DO-scan batch routes are unchanged", () => {
    expect(redactLogPath("/api/scm/so/SO-1234")).toBe("/api/scm/so/SO-1234");
    expect(redactLogPath("/api/public/do-scan/batch/lookup")).toBe("/api/public/do-scan/batch/lookup");
    expect(redactLogPath("/health")).toBe("/health");
  });
});

describe("ERP-24: stored token form", () => {
  test("the stored key is h1: + SHA-256 hex and never the token", async () => {
    const key = await storedTokenKey("raw-token");
    expect(key).toMatch(/^h1:[0-9a-f]{64}$/);
    expect(key).not.toContain("raw-token");
    expect(isStoredTokenKey(key)).toBe(true);
    expect(isStoredTokenKey("raw-token")).toBe(false);
  });

  test("a raw token is looked up by its hash and, for old rows, as itself", async () => {
    expect(await storedTokenPair("abc")).toEqual([await storedTokenKey("abc"), "abc"]);
  });

  test("a leaked stored hash presented as a token never matches its own row", async () => {
    const leaked = await storedTokenKey("victim-token");
    const [hashed, raw] = await storedTokenPair(leaked);
    expect(hashed).not.toBe(leaked);
    expect(raw).not.toBe(leaked);
  });
});

describe("ERP-08: limiter address behind the Pages proxy", () => {
  test("the proxy's forwarded visitor address is used, a direct caller's own address otherwise", () => {
    const proxied = req({ "CF-Connecting-IP": "2a06:98c0:3600::103", "X-Houzs-Client-IP": "203.0.113.7" });
    expect(clientIp(proxied)).toBe("2a06:98c0:3600::103");
    expect(visitorIp(proxied)).toBe("203.0.113.7");
    expect(visitorIp(req({ "CF-Connecting-IP": "198.51.100.1", "X-Houzs-Client-IP": "203.0.113.7" }))).toBe("198.51.100.1");
  });
});

describe("ERP-29: expired MCP sign-in requests are removed", () => {
  test("prune deletes rows whose expiry has passed", async () => {
    const calls: { sql: string; args: unknown[] }[] = [];
    const db = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => ({
          run: async () => {
            calls.push({ sql, args });
            return { success: true };
          },
        }),
      }),
    };
    await pruneExpiredAuthRequests(db as never, Date.UTC(2026, 11, 16));
    expect(calls).toEqual([{ sql: "DELETE FROM mcp_auth_requests WHERE expires_at < ?", args: ["2026-12-16T00:00:00.000Z"] }]);
  });
});

const src = (f: string) => readFileSync(new URL(`../src/routes/${f}`, import.meta.url), "utf8");
const handler = (file: string, start: string) => {
  const text = src(file);
  const at = text.indexOf(start);
  expect(at).toBeGreaterThanOrEqual(0);
  const next = text.indexOf("\napp.", at + start.length);
  return text.slice(at, next < 0 ? undefined : next);
};

describe("ERP-18: Postgres-only grant writes revoke the holders' passes after the write", () => {
  test.each([
    ["roles.ts", 'app.patch("/:id", requirePermission("roles.manage")', "await db.update(roles)", 'await bustMembersOf(c.env, "role_id", id)'],
    ["positions.ts", 'app.patch("/:id", requirePermission("users.manage")', "await db.update(positions)", 'await bustMembersOf(c.env, "position_id", id)'],
    ["departments.ts", 'app.patch("/:id", requirePermission("users.manage")', "await db.update(departments)", 'await bustMembersOf(c.env, "department_id", id)'],
    ["departments.ts", 'app.delete("/:id", requirePermission("users.manage")', "await db.delete(departments)", "await bustUserSessions(c.env, Number(h.id))"],
  ])("%s %s", (file, start, write, bust) => {
    const body = handler(file, start);
    expect(body.indexOf(write)).toBeGreaterThanOrEqual(0);
    expect(body.indexOf(bust)).toBeGreaterThan(body.indexOf(write));
  });

  test("a member's Title or department change ends their cached session", () => {
    const body = handler("users.ts", 'app.patch("/:id", requirePermissionOrSalesDirector("users.manage")');
    expect(body).toMatch(/"position_id" in set \|\| "department_id" in set\) \{\n\s*await bustUserSessions\(c\.env, id\)/);
  });
});
