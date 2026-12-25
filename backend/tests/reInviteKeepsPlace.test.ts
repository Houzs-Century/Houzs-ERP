import { describe, expect, test } from "vitest";

const sources = import.meta.glob("../src/routes/users.ts", { query: "?raw", import: "default", eager: true }) as Record<string, string>;
const usersRoute = Object.values(sources)[0] ?? "";

function inviteSource(): string {
  const start = usersRoute.indexOf('app.post("/invite"');
  expect(start).toBeGreaterThan(-1);
  const rest = usersRoute.slice(start + 1);
  const next = rest.search(/\napp\.(post|get|patch|put|delete)\(/);
  return next === -1 ? rest : rest.slice(0, next);
}

describe("inviting someone again keeps the place they already had", () => {
  test.each(["department_id", "position_id", "manager_id"])("%s left out of the form is kept, and only a null clears it", (field) => {
    expect(inviteSource()).toContain(`body.${field} === undefined ? current?.${field} ?? null : body.${field}`);
  });

  test("the person is read before their place is decided, and a kept position from another department is dropped, not refused", () => {
    const src = inviteSource();
    expect(src.indexOf("const current = existing.at(0)")).toBeLessThan(src.indexOf("let departmentId ="));
    expect(src).toMatch(/if \(!fits && body\.position_id !== undefined\) \{\s*return c\.json\(/);
    expect(src).toMatch(/\} else \{\s*positionId = null;\s*\}/);
  });
});
