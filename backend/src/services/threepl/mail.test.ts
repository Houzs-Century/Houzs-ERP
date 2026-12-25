import { describe, expect, it } from "vitest";
import { sendThreeplLink, threeplMailHtml, type ThreeplMailDeps } from "./mail";
import { passwordProblem } from "./credentials";
import type { Env } from "../../types";

const env = {} as Env;
const deps = (on: boolean, sent: Array<{ to: string; html: string }>): ThreeplMailDeps => ({
  mailOn: async () => on,
  companyName: async () => "Houzs Century",
  pageUrl: async (_e, _c, path) => `https://erp.houzscentury.com${path}`,
  send: async (_e, to, _s, html) => { sent.push({ to, html }); return { status: "sent" }; },
});

describe("3PL emails", () => {
  it("sends the set-password link on the company's own /3pl address", async () => {
    const sent: Array<{ to: string; html: string }> = [];
    const out = await sendThreeplLink(env, { to: "a@b.com", name: "Lim", threeplName: "NE", companyId: 1, token: "tok", kind: "invite", hours: 72 }, deps(true, sent));
    expect(out).toEqual({ status: "sent" });
    expect(sent[0]!.html).toContain("https://erp.houzscentury.com/3pl/setup#t=tok");
    expect(sent[0]!.html).not.toMatch(/supplier/i);
  });

  it("sends nothing while 3PL emails are switched off", async () => {
    const sent: Array<{ to: string; html: string }> = [];
    const out = await sendThreeplLink(env, { to: "a@b.com", name: "Lim", threeplName: "NE", companyId: 1, token: "tok", kind: "reset", hours: 1 }, deps(false, sent));
    expect(out.status).toBe("not_sent");
    expect(sent).toHaveLength(0);
  });

  it("escapes names in the message", () => {
    const m = threeplMailHtml({ name: "<b>x</b>", threeplName: "A&B", companyName: "H", url: "https://x/3pl/setup#t=1", kind: "invite", hours: 72 });
    expect(m.html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(m.html).toContain("A&amp;B");
  });

  it("refuses short and trivial passwords", () => {
    expect(passwordProblem("short", "a@b.com")).toMatch(/at least/);
    expect(passwordProblem("aaaaaaaaaaaa", "a@b.com")).toMatch(/more than one/);
    expect(passwordProblem("a@b.com", "a@b.com")).toMatch(/at least|email/);
    expect(passwordProblem("a long good passphrase", "a@b.com")).toBeNull();
  });
});
