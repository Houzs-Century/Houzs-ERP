import { describe, expect, it } from "vitest";
import { confirmTool } from "./mcp";
import { ACTIONS_KEY } from "../services/mcp-store";
import { outsideRecipients } from "../services/mcpOutsideMail";
import { approvalHistory, approvalView } from "../services/mcp-approvals";

const run = async (kind: string, body: unknown) => {
  const seen: string[] = [];
  const stored = { id: "mcpx_1", kind, payload_json: JSON.stringify({ company: null, body, summary: "ZZ card" }), summary: "Reply", token_id: "mcpt" };
  const DB = {
    prepare(sql: string) {
      const st = {
        bind: () => st,
        first: async () => (seen.push(sql), /^\s*SELECT/.test(sql) && sql.includes("mcp_pending_actions") ? stored : sql.includes("jsonb_set") ? { id: "mcpx_1" } : null),
        run: async () => (seen.push(sql), { meta: {} }),
        all: async () => ({ results: sql.includes("FROM app_settings") ? [{ key: ACTIONS_KEY, value: "true" }] : [] }),
      };
      return st;
    },
  };
  const c = { env: { DB }, req: { url: "https://erp.example.com/mcp", header: () => undefined }, get: () => undefined } as unknown as Parameters<typeof confirmTool>[0];
  const id = { user: { id: 9, email: "zz@houzscentury.com", name: "ZZ", permissions_set: new Set<string>() }, tokenId: "mcpt", clientId: "zz" } as unknown as Parameters<typeof confirmTool>[1];
  const out = await confirmTool(c, id, "tok", "mcpx_1");
  return { out, claimed: seen.some((s) => /SET used_at/.test(s)) };
};

describe("mail prepared by the AI", () => {
  it.each(["email", "mail_reply"])("a %s that leaves the company waits for the Approve click", async (kind) => {
    const { out, claimed } = await run(kind, { to: ["a@houzs.test"], cc: ["b@2990shome.com", "c@gmail.com"] });
    expect(out.status).toBe(202);
    expect(out.note).toBe("on the ERP approval list");
    expect(claimed).toBe(false);
  });

  it("inside the company it is finished from the chat", async () => {
    const { claimed } = await run("mail_reply", { to: ["a@houzscentury.com"], cc: [] });
    expect(claimed).toBe(true);
  });

  it("counts anyone outside our own companies, and nothing for other actions", () => {
    expect(outsideRecipients("email", { to: ["a@houzscentury.com", "x@y.com"] })).toEqual(["x@y.com"]);
    expect(outsideRecipients("note", { to: ["x@y.com"] })).toEqual([]);
  });

  const now = Date.parse("2026-12-26T03:00:00Z");
  const row = { id: "mcpx_1", kind: "mail_reply", payload_json: JSON.stringify({ company: "HOUZS", body: { to: ["zz@y.com"], cc: [], text: "It arrives on Friday.\nThank you" }, summary: "Reply to a Mail Center email.\nFrom mailbox: us@houzs.test\nTo: zz@y.com\nSubject: Re: Sofa\nIt arrives on Friday." }), summary: "Reply", created_at: "2026-12-26T02:59:00Z", expires_at: "2026-12-27T02:59:00Z", used_at: null, outcome: "awaiting_approval" };

  it("shows on the person's approval list with who it goes to and every word of it", async () => {
    let asked = "";
    const st = { bind: () => st, all: async () => ({ results: /kind IN \([^)]*'mail_reply'/.test(asked) ? [row] : [] }) };
    const DB = { prepare: (sql: string) => ((asked = sql), st) } as unknown as Parameters<typeof approvalHistory>[0];
    const [v] = await approvalHistory(DB, 9, now);
    expect(v).toMatchObject({ id: "mcpx_1", state: "waiting", title: "Send an email outside the company to zz@y.com", module: "mail", lines: ["From mailbox: us@houzs.test"] });
    expect(v?.pairs.map((p) => `${p.field}: ${p.after}`)).toEqual(["To: zz@y.com", "Subject: Re: Sofa", "Message: It arrives on Friday.\nThank you"]);
    expect(v?.canRetry).toBeUndefined();
  });

  it("is listed as expired after its day, and keeps how it ended", () => {
    expect(approvalView(row, now + 2 * 86_400_000)?.state).toBe("expired");
    expect(approvalView({ ...row, used_at: "2026-12-26T03:01:00Z", outcome: "done", outcome_note: "HTTP 200" }, now)?.state).toBe("done");
  });
});
