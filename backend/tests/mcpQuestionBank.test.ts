import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { labelInFrontend } from "../scripts/lib/frontend-honesty.mjs";
import { MCP_TOOLS } from "../src/routes/mcp";
import type { AuthUser } from "../src/services/auth";
import { runHowtoTool, withTheAI } from "../src/services/mcp-howto";
import { ONBOARDING } from "../src/services/mcp-howto-onboarding";
import { matchRoute, routeWritable } from "../src/services/mcp-route-catalog";
import { runScreenTool } from "../src/services/mcp-screen";
import { redactQuestion } from "../src/services/mcp-wrong-answer";

type Q = { id: string; role: string; kind: "look" | "change" | "undo" | "help"; tool: string; args: Record<string, unknown>; ask: Record<"zh" | "ms" | "en" | "mix", string>; top?: string; page?: string };
type Schema = { type?: string; enum?: string[]; properties?: Record<string, Schema>; required?: string[] };
const BANK = readFileSync(resolve(__dirname, "../mcp/golden/questions.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Q);
const user = { id: 9, permissions: ["*"], permissions_set: new Set(["*"]), page_access: {} } as unknown as AuthUser;
const ctx = { user, origin: "https://zztest.invalid" };
const ASKED_AS: Record<string, string> = { how_to: "question", where_is: "thing", explain_error: "text", glossary: "term" };
const asked = BANK.flatMap((q) => Object.entries(q.ask).map(([lang, text]) => ({ q, lang, text })));

describe("the question bank: how each role asks, in Chinese, Malay, English and mixed", () => {
  it("holds 62 questions asked four ways, with no name, phone, email or amount", () => {
    expect(BANK).toHaveLength(62);
    expect(new Set(BANK.map((q) => q.id)).size).toBe(62);
    expect(new Set(asked.map((a) => a.text)).size).toBe(248);
    for (const a of asked) expect(redactQuestion(a.text).replace(/\[n\]/g, "000000").replace("[number]", "0000-000"), a.q.id).toBe(a.text.normalize("NFKC").replace(/00000\d/g, "000000"));
    const roles = new Set(BANK.map((q) => q.role));
    expect([...roles].sort()).toEqual(["after-sales", "everyone", "finance", "logistics", "outlet-sales", "purchasing", "warehouse"]);
  });

  it.each(BANK.map((q) => [q.id, q] as const))("%s: its tool exists and takes these parameters", (_id, q) => {
    const tool = MCP_TOOLS.find((t) => t.name === q.tool);
    const schema = tool?.inputSchema as Schema | undefined;
    const args = { ...q.args, ...(q.tool in ASKED_AS && !(ASKED_AS[q.tool] in q.args) ? { [ASKED_AS[q.tool]]: q.ask.en } : {}) };
    for (const need of schema?.required ?? []) expect(Object.keys(args), need).toContain(need);
    for (const [k, v] of Object.entries(args)) {
      const p = schema?.properties?.[k];
      expect(p, `${q.tool} takes ${k}`).toBeDefined();
      if (p?.enum) expect(p.enum).toContain(v);
    }
    for (const step of (q.args.changes as Record<string, unknown>[] | undefined) ?? (q.tool === "propose_change" ? [q.args] : [])) {
      const [method, path, body] = [String(step.method), String(step.path), step.body as Record<string, unknown>];
      expect(routeWritable(method, path), path).toBe(true);
      for (const k of Object.keys(body)) expect(matchRoute(method, path)?.route.body, `${path} takes ${k}`).toContain(k);
    }
  });

  it.each(asked.filter((a) => a.q.top ?? a.q.page ?? (a.q.tool === "explain_error" || a.q.tool === "glossary")).map((a) => [`${a.q.id} (${a.lang})`, a] as const))("%s really gets its answer", (_id, a) => {
    const args = { ...(a.q.tool in ASKED_AS ? { [ASKED_AS[a.q.tool]]: a.text } : {}), ...a.q.args };
    const out = (a.q.tool === "where_is" ? runScreenTool : runHowtoTool)(ctx, a.q.tool, args);
    const said = JSON.parse(out.result.content[0].text as string) as { matched?: boolean; guides?: { id: string }[]; places?: { link: string }[] };
    expect(said.matched, a.text).not.toBe(false);
    if (a.q.top) expect(said.guides?.[0]?.id, a.text).toBe(a.q.top);
    if (a.q.page) expect(said.places?.[0]?.link, a.text).toContain(a.q.page);
  });
});

describe("words that share SO, DO, PO or price do not pull in the wrong guide", () => {
  it.each([
    ["convert SO to DO", "do-create"], ["SO 转 DO", "do-create"], ["convert SO to invoice", "si-create"], ["怎么开 SO 的发票", "si-create"], ["怎么开 SO 的收据", "receipt-record"],
    ["macam mana buat SO", "so-create"], ["macam mana buat PO", "po-create"], ["macam mana buat PO dari SO", "po-from-so"], ["convert SO to PO", "po-from-so"], ["batal SO", "so-cancel"],
    ["what deliveries are due today", "delivery-planning"], ["change price after GRN", "pi-create"], ["how do I change the price on a PO", "po-create"], ["how do I change the price on a sales order", "so-edit"],
  ])("%s", (question, guide) => {
    const said = JSON.parse(runHowtoTool(ctx, "how_to", { question }).result.content[0].text as string) as { guides: { id: string }[] };
    expect(said.guides[0].id).toBe(guide);
  });

  it("undo alone is not taken for the AI's own undo", () => {
    const said = JSON.parse(runScreenTool(ctx, "where_is", { thing: "undo" }).result.content[0].text as string) as { places: { link: string }[] };
    expect(said.places[0].link).not.toContain("/ai-connector");
    expect(said.places.some((p) => p.link.includes("/ai-connector"))).toBe(true);
  });
});

describe("the first day with the AI, for a new person in each role", () => {
  it("every role has its own questions, and each is a question the bank checks", () => {
    const roles = ONBOARDING.map((o) => o.role);
    expect(roles).toContain("logistics");
    for (const role of roles) {
      const { tryAsking, basics } = withTheAI(role);
      expect(tryAsking.length, role).toBeGreaterThanOrEqual(3);
      for (const t of tryAsking) expect(BANK.some((q) => q.ask.zh === t.zh && q.ask.en === t.en && q.ask.ms === t.ms), t.en).toBe(true);
      expect(basics.map((b) => b.id)).toEqual(["lookUp", "change", "card", "approve", "refused", "notKnown", "undo", "wrongAnswer", "practice"]);
      expect(JSON.stringify(basics)).not.toContain("{system}");
    }
  });

  it("names only buttons and tabs the AI Connector page has", () => {
    const SAID: Record<string, string[]> = { approve: ["AI Connector", "Approvals", "Approve"], undo: ["AI Connector", "Approvals", "Undo", "AI changes (last 30 days)"] };
    for (const [id, labels] of Object.entries(SAID)) {
      const basic = withTheAI("admin").basics.find((b) => b.id === id);
      for (const label of labels) {
        expect(labelInFrontend(label), label).toBe(true);
        for (const lang of ["zh", "en", "ms"] as const) expect(basic?.[lang].split(label).length, `${id} ${label} ${lang}`).toBeGreaterThan(1);
      }
    }
  });

  it("says that Undo still needs Approve, that a waiting change expires, and that many at once may go through in part", () => {
    const basics = withTheAI("admin").basics;
    const said = (id: string) => basics.find((b) => b.id === id);
    for (const lang of ["zh", "en", "ms"] as const) {
      expect(said("undo")?.[lang]).toMatch(/Undo[\s\S]*Approve/);
      for (const id of ["undo", "approve"]) expect(said(id)?.[lang], id).toContain("24");
    }
    expect(said("refused")?.en).toContain("some may go through and some not");
  });

  it("the onboarding tool gives it", () => {
    const out = runHowtoTool(ctx, "onboarding", { role: "logistics" });
    expect(out.result.content[0].text).toContain("firstDayWithTheAI");
  });
});
