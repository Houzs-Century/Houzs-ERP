import { describe, expect, it } from "vitest";
import { ACTION_TITLES, actionTitle, withRecord, type TitleChoice } from "./mcp-action-titles";
import { WRITE_CATALOG, type CatalogRoute } from "./mcp-route-catalog";

const WHERE = "Add its first line to ACTION_TITLES in backend/src/services/mcp-action-titles.ts";
const keyOf = (r: CatalogRoute): string => `${r.method} ${r.path}`;
const open = WRITE_CATALOG.filter((r) => r.tier !== "never");
const byKey = new Map(WRITE_CATALOG.map((r) => [keyOf(r), r]));
const titles = Object.entries(ACTION_TITLES);
const lines = titles.flatMap(([key, t]) => (typeof t === "string" ? [[key, t] as const] : [...Object.values(t.lines), t.other].map((l) => [key, l] as const)));
const choices = titles.filter((e): e is [string, TitleChoice] => typeof e[1] !== "string");

const CODE_WORDS = /\b(lifecycle|backfill|payload|config|resync|seed|creditor|udf|gl|sku id|uuid)\b/i;
const CAMEL = /\b[a-z]+[A-Z][A-Za-z]*\b/;
const DANGLING = /(\b(for|of|to|from|with|a|an|the|and)|[:,-])$/i;

function reached(route: CatalogRoute, title: TitleChoice): Set<string> {
  const found = new Set<string>();
  const words = Object.keys(title.lines);
  const values: unknown[] = [true, false, null, ...words, ...words.map((w) => w.toLowerCase())];
  const params = [...route.path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]);
  for (const value of values) {
    for (const name of route.body ?? ["enabled"]) found.add(title.pick({ sent: { [name]: value }, before: null, params: {} }));
    for (const name of params) found.add(title.pick({ sent: {}, before: null, params: { [name]: String(value) } }));
    found.add(title.pick({ sent: {}, before: { status: value === "other" ? "active" : value }, params: {} }));
  }
  return found;
}

describe("the first line of an AI card", () => {
  it("is written by hand for every open action", () => {
    expect(open.map(keyOf).filter((k) => !ACTION_TITLES[k]), WHERE).toEqual([]);
  });

  it("is only kept for actions the catalogue has", () => {
    expect(titles.map(([k]) => k).filter((k) => !byKey.has(k))).toEqual([]);
  });

  it("uses plain words, starts with a capital, has no full stop and stays short", () => {
    const bad = lines.filter(([, line]) => {
      const text = line.replace("{x}", "").replace(/\s+/g, " ").trim();
      return CODE_WORDS.test(text) || CAMEL.test(text) || /[/_{}]/.test(text) || !/^[A-Z0-9]/.test(text) || text.endsWith(".") || text.length > 70;
    });
    expect(bad).toEqual([]);
  });

  it("reads well with and without a record", () => {
    const bad = lines.flatMap(([key, line]) =>
      ["SO-001 (Tan)", ""].map((record) => [key, withRecord(line, record)] as const).filter(([, text]) => /\s{2}/.test(text) || text !== text.trim() || DANGLING.test(text) || text.includes("{x}")),
    );
    expect(bad).toEqual([]);
  });

  it("can reach every one of its wordings from what that action really sends", () => {
    const missed = choices.flatMap(([key, title]) => {
      const found = reached(byKey.get(key)!, title);
      return Object.keys(title.lines).filter((w) => !found.has(w)).map((w) => `${key}: ${w}`);
    });
    expect(missed).toEqual([]);
  });

  it.each([
    ["DELETE", "/api/users/:id", {}, { status: "invited" }, {}, "Remove the invitation of user Mei"],
    ["DELETE", "/api/users/:id", {}, { status: "active" }, {}, "Disable the account of user Mei"],
    ["POST", "/api/meetings/meetings/:id/:act{cancel|start|end}", {}, null, { act: "cancel" }, "Cancel meeting Mei"],
    ["PATCH", "/api/scm/grns/:id/hold", { onHold: false }, null, {}, "Take GRN Mei off hold"],
    ["PATCH", "/api/scm/drivers/:id", { active: false, name: "Mei" }, { active: true }, {}, "Switch off driver Mei"],
    ["PATCH", "/api/scm/drivers/:id", { active: true, name: "Mei" }, { active: true }, {}, "Change driver Mei"],
    ["PATCH", "/api/scm/drivers/:id", { active: true, name: "Mei" }, null, {}, "Change driver Mei"],
    ["PATCH", "/api/scm/drivers/:id", { active: true }, null, {}, "Switch driver Mei back on"],
  ])("%s %s says what will happen", (method, path, sent, before, params, expected) => {
    expect(actionTitle(method, path, "Mei", sent, before, params)).toBe(expected);
  });

  it("drops the word the address already says, and falls back for an action added later", () => {
    expect(actionTitle("POST", "/api/meetings/meetings/:id/:act{cancel|start|end}", "(end)", {}, null, { act: "end" })).toBe("End meeting");
    expect(actionTitle("POST", "/api/scm/quotes/:id/brand-new-step", "Q-1", {}, null, {})).toContain("Q-1");
  });
});
