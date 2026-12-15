import { describe, expect, test } from "vitest";

/* Review of #6543 (2026-12-15): POST /api/users/invite rewrites a non-active
 * account that already holds the email (role, department, position, status,
 * companies, a fresh sign-up link). An AI Connector request must never reach
 * that branch. A source test, for the reason salesDirectorInviteRole.test.ts
 * gives: the handler is Drizzle/Postgres and the light suite binds none. */

const sources = import.meta.glob("../src/routes/users.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const usersRoute = Object.values(sources)[0] ?? "";
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

function inviteSource(): string {
  const start = usersRoute.indexOf('app.post("/invite"');
  expect(start).toBeGreaterThan(-1);
  const rest = usersRoute.slice(start + 1);
  const next = rest.search(/\napp\.(post|get|patch|put|delete)\(/);
  return strip(next === -1 ? rest : rest.slice(0, next));
}

describe("an AI invite never rewrites an existing account", () => {
  test("the handler refuses an MCP session when the email exists, before any write to it", () => {
    const src = inviteSource();
    const guard = src.search(/existing\.length\s*>\s*0\s*&&\s*c\.get\("sessionOrigin"\)\s*===\s*MCP_SESSION_ORIGIN\)\s*\{\s*return c\.json\([^)]*\b409\)/);
    expect(guard).toBeGreaterThan(-1);
    const firstWrite = src.search(/\.(update|insert|delete)\(\s*(users|invitations|user_companies)\b/);
    expect(firstWrite).toBeGreaterThan(guard);
  });
});
