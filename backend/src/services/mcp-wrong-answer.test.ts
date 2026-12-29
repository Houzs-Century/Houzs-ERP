/* eslint-disable @typescript-eslint/no-explicit-any -- the fake hub hands back parsed JSON bodies */
import { describe, expect, it } from "vitest";
import * as W from "./mcp-wrong-answer";
import { hubConfigFor, MCP_TOOLS, MCP_INSTRUCTIONS, reporterCompany } from "../routes/mcp";
import { runHowtoTool } from "./mcp-howto";
import type { AuthUser } from "./auth";
import type { Env } from "../types";

let n = 0;
function assert(cond: unknown, msg: string): void {
  n++;
  expect(cond, msg).toBeTruthy();
}

describe("report_wrong_answer (owner 2026-12-16, phase 2 track W)", () => {
  it("files one hub ticket with the right fields, headers and key; limits, redaction, no leaks", async () => {
    const HUB_KEY = "hub_HC_" + "s3cr3tKEYs3cr3tKEYs3cr3tKEY";
    const NOW = new Date("2026-12-16T03:00:00Z");
    const reporter: W.Reporter = { id: "990001", reporterId: "990001", name: "ZZTEST Agent", email: "zztest.agent@example.test", company: "ZZTESTCO", department: "Service" };
    type HubCall = { url: string; init: RequestInit & { headers: Record<string, string> }; body: Record<string, any> };
    type Answer = Error | { status: number; body: unknown };
    const fakeHub = (answer: (k: number) => Answer = () => ({ status: 201, body: { code: "HC-0042", status: "open" } })) => {
      const calls: HubCall[] = [];
      const fetch = (async (url: string, init: RequestInit & { headers: Record<string, string> }) => {
        calls.push({ url: String(url), init, body: JSON.parse(String(init.body)) });
        const ans = answer(calls.length);
        if (ans instanceof Error) throw ans;
        return new Response(JSON.stringify(ans.body), { status: ans.status, headers: { "content-type": "application/json" } });
      }) as unknown as typeof globalThis.fetch;
      return { calls, fetch };
    };
    const fakeStore = (recent = 0) => {
      const rows: W.FeedbackRow[] = [];
      return {
        rows,
        async countRecent(staffId: string) {
          return recent + rows.filter((r) => r.staffId === staffId).length;
        },
        async findFiled(key: string) {
          const r = rows.find((x) => x.idempotencyKey === key && x.hubTicketCode);
          return r ? { hubTicketCode: r.hubTicketCode as string } : null;
        },
        async insert(row: W.FeedbackRow) {
          rows.push(row);
        },
      };
    };
    let ids = 0;
    const deps = (over: Partial<W.WrongAnswerDeps> = {}): W.WrongAnswerDeps => ({
      reporter,
      hub: { base: "https://hub.example.test/", key: HUB_KEY },
      store: fakeStore(),
      fetch: fakeHub().fetch,
      now: NOW,
      mcpVersion: "1.0.0",
      newId: () => `mcpf_test_${++ids}`,
      metricDefinition: (id: string) => (id === "reply_sla" ? "Minutes from a customer's message to our first reply; the target is 30." : null),
      ...over,
    });
    const ARGS = { question: "What is my reply SLA today? Email me at boss@example.test", mcp_value: "12", staff_value: "35", metric_id: "reply_sla", note: "Dashboard, today" };

    {
      const hub = fakeHub();
      const store = fakeStore();
      const o = await W.reportWrongAnswer(deps({ fetch: hub.fetch, store }), ARGS);
      assert(o.ok && o.status === 200, "a report is filed");
      assert(o.text.includes("HC-0042") && o.structured?.ticket === "HC-0042", "the ticket code is returned");
      assert(hub.calls.length === 1, "one hub call");
      const c = hub.calls[0];
      assert(c.url === "https://hub.example.test/api/v1/sys/tickets", "POST /api/v1/sys/tickets on the hub");
      assert(c.init.method === "POST", "method POST");
      const h = c.init.headers;
      assert(h.Authorization === `Bearer ${HUB_KEY}`, "the system's existing hub key as a Bearer");
      assert(h["X-Reporter-Id"] === reporter.reporterId, "X-Reporter-Id is the person from the session");
      assert(h["X-Person-Name"] === "ZZTEST Agent" && h["X-Person-Email"] === reporter.email && h["X-Person-Company"] === reporter.company, "person name, email and company headers");
      assert(h["Content-Type"] === "application/json", "JSON body");
      const b = c.body;
      assert(b.type === "bug" && b.priority === "medium", "type bug, priority medium (owner defaults)");
      assert(b.source_kind === "mcp_error", "source_kind=mcp_error");
      assert(/^[0-9a-f]{64}$/.test(b.idempotency_key), "idempotency_key is a sha256");
      assert(b.reporter_name === "ZZTEST Agent" && b.title.length <= 200, "reporter_name and a short title");
      for (const k of ["system", "call_id", "mcp_version", "metric_id", "metric_definition", "mcp_value", "staff_value"]) assert(k in b.meta, `meta.${k}`);
      assert(b.meta.system === "HOUZS_ERP" && b.meta.mcp_version === "1.0.0" && b.meta.metric_id === "reply_sla", "meta: system, version, metric");
      assert(b.meta.metric_definition.startsWith("Minutes from"), "meta carries the metric definition");
      assert(b.meta.mcp_value === "12" && b.meta.staff_value === "35", "meta carries both numbers");
      assert(!JSON.stringify(b).includes("boss@example.test"), "an email in the question is scrubbed before it leaves");
      assert(store.rows.length === 1 && store.rows[0].status === "filed" && store.rows[0].hubTicketCode === "HC-0042", "an mcp_feedback row links the ticket");
      assert(String(store.rows[0].kind) === "wrong_number" && store.rows[0].staffId === reporter.id, "feedback row: kind and staff from the session");

      const hub2 = fakeHub();
      await W.reportWrongAnswer(deps({ fetch: hub2.fetch }), { ...ARGS, question: "other", reporter_id: "someone.else@example.test", staff_id: "x" });
      assert(hub2.calls[0].init.headers["X-Reporter-Id"] === reporter.reporterId, "an X-Reporter-Id argument is ignored");

      const hub3 = fakeHub();
      await W.reportWrongAnswer(deps({ fetch: hub3.fetch, reporter: { ...reporter, name: "王小明" } }), ARGS);
      assert(!("X-Person-Name" in hub3.calls[0].init.headers) && hub3.calls[0].body.reporter_name === "王小明", "a Chinese name goes in reporter_name, not a header");
    }

    {
      const sha = async (s: string): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))), (b) => b.toString(16).padStart(2, "0")).join("");
      const q = "What is my reply SLA today?";
      assert((await W.idempotencyKey(q, "p1", NOW)) === (await sha(`what is my reply sla today?|p1|2026-12-16`)), "the key is sha256(question|person|day)");
      assert((await W.idempotencyKey(q, "p1", new Date("2026-12-16T17:00:00Z"))) === (await sha(`what is my reply sla today?|p1|2026-12-17`)), "the day is Malaysia's (UTC+8)");
      assert((await W.idempotencyKey(q, "p1", NOW)) !== (await W.idempotencyKey(q, "p2", NOW)), "another person, another key");

      const hub = fakeHub();
      const store = fakeStore();
      const d = deps({ fetch: hub.fetch, store });
      await W.reportWrongAnswer(d, { ...ARGS, call_id: "mcpl_abc123" });
      assert(hub.calls[0].body.idempotency_key === (await sha(`mcpl_abc123|${reporter.id}|2026-12-16`)), "with call_id the key uses the call id");
      const again = await W.reportWrongAnswer(d, { ...ARGS, call_id: "mcpl_abc123", question: "asked differently" });
      assert(again.ok && again.structured?.duplicate === true && again.text.includes("HC-0042"), "the same report again returns the ticket already filed");
      assert(hub.calls.length === 1 && store.rows.length === 1, "and calls the hub no second time");

      const hub200 = fakeHub(() => ({ status: 200, body: { code: "HC-0042", status: "open" } }));
      const o = await W.reportWrongAnswer(deps({ fetch: hub200.fetch }), ARGS);
      assert(o.ok && o.structured?.duplicate === true, "a hub 200 is the existing ticket");
    }

    {
      const hub = fakeHub();
      const o = await W.reportWrongAnswer(deps({ fetch: hub.fetch, store: fakeStore(20) }), ARGS);
      assert(!o.ok && o.status === 429 && o.text.includes("20"), "the 21st report in 24 hours is refused");
      assert(hub.calls.length === 0, "and never reaches the hub");
      const ok = await W.reportWrongAnswer(deps({ fetch: fakeHub().fetch, store: fakeStore(19) }), ARGS);
      assert(ok.ok, "the 20th is filed");
      expect(W.WRONG_ANSWER.perDay).toBe(20);
    }

    {
      const hub = fakeHub();
      const store = fakeStore();
      const o = await W.reportWrongAnswer(deps({ hub: null, fetch: hub.fetch, store }), ARGS);
      assert(!o.ok && o.status === 501, "not filed without the hub key");
      assert(o.text.includes("IT must set the hub key"), "the answer says IT must set the hub key");
      assert(store.rows.length === 1 && store.rows[0].status === "hub_not_configured", "the attempt is logged in mcp_feedback");
      assert(hub.calls.length === 0, "nothing is sent");
      assert(W.errorClassOf(o.status, o.ok, o.note) === "not_configured", "error_class not_configured");
    }

    {
      for (const answer of [() => new Error("connect ECONNREFUSED"), () => ({ status: 500, body: { error: "boom" } }), () => ({ status: 401, body: { error: "Invalid API key" } })]) {
        const store = fakeStore();
        const o = await W.reportWrongAnswer(deps({ fetch: fakeHub(answer).fetch, store }), ARGS);
        assert(!o.ok && o.status === 502 && store.rows[0].status === "hub_failed", "a hub failure is reported and logged");
        assert(!o.text.includes(HUB_KEY), "the hub key is never in the answer");
      }
      const missing = await W.reportWrongAnswer(deps(), { question: "x", mcp_value: "", staff_value: "3" });
      assert(!missing.ok && missing.status === 400, "both numbers are required");
    }

    {
      const raw =
        "Sales for ali@example.test 0123456789 IC 900101-14-5678 card 4111 1111 1111 1111 acct 1234567890123 passport A12345678 " +
        "token sk-live_abcdefghijklmnop Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig RM 12,345.60 total 98765 on 2026-12-16 hub_HC_zzzzzzzzzzzzzzzzzzzz";
      const r = W.redactQuestion(raw);
      for (const leak of ["ali@example.test", "0123456789", "900101", "4111", "1234567890123", "A12345678", "sk-live", "eyJhbGci", "12,345", "98765", "hub_HC"]) {
        assert(!r.includes(leak), `redactQuestion drops ${leak}`);
      }
      assert(r.includes("Sales for") && r.includes("2026"), "what was asked stays, and the year");
      assert(W.redactQuestion("word ".repeat(200)).length === 300, "at most 300 characters");
      assert(W.questionOf({ query: "Wong 0129998888" }) === "Wong [number]", "questionOf reads search's query");
      assert(W.questionOf({ text: "Not available to your role" }) === "Not available to your role", "and explain_error's text");
      assert(W.questionOf({ id: "conversation:1" }) === "", "no question argument, nothing logged");
      assert(W.scrubValue("RM 1,234,567.89") === "RM 1,234,567.89" && W.scrubValue("4111 1111 1111 1111") === "[number]", "a reported amount stays, a card number does not");
    }

    {
      const warn = console.warn;
      const said: string[] = [];
      console.warn = (...a: unknown[]) => { said.push(a.join(" ")); };
      const o = await W.reportWrongAnswer(deps({ fetch: fakeHub(() => new Error(`refused for ${HUB_KEY}`)).fetch }), { ...ARGS, mcp_value: "77123", staff_value: "88456" });
      console.warn = warn;
      const logged = JSON.stringify({ note: o.note, target: o.target, q: o.questionRedacted, m: o.metricIds });
      for (const leak of [HUB_KEY, "77123", "88456", "boss@example.test"]) assert(!logged.includes(leak), `the call log never holds ${leak.slice(0, 12)}`);
      assert(said.length === 1 && !said.join(" ").includes(HUB_KEY), "the server log line never holds the hub key");
      const ok = await W.reportWrongAnswer(deps(), { ...ARGS, mcp_value: "77123", staff_value: "88456" });
      const logged2 = JSON.stringify({ note: ok.note, target: ok.target, q: ok.questionRedacted, m: ok.metricIds });
      assert(!logged2.includes("77123") && !logged2.includes("88456"), "nor on success");
      assert(ok.metricIds?.[0] === "reply_sla", "metric_ids carries the metric id");
    }

    {
      assert(W.errorClassOf(200, true) === null, "an answer has no error_class");
      assert(W.errorClassOf(429, false) === "rate_limited" && W.errorClassOf(403, false) === "forbidden" && W.errorClassOf(500, false) === "tool_error", "error classes");
      assert(W.errorClassOf(200, true, "no-guide") === "no_guide", "a help miss is no_guide");
      const why = (text: string, note = "", ok = false) => W.noteOrRefusal(note, ok, { type: "text", text });
      assert(why('"start_date" is required.') === '"start_date" is required.', "a refusal without a note keeps its sentence");
      assert(why(JSON.stringify({ refused: "This switch is off." })) === "This switch is off.", "also when it came as data");
      const kept = why('No customer "ZZTEST Ali" with 0123456789, ali@example.test, RM 12,345.60.');
      assert(["Ali", "0123456789", "ali@", "12,345"].every((leak) => !kept.includes(leak)), "nothing somebody typed is kept");
      assert(why("Wait.", "rate limited") === "rate limited" && why("Fine.", "", true) === "", "a tool's own note stays; an answer has none");
      assert(W.clientVersionOf("Claude-User/1.0 (+https://claude.ai)\r\n") === "Claude-User/1.0 (+https://claude.ai)", "client_version from the User-Agent");
      assert(W.clientVersionOf("") === null && W.clientVersionOf("x".repeat(200))?.length === 80, "client_version empty or capped");
      expect(W.QUESTION_RETENTION_DAYS).toBe(180);
    }


    expect(n).toBeGreaterThan(60);
  });

  it("is listed, says when to use it, and explain_error points to it", () => {
    const t = MCP_TOOLS.find((x) => x.name === "report_wrong_answer") as unknown as { description: string; inputSchema: { required: string[]; properties: Record<string, unknown> }; annotations: { destructiveHint: boolean } };
    expect(t).toBeTruthy();
    expect(t.description).toMatch(/disagrees with the number the AI gave/);
    expect(t.inputSchema.required).toEqual(["question", "mcp_value", "staff_value"]);
    for (const k of ["question", "call_id", "metric_id", "mcp_value", "staff_value", "note"]) expect(k in t.inputSchema.properties).toBe(true);
    expect(t.annotations.destructiveHint).toBe(false);
    expect(MCP_INSTRUCTIONS).toContain("report_wrong_answer");
    const u = { id: 9, name: "Staff", status: "active", position_name: "Driver", permissions: [], permissions_set: new Set<string>(), page_access: {}, scm_l2_configured: true } as unknown as AuthUser;
    const o = runHowtoTool({ user: u, origin: "https://erp.test" }, "explain_error", { text: "zq qz something nobody wrote" });
    expect(o.result.content[0].text).toContain("report_wrong_answer");
  });

  it("uses the company hub key exactly as IT Support does", () => {
    const env = { IT_HUB_URL: "https://hub.example.test/", IT_HUB_API_KEY_ZZA: " hub_HC_zztestkey " } as unknown as Env;
    expect(hubConfigFor(env, "ZZA")).toEqual({ base: "https://hub.example.test", key: "hub_HC_zztestkey" });
    expect(hubConfigFor(env, "ZZB")).toBeNull();
    expect(hubConfigFor(env, null)).toBeNull();
    expect(hubConfigFor(env, "zza")).toBeNull();
    expect(hubConfigFor({ IT_HUB_API_KEY_ZZA: "k" } as unknown as Env, "ZZA")).toBeNull();
  });

  it("picks the reporter's company like the company context does", async () => {
    const fakeDb = (companies: { id: number; code: string }[], grants: number[]) =>
      ({
        prepare: (q: string) => ({
          bind: () => ({ all: async () => ({ results: grants.map((g) => ({ company_id: g })) }) }),
          all: async () => ({ results: q.includes("FROM companies") ? companies : [] }),
        }),
      }) as unknown as Env["DB"];
    const two = [{ id: 1, code: "ZZA" }, { id: 2, code: "ZZB" }];
    expect(await reporterCompany(fakeDb(two, [1, 2]), 5, "zzb", "erp.example.test")).toBe("ZZB");
    expect(await reporterCompany(fakeDb(two, [1]), 5, "ZZB", "erp.example.test")).toBe("ZZA");
    expect(await reporterCompany(fakeDb(two, []), 5, null, "erp.example.test")).toBeNull();
    expect(await reporterCompany(fakeDb([{ id: 1, code: "ZZA" }], []), 5, null, "x")).toBe("ZZA");
    expect(await reporterCompany(fakeDb([], []), 5, null, "x")).toBeNull();
  });
});
