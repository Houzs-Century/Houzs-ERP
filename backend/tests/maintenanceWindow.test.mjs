import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { mayStart } from "../scripts/lib/maintenance-window.mjs";

const NOW = Date.parse("2030-01-08T18:00:00.000Z");
const MIN = 60_000;
const at = (ms) => new Date(ms).toISOString();
const asks = (answer) => mayStart(answer, NOW, 30 * MIN).run;

describe("a night job asks before it writes", () => {
  test("runs only when the ERP says open and stays open for the whole job", () => {
    expect(asks({ state: "open", planned: null })).toBe(true);
    expect(asks({ state: "open" })).toBe(true);
    expect(asks({ state: "open", planned: { startsAt: at(NOW + 31 * MIN) } })).toBe(true);
    expect(asks({ state: "open", planned: { startsAt: at(NOW + 29 * MIN) } })).toBe(false);
    expect(asks({ state: "soon" })).toBe(false);
    expect(asks({ state: "closed" })).toBe(false);
  });

  test("no answer, or one it does not understand: it does not run", () => {
    expect(asks(null)).toBe(false);
    expect(asks({ error: "busy" })).toBe(false);
  });

  test("the nightly cost update writes only after that answer", () => {
    const flow = readFileSync(new URL("../../.github/workflows/nightly-restamp-so-cost.yml", import.meta.url), "utf8");
    const write = flow.slice(flow.indexOf("- name: Restamp SO cost"));
    expect(flow.indexOf("ask-maintenance.mjs")).toBeGreaterThan(0);
    expect(flow.indexOf("ask-maintenance.mjs")).toBeLessThan(flow.indexOf("- name: Restamp SO cost"));
    expect(write).toContain("if: steps.open.outputs.run == 'true'");
  });
});
