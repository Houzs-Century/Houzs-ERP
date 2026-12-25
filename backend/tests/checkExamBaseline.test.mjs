import { expect, test } from "vitest";
import { baselineErrors, compareExam, GRADERS } from "../scripts/check-exam-baseline.mjs";
import { BASELINE, CASES, SEED } from "./mcpGolden";

const assert = {
  equal: (a, b) => expect(a).toBe(b),
  deepEqual: (a, b) => expect(a).toEqual(b),
  ok: (v, msg) => expect(Boolean(v), msg).toBe(true),
};

test("baseline.json holds an integer score between 0 and the number of cases", () => {
  assert.deepEqual(baselineErrors(BASELINE, CASES.length), []);
  assert.equal(BASELINE.total, CASES.length);
});

test("the guard's grading code is the exam's own files", () => {
  assert.deepEqual(GRADERS, ["backend/tests/mcpGolden.ts", "backend/tests/mcpExam.test.ts", "backend/scripts/check-exam-baseline.mjs"]);
});

test("the baseline guard: lowering, changing or deleting a case, a seed value, a principal or the grading code needs the label; adding a case is free", () => {
  const base = { baseline: { score: 2, total: 2 }, cases: [{ id: "a", checks: [1] }, { id: "b", checks: [2] }], seed: { routes: { x: { rows: [1, 2] } } } };
  const same = structuredClone(base);
  assert.deepEqual(compareExam(base, same), { errors: [], needsLabel: [] });
  const added = { ...structuredClone(base), baseline: { score: 3, total: 3 }, cases: [...base.cases, { id: "c", checks: [3] }], seed: { routes: { x: { rows: [1, 2] }, y: { rows: [3] } }, more: 1 } };
  assert.deepEqual(compareExam(base, added), { errors: [], needsLabel: [] });
  assert.equal(compareExam(base, { ...added, seed: { routes: { x: { rows: [1, 2, 3] } } } }).needsLabel.length, 1);
  assert.equal(compareExam(base, { ...same, baseline: { score: 1, total: 2 } }).needsLabel.length, 1);
  assert.equal(compareExam(base, { ...same, cases: [base.cases[0], { id: "b", checks: [9] }] }).needsLabel.length, 1);
  assert.equal(compareExam(base, { ...same, baseline: { score: 1, total: 1 }, cases: [base.cases[0]] }).needsLabel.length, 2);
  assert.ok(compareExam(base, { ...same, seed: { routes: { x: { rows: [1, 9] } } } }).needsLabel.length >= 1);
  for (const score of [2.5, -1, 3, "2", null, 1e9]) assert.ok(compareExam(base, { ...same, baseline: { score, total: 2 } }).errors.length, `score ${JSON.stringify(score)} must fail`);
  assert.ok(compareExam(base, { ...same, baseline: { score: 2, total: 5 } }).errors.length, "total must equal the case count");
  assert.deepEqual(compareExam(null, { baseline: BASELINE, cases: CASES, seed: SEED }), { errors: [], needsLabel: [] });
  const pbase = { ...structuredClone(base), seed: { routes: { "/api/x": { body: 1 } }, principals: { p: { role: "R", deny: [] } } } };
  const withP = (principals) => ({ ...structuredClone(pbase), seed: { ...structuredClone(pbase.seed), principals } });
  assert.equal(compareExam(pbase, withP({ p: { role: "R", deny: [], routes: { "/api/y": { body: 2 } } } })).needsLabel.length, 1);
  assert.equal(compareExam(pbase, withP({ p: { role: "R", deny: [], permissions: ["x:read"] } })).needsLabel.length, 1);
  assert.deepEqual(compareExam(pbase, withP({ p: { role: "R", deny: [] }, q: { role: "Q", deny: [] } })).needsLabel, []);
  assert.equal(compareExam(pbase, withP({ p: { role: "R", deny: [] }, q: { role: "Q", deny: [], routes: { "/api/x": { body: 9 } } } })).needsLabel.length, 1);
  const rbase = { ...structuredClone(base), seed: { routes: { "/api/x": { list: true, rows: [{ a: 1 }] } }, principals: {} } };
  const withR = (routes) => ({ ...structuredClone(rbase), seed: { routes, principals: {} } });
  assert.equal(compareExam(rbase, withR({ "/api/x": { list: true, rows: [{ a: 1 }, { a: 2 }] } })).needsLabel.length, 1);
  assert.equal(compareExam(rbase, withR({ "/api/x": { list: true, rows: [{ a: 1, b: 2 }] } })).needsLabel.length, 1);
  assert.equal(compareExam(rbase, withR({ "/api/x": { list: true, rows: [{ a: 1 }], filters: { s: "a" } } })).needsLabel.length, 1);
  assert.equal(compareExam(rbase, withR({ "/api/x": { list: true, rows: [{ a: 1 }], variants: [] } })).needsLabel.length, 1);
  assert.deepEqual(compareExam(rbase, withR({ "/api/x": { list: true, rows: [{ a: 1 }] }, "/api/new": { body: 1 } })).needsLabel, []);
  const gbase = { ...structuredClone(base), files: { "backend/tests/mcpGolden.ts": "a", "backend/tests/mcpExam.test.ts": "b" } };
  assert.deepEqual(compareExam(gbase, structuredClone(gbase)).needsLabel, []);
  assert.equal(compareExam(gbase, { ...structuredClone(gbase), files: { "backend/tests/mcpGolden.ts": "a2", "backend/tests/mcpExam.test.ts": "b" } }).needsLabel.length, 1);
  assert.equal(compareExam(gbase, { ...structuredClone(gbase), files: { "backend/tests/mcpGolden.ts": "a" } }).needsLabel.length, 1);
});

test("the grader walks answer paths with its own code, not production's", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("./mcpGolden.ts", import.meta.url), "utf8");
  expect(src).toMatch(/export function valueAt\(/);
  expect(src).not.toMatch(/import\s*\{[^}]*\bvalueAt\b[^}]*\}\s*from\s*"\.\.\/src\//);
});
