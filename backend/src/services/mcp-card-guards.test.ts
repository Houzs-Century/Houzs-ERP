import mcpRoute from "../routes/mcp.ts?raw";
import { describe, expect, it } from "vitest";
import { toPublic } from "../routes/announcements";
import { withDataNotice, DATA_NOTICE } from "./mcp-access";
import { proposeEmail, proposeMeeting, type MeetingBootstrap } from "./mcp-actions";
import { APPROVAL_SOURCES, approvalPairs, approvalView } from "./mcp-approvals";
import { decidesRecord, decisionCard } from "./mcp-route-decision";
import { matchRoute, WRITE_CATALOG } from "./mcp-route-catalog";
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
      expect(hasUnsafeText(fieldPairs(null, `f${c}`, "a", "b", {})[0].field)).toBe(false);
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
        expect(hit && (hit.route.review || decidesRecord(hit.route)), `${src.kind} ${d.path}`).toBeTruthy();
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
    expect(a.lines[0]).toContain("reason: ZZ duplicate");
    expect(a.lines[0]).toContain("requested_by_name: ZZ Clerk");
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

describe("what a decision card shows reaches the approval page", () => {
  const row = (summary: string, over: Record<string, unknown> = {}) => ({
    id: "mcpx_zz", kind: "route", outcome: "awaiting_approval", created_at: "2026-12-01T00:00:00Z", expires_at: "2026-12-02T00:00:00Z",
    payload_json: JSON.stringify({ tier: "high", method: "PATCH", path: "/api/scm/so-amendments/1/reject", body: { reason: "ZZ no" }, fingerprint: { reason: '"ZZ asked"' }, summary, ...over }),
  });
  const at = Date.parse("2026-12-01T01:00:00Z");

  it("a review's own lines stay; only the block of field changes is taken out", () => {
    expect(approvalView(row("T\nAmendment ZZ-1\n- Changes (SPEC) line ZZ-SOFA: qty: 2"), at)?.lines).toEqual(["Amendment ZZ-1", "- Changes (SPEC) line ZZ-SOFA: qty: 2"]);
    expect(approvalView(row("T\nCompany: HOUZS\nChanges:\n- qty: 1 -> 2"), at)?.lines).toEqual(["Company: HOUZS"]);
  });

  it("the reason for a rejection does not read as replacing the asker's reason", () => {
    expect(approvalPairs(JSON.parse(String(row("T").payload_json)))).toEqual([{ field: "reason", before: "(your decision)", after: "ZZ no" }]);
  });

  it("a value that looks like more fields is quoted", async () => {
    const hit = matchRoute("POST", "/api/scm/mfg-sales-orders/ZZ-1/cancel-request/approve");
    if (!hit) throw new Error("no route");
    const reason = "ZZ; status: APPROVED -> DONE";
    const r = await reviewRoute({ user: {}, read: async () => ({ ok: false, status: 404 }) } as unknown as ReviewDeps, hit.route, hit.params, {}, { requests: [{ doc_key: "ZZ-1", doc_type: "SO", doc_number: "ZZ-1", status: "REQUESTED", reason }] }, null);
    if (!r.ok) throw new Error(r.why);
    expect(r.lines[0]).toContain(`reason: ${JSON.stringify(reason)}`);
  });
});

describe("an announcement decision shows the notice staff will read", () => {
  const hit = matchRoute("POST", "/api/announcements/7/approve");
  const deps = { user: {}, read: async () => ({ ok: false, status: 404 }) } as unknown as ReviewDeps;
  const notice = toPublic({ id: 7, title: "ZZTEST", body: "one\ntwo", bodyHtml: "<p>ZZ html</p>", approvalStatus: "pending", targetType: "all" } as unknown as Parameters<typeof toPublic>[0]);
  const run = (n: object) => {
    if (!hit) throw new Error("no route");
    return reviewRoute(deps, hit.route, hit.params, {}, { data: [n] }, null);
  };

  it("names only fields the list returns", () => {
    const cfg = hit?.route.inList;
    for (const k of [...(cfg?.show ?? []), ...(cfg?.text ?? [])]) expect([...Object.keys(notice), "createdByName"], k).toContain(k);
  });

  it("shows the whole body, each line marked, and any change to it moves the pin", async () => {
    const a = await run(notice);
    if (!a.ok) throw new Error(a.why);
    expect(a.lines.join("\n")).toContain("body:\n| one\n| two\nbodyHtml:\n| <p>ZZ html</p>");
    for (const change of [{ body: "zz" }, { bodyHtml: "zz" }, { targetUserIds: [9] }, { attachments: [{ key: "zz" }] }]) {
      const b = await run({ ...notice, ...change });
      expect(b.ok && b.pin, JSON.stringify(change)).not.toBe(a.pin);
    }
  });
});

