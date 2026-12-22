import { describe, expect, test } from "vitest";

const sources = import.meta.glob("../src/routes/users.ts", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const usersRoute = Object.values(sources)[0] ?? "";

function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function handlerSource(registration: string): string {
  const start = usersRoute.indexOf(registration);
  expect(start, `${registration} not found — did the route move?`).toBeGreaterThan(-1);
  const rest = usersRoute.slice(start + 1);
  const next = rest.search(/\napp\.(post|get|patch|put|delete)\(/);
  return stripComments(next === -1 ? rest : rest.slice(0, next));
}

describe("the admin staff invite reports a failed send to the admin", () => {
  test("POST /invite returns email_sent and email_status from the send result", () => {
    const body = handlerSource('app.post("/invite"');
    expect(body).toContain('email_sent: sendResult.status === "sent"');
    expect(body).toContain("email_status: sendResult.status");
  });

  test("resending an invite returns the same two fields", () => {
    const body = handlerSource('"/invitations/:id/resend"');
    expect(body).toContain('email_sent: sendResult.status === "sent"');
    expect(body).toContain("email_status: sendResult.status");
  });
});
