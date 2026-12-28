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
    ['app.patch("/:id", ', /if \(body\.password \|\| body\.status === "disabled" \|\| reEnabled\) await revokeUserTokens\(c\.env\.DB, id\)/],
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
  test("Copy Link and Resend check the actor holds the invited member's companies before a link is made", () => {
    for (const h of [handler('app.post(\n  "/invitations/:id/resend"'), linksRoute.slice(linksRoute.indexOf('app.post("/invitations/:id/link"'))]) {
      const gate = h.search(/const gate = await invitedWithinActorCompanies\(c, inv\.email\);\s*if \(!gate\.ok\) return c\.json\(gate\.body, 403\);/);
      expect(gate).toBeGreaterThan(-1);
      expect(gate).toBeLessThan(h.indexOf("newInviteToken(db"));
    }
  });
  test("a password set by an admin needs the same", () => {
    const h = handler('app.patch("/:id", ');
    expect(h.indexOf("targetWithinActorCompanies(c, id)")).toBeGreaterThan(-1);
    expect(h.indexOf("targetWithinActorCompanies(c, id)")).toBeLessThan(h.indexOf("set.password_hash ="));
  });
  test("a PIN set with the invitation cannot be an easy one", () => {
    expect(handler('app.post("/invite"')).toContain("fieldPinProblem(posPin)");
  });
});
