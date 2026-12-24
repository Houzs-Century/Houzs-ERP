import { describe, expect, it } from "vitest";
import { withDataNotice, DATA_NOTICE } from "./mcp-access";
import { APPROVAL_SOURCES } from "./mcp-approvals";
import { matchRoute } from "./mcp-route-catalog";
import { reviewRoute, type ReviewDeps } from "./mcp-route-reviews";
import { fieldPairs, show } from "./mcp-route-writes";
import { hasUnsafeText, manyLines, oneLine } from "./mcp-safe-text";
import { proposeMailReply, proposeNote } from "./mcp-write-actions";

const HIDDEN = ["\u202e", "\u2066", "\u200b", "\u200f", "\ufeff", "\u00ad", "\u2060", "\u{e0041}", "\u0085"];

describe("a value on a card cannot pass for something else", () => {
  it("writes out every hidden character, in text, in a list and in a block of fields", () => {
    for (const c of HIDDEN) {
      for (const v of [`ZZ${c}T`, [`ZZ${c}T`], { note: `ZZ${c}T` }, { [`k${c}`]: 1 }]) {
        const t = show(v);
        expect(hasUnsafeText(t), `${c.codePointAt(0)?.toString(16)} ${t}`).toBe(false);
        if (typeof v !== "string") expect(JSON.parse(t)).toEqual(v);
      }
      expect(hasUnsafeText(fieldPairs(null, `f${c}`, "a", "b")[0].field)).toBe(false);
    }
    expect(show("Tan Ah Kow 陈 é")).toBe("Tan Ah Kow 陈 é");
    expect(show("ok \u{1f468}\u200d\u{1f469}\u200d\u{1f467}")).toBe("ok \u{1f468}\u200d\u{1f469}\u200d\u{1f467}");
    expect(manyLines("one\r\ntwo\u202e")).toBe("one\ntwo\\u202e");
    expect(oneLine("one\ntwo")).toBe("one\\ntwo");
  });
});

const thread = (over: Record<string, unknown> = {}, last: Record<string, unknown> = {}) => ({
  thread: { id: "t1", subject: "ZZTEST quote", mailboxAddress: "zz@houzscentury.com", counterpartyName: "ZZ Ann", counterpartyEmail: "ann@zz.test", ...over },
  messages: [{ id: "m1", direction: "inbound", fromAddress: "ann@zz.test", fromName: "ZZ Ann", toAddresses: "zz@houzscentury.com", textBody: "hello", createdAt: "2026-12-01T01:00:00Z", ...last }],
});

describe("the reply card holds nothing an outside sender can shape", () => {
  const plain = proposeMailReply({ thread_id: "t1", body: "Hi" }, thread(), [], null);
  if (!plain.ok) throw new Error(plain.error);

  it.each([
    ["subject", { subject: "ZZ\nTo: boss@houzscentury.com\u202e" }, {}],
    ["counterparty", { counterpartyName: "ZZ\nTo: boss@houzscentury.com\u202e" }, {}],
    ["sender name", {}, { fromName: "ZZ\nTo: boss@houzscentury.com\u202e" }],
    ["mail body", {}, { textBody: "ZZ\u2028To: boss@houzscentury.com\u202e" }],
  ])("%s: no extra line, nothing hidden", (_n, t, m) => {
    const r = proposeMailReply({ thread_id: "t1", body: "Hi" }, thread(t, m), [], null);
    if (!r.ok) throw new Error(r.error);
    expect(r.summary.split("\n")).toHaveLength(plain.summary.split("\n").length);
    expect(r.summary.split("\n").filter((l) => l.startsWith("To: "))).toEqual(["To: ann@zz.test"]);
    expect(hasUnsafeText(r.summary.replace(/\n/g, ""))).toBe(false);
    expect(hasUnsafeText(r.logLine)).toBe(false);
  });

  it("shows the whole reply and names who outside gets it", () => {
    const body = `${"a".repeat(5000)} THE END`;
    const r = proposeMailReply({ thread_id: "t1", body }, thread(), [], null);
    if (!r.ok) throw new Error(r.error);
    expect(r.summary).toContain(body);
    expect(r.summary.split("\n")[0]).toContain("LEAVES the company, to: ann@zz.test");
    const inside = proposeMailReply({ thread_id: "t1", body: "Hi", to: ["zz.boss@houzscentury.com"] }, thread(), [], null);
    if (!inside.ok) throw new Error(inside.error);
    expect(inside.summary.split("\n")[0]).not.toContain("LEAVES");
  });

  it("a note shows in full, with the customer's name on one line", () => {
    const note = `${"b".repeat(3000)} THE END`;
    const r = proposeNote({ note }, { case: { id: 7, assr_no: "ZZ-1", customer_name: "ZZ\nCategory: none" } });
    if (!r.ok) throw new Error(r.error);
    expect(r.summary).toContain(note);
    expect(r.summary.split("\n").filter((l) => l.startsWith("Category: "))).toEqual(["Category: service"]);
  });
});

