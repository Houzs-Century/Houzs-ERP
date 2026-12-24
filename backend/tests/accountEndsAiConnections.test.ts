import { describe, expect, test } from "vitest";
import linksRoute from "../src/routes/userInviteLinks.ts?raw";
import usersRoute from "../src/routes/users.ts?raw";

/* Source test: these handlers are Drizzle/Postgres and the light suite binds none (see mcpInviteExistingAccount.test.ts). */
const handler = (head: string): string => {
  const start = usersRoute.indexOf(head);
  expect(start, head).toBeGreaterThan(-1);
  const rest = usersRoute.slice(start + 1);
  const next = rest.search(/\napp\.(post|get|patch|put|delete)\(/);
  return next === -1 ? rest : rest.slice(0, next);
};

describe("an account that is ended or must change its password loses its AI connections first", () => {
  test.each([
    ['app.patch("/:id", ', /status === "disabled"\) \{\s*await revokeUserTokens\(c\.env\.DB, id\);\s*await bustUserSessions/],
    ['app.delete("/:id", ', /await revokeUserTokens\(c\.env\.DB, id\);\s*await bustUserSessions/],
    ['app.post("/:id/require-password-change"', /await revokeUserTokens\(c\.env\.DB, id\);\s*await bustUserSessions/],
  ])("%s", (head, wanted) => {
    expect(handler(head)).toMatch(wanted);
  });
});

describe("an invitation link is never stored or listed in readable form", () => {
  test("no handler reads the stored value back", () => {
    expect(usersRoute).not.toMatch(/token: invitations\.token/);
  });
  test("both writes store the hash", () => {
    expect(handler('app.post("/invite"')).toContain("token: await storedTokenKey(token)");
    expect(linksRoute).toMatch(/update\(invitations\)\.set\(\{ token: await storedTokenKey\(token\) \}\)/);
  });
  test("a new link needs users.manage", () => {
    expect(linksRoute).toContain('app.post("/invitations/:id/link", requirePermission("users.manage")');
  });
});
