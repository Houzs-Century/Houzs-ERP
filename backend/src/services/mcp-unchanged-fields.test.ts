import { describe, expect, it } from "vitest";
import { approvalPairs, bulkPairs } from "./mcp-approvals";
import { chatCard, fieldLines, pageLines, staysLines } from "./mcp-chat-card";

const FIELDS = ["name", "color", "startMin", "endMin", "sortOrder", "active", "notes", "phone", "email", "address"];
const held: Record<string, unknown> = { name: "North", color: "red", startMin: 540, endMin: 1080, sortOrder: 1, active: true, notes: "a", phone: "1", email: "e@x.test", address: "1 Road" };
const print = (doc: Record<string, unknown>): Record<string, string> => Object.fromEntries(Object.entries(doc).map(([k, v]) => [k, JSON.stringify(v)]));
const card = (body: Record<string, unknown>, before: Record<string, unknown> | null) => ({
  method: "PATCH",
  path: "/api/scm/drivers/d1",
  body,
  fingerprint: before ? print(before) : null,
  summary: "PATCH /api/scm/drivers/d1\nCompany: HOUZS\nChanges:\n- x",
  headline: "Change driver North",
  company: "HOUZS",
});

describe("a card for a screen that saves the whole record", () => {
  const one = card({ ...held, color: "blue" }, held);

  it("lists the one field that changes among ten and names the rest once", () => {
    expect(approvalPairs(one).map((p) => p.field)).toEqual(["color"]);
    expect(fieldLines(one)).toHaveLength(1);
    const [line] = staysLines(one);
    expect(line.startsWith("Stays the same: ")).toBe(true);
    expect(line.endsWith(", and 1 more")).toBe(true);
    expect(chatCard(one)).toContain(line);
    expect(pageLines(one, one.summary)).toContain(line);
    expect(FIELDS).toHaveLength(10);
  });

  it("says in one line that nothing would change", () => {
    const none = card({ name: "North", active: true }, held);
    expect(approvalPairs(none)).toEqual([]);
    expect(staysLines(none)).toEqual([expect.stringMatching(/^Nothing would change\. Stays the same: /)]);
    expect(bulkPairs({ rows: [none] }).map((p) => p.after)).toEqual(["no change"]);
  });

  it("keeps a field whose value before is not known", () => {
    const unread = card({ name: "North", active: true }, null);
    expect(approvalPairs(unread)).toHaveLength(2);
    expect(staysLines(unread)).toEqual([]);
    const hidden = card({ name: "North", phone: "1" }, { name: "North" });
    expect(approvalPairs(hidden).map((p) => [p.field, p.before])).toEqual([["phone", "(not shown)"]]);
  });
});