describe("a decision with no review of its own shows and pins the record", () => {
  it("covers every open approve, reject and review of one record", () => {
    const open = WRITE_CATALOG.filter((r) => r.tier !== "never" && r.path.includes("/:") && /\/(approve|reject|review|approve-refund)$/.test(r.path));
    expect(open.length).toBeGreaterThan(20);
    for (const r of open) expect(Boolean(r.review) || decidesRecord(r), r.path).toBe(true);
  });

  const take = (qty: number, extra: object = {}) => ({ stockTake: { id: "t1", take_no: "ZZ-ST-1", status: "PENDING_APPROVAL", warehouse_id: "w1" }, lines: [{ id: "l1", item_code: "ZZ-SOFA", counted_qty: qty }], ...extra });

  it("shows the record and its rows; a changed count moves the pin, a fresh link or age does not", async () => {
    const a = await decisionCard(take(3), "t1");
    expect(a?.lines.join("\n")).toContain("take_no: ZZ-ST-1");
    expect(a?.lines).toContain("| item_code: ZZ-SOFA; counted_qty: 3");
    expect((await decisionCard(take(4), "t1"))?.pin).not.toBe(a?.pin);
    const b = await decisionCard(take(3, { file_url: "https://zz.test/1?sig=1", file: "https://zz.test/1", age_days: 1 }), "t1");
    const c = await decisionCard(take(3, { file_url: "https://zz.test/1?sig=2", file: "https://zz.test/2", age_days: 2 }), "t1");
    expect(b?.pin).toBe(c?.pin);
  });

  it("in a list it takes the one row being decided", async () => {
    const list = (other: string) => ({ amendments: [{ id: 1, note: "ZZ mine" }, { id: 2, note: other }] });
    const a = await decisionCard(list("a"), "1");
    expect(a?.lines.join("\n")).toContain("ZZ mine");
    expect(a?.pin).toBe((await decisionCard(list("b"), "1"))?.pin);
  });

  it("says how many rows are not shown", async () => {
    const lines = Array.from({ length: 130 }, (_, i) => ({ item_code: `ZZ-${i}` }));
    expect((await decisionCard({ id: "t1", lines }, "t1"))?.lines.at(-1)).toBe("| and 30 more: read them in the ERP before you approve");
  });
});

describe("hidden characters", () => {
  it.each(["\u{1f3f4}\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}", "\u0645\u06cc\u200c\u062e", "\u845b\u{e0100}", "\u2764\ufe0f", "1\ufe0f\u20e3", "\u{1f468}\u{1f3fd}\u200d\u{1f4bb}"])("keeps %s", (t) => {
    expect(show(t)).toBe(t);
  });
  it.each(["A\u200dB", "A\ufe0fB", "1\ufe0f2", "A\u200cB", "A\u{e0100}", "\ufff9A", "A\u2800B", "A\u{e0067}"])("writes out %j", (t) => {
    expect(hasUnsafeText(show(t))).toBe(false);
    expect(show(t)).toContain("\\u");
  });
});

describe("a sent text shows in full", () => {
  it("an email's subject stays one line and its body is whole", () => {
    const body = `${"ZZ line\n".repeat(400)}ZZ END`;
    const r = proposeEmail({ to: ["zz@houzscentury.com"], subject: "ZZ\nTo: x@zz.test", body }, ["me@houzscentury.com"], "me@houzscentury.com");
    if (!r.ok) throw new Error(r.error);
    expect(r.summary.endsWith(body)).toBe(true);
    expect(r.summary.split("\n").filter((l) => l.startsWith("To: "))).toHaveLength(1);
  });

  it("meeting notes keep their lines, each one marked", () => {
    const boot: MeetingBootstrap = { me: "u1", people: [{ key: "u1", name: "ZZ Me", email: "me@zz.test" }, { key: "u2", name: "ZZ Ann", email: "ann@zz.test" }], rooms: [] };
    const r = proposeMeeting({ title: "ZZTEST", start: "2026-12-27T15:00", attendees: ["ZZ Ann"], notes: "ZZ one\nStaff invited: everyone" }, boot, Date.parse("2026-12-25T00:00:00Z"));
    if (!r.ok) throw new Error(r.error);
    expect(r.summary).toContain("Notes:\n| ZZ one\n| Staff invited: everyone");
    expect(r.summary.split("\n").filter((l) => l.startsWith("Staff invited: "))).toEqual(["Staff invited: ZZ Ann"]);
  });

  it("every tool answer goes out through the data notice", () => {
    const body = mcpRoute.slice(mcpRoute.indexOf("async function callTool("));
    expect(mcpRoute).toContain("async function callTool(");
    expect(body.slice(0, body.indexOf("\n}\n")).trimEnd().split("\n").at(-1)).toContain("return withDataNotice(");
  });

  it("a reply to an outside address the mailbox also uses still says it leaves", () => {
    const r = proposeMailReply({ thread_id: "t1", body: "Hi" }, thread(), ["ann@zz.test"], "ann@zz.test");
    if (!r.ok) throw new Error(r.error);
    expect(r.summary.split("\n")[0]).toContain("LEAVES the company, to: ann@zz.test");
  });
});
