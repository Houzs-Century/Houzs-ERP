import { describe, expect, it } from "vitest";
import { toolRegistry, type SlotDeps } from "./mcp-tool-slots";
import { MCP_TOOLS, TOOL_REGISTRY } from "../routes/mcp";
import { approvalsRoutes } from "../routes/mcpAdmin-approvals";
import { alertsRoutes } from "../routes/mcpAdmin-alerts";
import { qualityRoutes } from "../routes/mcpAdmin-quality";
import { writeRoutes } from "../routes/mcpAdmin-write";

const ZZ_DEPS = { company: null, origin: "https://zztest.invalid", today: "2026-12-17", now: 0 } as unknown as SlotDeps;

describe("AI Connector work-area slots", () => {
  it("lists a registered tool after the built-in tools and finds its runner", async () => {
    const reg = toolRegistry();
    const def = { name: "zztest_tool", description: "ZZTEST", inputSchema: { type: "object" }, annotations: { readOnlyHint: true, openWorldHint: false } };
    reg.tool(def, async () => ({ text: "ZZTEST ok", isError: false, status: 200, note: "", target: "zz" }));
    expect(reg.tools.map((t) => t.name)).toEqual(["zztest_tool"]);
    expect(reg.runnerOf("nope")).toBeUndefined();
    const out = await reg.runnerOf("zztest_tool")?.(ZZ_DEPS, "zztest_tool", {});
    expect(out?.text).toBe("ZZTEST ok");
    expect(() => reg.tool(def, async () => ({ text: "", isError: false, status: 200, note: "", target: "" }))).toThrow(/twice/);
  });

  it("starts empty: the tool list and the admin routes are unchanged", () => {
    expect(TOOL_REGISTRY.tools).toEqual([]);
    expect(MCP_TOOLS.some((t) => t.name === "zztest_tool")).toBe(false);
    for (const r of [writeRoutes, approvalsRoutes, alertsRoutes, qualityRoutes]) expect(r.routes).toEqual([]);
  });
});
