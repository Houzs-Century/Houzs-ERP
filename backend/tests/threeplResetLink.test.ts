import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

let hasPassword = true;
const sent: string[] = [];

vi.mock("../src/scm/middleware/auth", () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock("../src/services/threepl/db", () => ({ dbFor: () => ({}) }));
vi.mock("../src/services/threepl/logins", () => ({
  threeplHead: async () => ({ id: "h", name: "ZZ Haulage", companyId: 1, active: true }),
  newLink: async () => ({ ok: true, person: { id: 7, name: "ZZ", email: "zz@a.test", status: "active", hasPassword, lastLoginAt: null }, link: { token: "t".repeat(32), expiresAt: "2099-01-01T00:00:00Z" } }),
  invitePerson: async () => ({ ok: false, status: 409, error: "no" }),
  listPeople: async () => [],
  setPersonStatus: async () => ({ ok: false, status: 409, error: "no" }),
}));
vi.mock("../src/services/threepl/mail", () => ({
  sendThreeplLink: async (_env: unknown, m: { kind: string }) => (sent.push(m.kind), { status: "sent" }),
  threeplSetupUrl: async () => "https://erp.test/3pl/set?token=x",
}));

const { threeplLogins } = await import("../src/scm/routes/threepl-logins");
const press = async () => {
  const app = new Hono();
  app.route("/t", threeplLogins as unknown as Hono);
  return (await app.request("/t/h/people/7/link", { method: "POST", body: "{}" }, {})).json() as Promise<Record<string, unknown>>;
};

describe("a new link for a partner login", () => {
  it("is handed back while the person has no password yet", async () => {
    hasPassword = false;
    expect((await press()).setupUrl).toBe("https://erp.test/3pl/set?token=x");
  });

  it("goes to their email only once they have one", async () => {
    hasPassword = true;
    const out = await press();
    expect(out.setupUrl).toBeUndefined();
    expect(out.mailed).toBe(true);
    expect(sent.at(-1)).toBe("reset");
  });
});
