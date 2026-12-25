import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MCP_INSTRUCTIONS, MCP_TOOLS } from "../src/routes/mcp";
import { GAP_CHECKS, METRIC_RULE, METRICS, metricById, NOT_NUMBER_TOOLS, NUMBER_TOOLS, TOOL_METRICS } from "../src/services/mcp-metrics";
import { READ_EXTRA_TOOLS } from "../src/services/mcp-read-extra";
import { OUTPUT_KEYS } from "../src/services/mcp-round4c";
import { answerFor, CASES } from "./mcpGolden";

const TOOL_NAMES = new Set(MCP_TOOLS.map((t) => t.name));
const FIELDS = ["id", "label", "definition_text", "source", "formula", "grain", "filters", "owner_role", "freshness", "stale_after", "version"] as const;

describe("mcp-contract: the metric registry (backend/mcp/metrics.json)", () => {
  it("every metric has every field, a unique id and a known freshness", () => {
    expect(new Set(METRICS.map((m) => m.id)).size).toBe(METRICS.length);
    for (const m of METRICS) {
      for (const f of FIELDS) expect(m, `${m.id} ${f}`).toHaveProperty(f);
      expect(m.id, m.id).toMatch(/^erp\.[a-z_]+\.[a-z_]+$/);
      for (const f of ["label", "definition_text", "source", "formula", "grain", "owner_role"] as const) expect(m[f].trim().length, `${m.id} ${f}`).toBeGreaterThan(0);
      expect(Array.isArray(m.filters), m.id).toBe(true);
      expect(Number.isInteger(m.version) && m.version >= 1, m.id).toBe(true);
      expect(["live", "books_posted"], m.id).toContain(m.freshness.kind);
      if (m.freshness.kind !== "live") expect(m.stale_after, m.id).toMatch(/^\d+d$/);
    }
  });

  it("every metric is returned by some tool (no orphans)", () => {
    const used = new Set(Object.values(TOOL_METRICS).flatMap((bs) => bs.map((b) => b.id)));
    expect(METRICS.filter((m) => !used.has(m.id)).map((m) => m.id)).toEqual([]);
  });
});

describe("mcp-contract: number tools", () => {
  it("every number tool declares metric ids that exist", () => {
    for (const [tool, binds] of Object.entries(TOOL_METRICS)) {
      expect(binds.length, tool).toBeGreaterThan(0);
      for (const b of binds) expect(metricById(b.id), `${tool} -> ${b.id}`).toBeDefined();
    }
  });

  it("number tools and the passthrough list are real tools and do not overlap", () => {
    for (const t of [...NUMBER_TOOLS, ...Object.keys(NOT_NUMBER_TOOLS)]) expect(TOOL_NAMES.has(t), t).toBe(true);
    expect(Object.keys(NOT_NUMBER_TOOLS).filter((t) => NUMBER_TOOLS.has(t))).toEqual([]);
  });

  it("every quick answer is a number tool or says why not", () => {
    const quick = [...Object.keys(OUTPUT_KEYS), ...READ_EXTRA_TOOLS.map((t) => t.name)];
    expect(quick.filter((t) => !NUMBER_TOOLS.has(t) && !Object.prototype.hasOwnProperty.call(NOT_NUMBER_TOOLS, t))).toEqual([]);
  });

  it("every number tool is in the golden exam", () => {
    const examined = new Set(CASES.map((c) => c.tool));
    expect([...NUMBER_TOOLS].filter((t) => !examined.has(t))).toEqual([]);
  });

  it("every data_gaps check names a real section and its owner", async () => {
    const c = CASES.find((x) => x.tool === "data_gaps" && x.principal === "admin");
    expect(c).toBeDefined();
    const body = JSON.parse((await answerFor(c!)).text) as { byCheck: { check: string; owner_role: string }[] };
    expect(body.byCheck.map((b) => b.check).sort()).toEqual(Object.keys(GAP_CHECKS).sort());
    for (const b of body.byCheck) expect(b.owner_role, b.check).toBe(metricById(GAP_CHECKS[b.check])?.owner_role);
  });
});

describe("mcp-contract: every answer", () => {
  it("has as_of, and each figure its metric, definition, source, as_of and stale", async () => {
    let checked = 0;
    for (const c of CASES.filter((x) => NUMBER_TOOLS.has(x.tool))) {
      // eslint-disable-next-line no-await-in-loop -- one case at a time, so a failure names its case
      const a = await answerFor(c);
      if (a.isError) continue;
      const body = JSON.parse(a.text) as { as_of?: string; metrics?: Record<string, unknown>[] };
      expect(body.as_of, c.id).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+08:00$/);
      expect(Array.isArray(body.metrics), c.id).toBe(true);
      for (const m of body.metrics ?? []) {
        for (const k of ["metric", "label", "value", "definition", "source", "as_of", "stale"]) expect(m, `${c.id} ${String(m.metric)} ${k}`).toHaveProperty(k);
        expect(typeof m.stale, c.id).toBe("boolean");
      }
      checked += 1;
    }
    expect(checked).toBeGreaterThanOrEqual(20);
  });

  it("callTool adds the metrics to every quick answer (round 3, sales / delivery, passthrough)", () => {
    const src = readFileSync(resolve(__dirname, "../src/routes/mcp.ts"), "utf8");
    expect(src).toMatch(/withMetricsResult\(name, await runRound3Tool\(/);
    expect(src).toMatch(/withMetricsResult\(name, await \(name === "sales_summary" \? salesSummary/);
    expect(src).toMatch(/withMetricsResult\(name, \{ result: text\(o\.text, o\.isError\) \}/);
  });
});

describe("mcp-contract: the tool list and instructions", () => {
  it("offers metric_definition and states the number rule", () => {
    expect(TOOL_NAMES.has("metric_definition")).toBe(true);
    expect(MCP_INSTRUCTIONS).toContain(METRIC_RULE);
  });

  const wLanded = TOOL_NAMES.has("report_wrong_answer");
  it.skipIf(!wLanded)("offers report_wrong_answer (Track W)", () => {
    expect(TOOL_NAMES.has("report_wrong_answer")).toBe(true);
  });
});