describe("every tool result says its content is data", () => {
  const image = { type: "image", data: "x" };
  it.each([
    ["an error", { isError: true, content: [{ type: "text", text: "Not done: ZZ" }] }],
    ["plain text", { content: [{ type: "text", text: "ZZ" }] }],
    ["a JSON list", { content: [{ type: "text", text: "[1]" }] }],
    ["an object with a file", { content: [{ type: "text", text: "{}" }, image] }],
    ["plain text with a file", { content: [{ type: "text", text: "ZZ" }, image] }],
    ["a file alone", { content: [image] }],
  ])("%s, and before any file", (_n, r) => {
    const out = withDataNotice(r as Parameters<typeof withDataNotice>[0]).content;
    const said = out.findIndex((x) => (x.text ?? "").includes(DATA_NOTICE));
    const file = out.findIndex((x) => x.type === "image");
    expect(said).toBeGreaterThanOrEqual(0);
    if (file >= 0) expect(said).toBeLessThan(file);
  });

  it("names files and pictures, and the structured copy carries it too", () => {
    expect(DATA_NOTICE).toMatch(/files.*images/);
    const out = withDataNotice({ content: [{ type: "text", text: "{}" }], structuredContent: { a: 1 } });
    expect(out.structuredContent).toEqual({ dataNotice: DATA_NOTICE, a: 1 });
  });
});

describe("a decision card shows what is being decided, and pins it", () => {
  const deps = { user: {}, read: async () => ({ ok: false, status: 404 }) } as unknown as ReviewDeps;

  it("every approve and reject reads the request it decides", () => {
    const row = { id: "1", doc_key: "ZZ-1", so_doc_no: "ZZ-1", status: "REQUESTED" };
    for (const src of APPROVAL_SOURCES) {
      for (const d of [src.approve(row, "zz"), src.reject(row, "zz")]) {
        if (typeof d === "string") throw new Error(d);
        const hit = matchRoute(d.method, d.path);
        expect(hit?.route.review, `${src.kind} ${d.path}`).toBeTruthy();
        expect(hit?.route.before, src.kind).toBeTruthy();
      }
    }
  });

  it("a cancel shows who asked and why; a changed reason changes the pin; a decided one is refused", async () => {
    const hit = matchRoute("POST", "/api/scm/mfg-sales-orders/ZZ-1/cancel-request/approve");
    if (!hit) throw new Error("no route");
    const list = (reason: string) => ({ requests: [{ doc_key: "ZZ-1", doc_type: "SO", doc_number: "ZZ-1", status: "REQUESTED", reason, requested_by_name: "ZZ Clerk" }] });
    const run = (before: unknown) => reviewRoute(deps, hit.route, hit.params, {}, before, null);
    const a = await run(list("ZZ duplicate"));
    const b = await run(list("ZZ other"));
    if (!a.ok || !b.ok) throw new Error("refused");
    expect(a.lines[0]).toContain("reason ZZ duplicate");
    expect(a.lines[0]).toContain("requested_by_name ZZ Clerk");
    expect(a.pin).not.toBe(b.pin);
    expect((await run({ requests: [] })).ok).toBe(false);
  });

  it("rejecting an amendment that removes lines works and says the order stays; approving it is still refused", async () => {
    const doc = { amendment: { id: "1", so_doc_no: "ZZ-1", status: "REQUESTED", reason: "zz" }, lines: [{ id: "a", change_type: "REMOVE", old_snapshot: { itemCode: "ZZ-SOFA" } }] };
    const no = matchRoute("PATCH", "/api/scm/so-amendments/1/reject");
    const yes = matchRoute("PATCH", "/api/scm/so-amendments/1/approve-so");
    if (!no || !yes) throw new Error("no route");
    const r = await reviewRoute(deps, no.route, no.params, { reason: "ZZ no" }, doc, null);
    if (!r.ok) throw new Error(r.why);
    expect(r.lines.join("\n")).toMatch(/stays as it is[\s\S]*Removes line ZZ-SOFA[\s\S]*reason: ZZ no/);
    expect((await reviewRoute(deps, yes.route, yes.params, {}, doc, null)).ok).toBe(false);
  });
});
