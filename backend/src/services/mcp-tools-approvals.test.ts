import { describe, expect, it, vi } from "vitest";
import { changeLine, feedQuery, registerApprovalTools, SYSTEM_CHANGES_TOOL } from "./mcp-tools-approvals";
import type { SlotDeps, SlotRun, SlotToolDef } from "./mcp-tool-slots";

function registered() {
  const tools: { def: SlotToolDef; run: SlotRun }[] = [];
  registerApprovalTools({ tool: (def, run) => void tools.push({ def, run }) }, { area: "approvals" });
  return tools;
}

const deps = (read: SlotDeps["read"]) => {
  const propose = vi.fn();
  return { d: { user: { id: 7 }, company: "HOUZS", origin: "https://erp.test", today: "2026-12-17", now: 0, read, propose } as unknown as SlotDeps, propose };
};

describe("system_changes", () => {
  it("is one read-only tool", () => {
    const t = registered();
    expect(t.map((x) => x.def.name)).toEqual([SYSTEM_CHANGES_TOOL]);
    expect(t[0].def.annotations.readOnlyHint).toBe(true);
  });

  it("bounds its arguments like the route", () => {
    expect(feedQuery({})).toEqual({ hours: "24", limit: "50" });
    expect(feedQuery({ hours: 99999, limit: 5000, module: " purchasing ", search: "PO-1", include_system: true })).toEqual({ hours: "720", limit: "100", module: "purchasing", q: "PO-1", author: "all" });
    expect(feedQuery({ hours: -1, limit: "x" })).toEqual({ hours: "24", limit: "50" });
  });

  it("reads /api/audit-feed as the person and never proposes anything", async () => {
    const read = vi.fn<SlotDeps["read"]>().mockResolvedValue({
      ok: true,
      status: 200,
      value: { modules: ["purchasing"], items: [{ at: "2026-12-17T03:04:05Z", who: "ZZTEST Buyer", module: "purchasing", kind: "PURCHASE_ORDER", doc: "PO-ZZTEST-1", action: "UPDATE", summary: "", fields: [{ field: "remark", from: "a", to: "b" }] }] },
    });
    const { d, propose } = deps(read);
    const o = await registered()[0].run(d, SYSTEM_CHANGES_TOOL, { hours: 48, module: "purchasing" });
    expect(read).toHaveBeenCalledWith("/api/audit-feed", { hours: "48", limit: "50", module: "purchasing" });
    expect(propose).not.toHaveBeenCalled();
    expect(o.isError).toBe(false);
    expect(o.text).toContain("- 2026-12-17 03:04 ZZTEST Buyer | purchasing PURCHASE_ORDER PO-ZZTEST-1 | UPDATE");
    expect(o.text).toContain("    remark: a -> b");
    expect(o.text).toContain("Modules you can see: purchasing.");
  });

  it("nothing visible, or the read refused: says so", async () => {
    const empty = deps(async () => ({ ok: true, status: 200, value: { items: [], modules: [] } }));
    expect((await registered()[0].run(empty.d, SYSTEM_CHANGES_TOOL, {})).text).toMatch(/No changes in the last 24 hours.*\nModules you can see: none/);
    const refused = deps(async () => ({ ok: false, status: 403, message: "Not allowed.", note: "403" }));
    expect(await registered()[0].run(refused.d, SYSTEM_CHANGES_TOOL, {})).toMatchObject({ isError: true, status: 403, text: "Not allowed." });
  });

  it("long field lists are cut at 8", () => {
    const fields = Array.from({ length: 10 }, (_, i) => ({ field: `f${i}`, from: "1", to: "2" }));
    expect(changeLine({ at: "2026-12-17T00:00:00Z", who: "ZZTEST", module: "m", kind: "k", doc: "", action: "a", summary: "", fields })).toMatch(/\(\+2 more fields\)$/);
  });
});
