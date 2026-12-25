import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { actualOf, answerFor, BASELINE, CASES, passes } from "./mcpGolden";

describe("AI connector golden exam, stage A (mcp/golden, seeded ZZTEST data)", () => {
  it("has at least 150 cases with unique ids, each with a question and checks", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(150);
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    for (const c of CASES) {
      expect(c.question, c.id).toBeTruthy();
      expect(c.expect.length, c.id).toBeGreaterThan(0);
    }
  });

  it("scores at least the baseline (mcp/golden/baseline.json)", async () => {
    const failed: string[] = [];
    const dump: Record<string, unknown> = {};
    for (const c of CASES) {
      // eslint-disable-next-line no-await-in-loop -- one case at a time, so a failure names its case
      const a = await answerFor(c);
      const bad = c.expect.filter((ch) => !passes(a.text, ch)).map((ch) => `${ch.path}: got ${JSON.stringify(actualOf(a.text, ch.path))}`);
      if (!!c.error !== a.isError) bad.push(`isError ${a.isError}`);
      if (c.note !== undefined && c.note !== a.note) bad.push(`note ${a.note}`);
      if (bad.length) failed.push(`${c.id} ${bad.join("; ")}`);
      dump[c.id] = { ...a, bad };
    }
    if (process.env.MCP_EXAM_DUMP) writeFileSync(process.env.MCP_EXAM_DUMP, JSON.stringify(dump, null, 1));
    const score = CASES.length - failed.length;
    expect(BASELINE.total).toBe(CASES.length);
    expect(score, `score ${score}/${CASES.length}, baseline ${BASELINE.score}. Failed:\n${failed.join("\n")}`).toBeGreaterThanOrEqual(BASELINE.score);
  });
});
