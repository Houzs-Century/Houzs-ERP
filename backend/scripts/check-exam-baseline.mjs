#!/usr/bin/env node
// check-exam-baseline.mjs: the guard on the AI connector golden exam (backend/mcp/golden/).
//
// The exam (backend/tests/mcpExam.test.ts) fails when its score drops below
// backend/mcp/golden/baseline.json. This guard stops the yardstick itself from being
// bent without review: on a PR, compared with the base branch,
//   - baseline.json must hold an integer score between 0 and total, and total
//     must equal the number of cases;
//   - lowering the score, changing or deleting an existing case, changing /
//     removing a seed.json value that exists on the base branch, adding
//     anything inside an existing shared route (rows, fields, variants,
//     filters, list) or an existing principal (routes, permissions, deny),
//     adding a principal route that shadows a shared route, or changing the
//     grading code (GRADERS) needs the exam-baseline-lowered label. Only new
//     cases, new principals and brand-new route paths are free.
//
// The workflow runs the BASE branch's copy of this script, so a PR cannot
// relax the guard that judges it.
//
//   BASE_REF=main LOWER_OK=true|false node backend/scripts/check-exam-baseline.mjs   (from any folder in the repo)
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DIR = "backend/mcp/golden";
export const LABEL = "exam-baseline-lowered";
/** The grading code: a change here changes every score. */
export const GRADERS = ["backend/tests/mcpGolden.ts", "backend/tests/mcpExam.test.ts", "backend/scripts/check-exam-baseline.mjs"];

const parseCases = (text) =>
  text
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l));

/** Every leaf of a JSON value as "path" -> JSON string. */
function leaves(v, path = "", out = new Map()) {
  if (v && typeof v === "object") {
    const entries = Array.isArray(v) ? v.map((x, i) => [String(i), x]) : Object.entries(v);
    if (!entries.length) out.set(path, JSON.stringify(v));
    for (const [k, x] of entries) leaves(x, path ? `${path}/${k}` : k, out);
  } else out.set(path, JSON.stringify(v));
  return out;
}

/** The baseline's own shape: errors that no label excuses. */
export function baselineErrors(baseline, caseCount) {
  const errs = [];
  if (!baseline || typeof baseline !== "object") return ["baseline.json is not an object"];
  const { score, total } = baseline;
  if (!Number.isInteger(total) || total !== caseCount) errs.push(`baseline total must be the integer number of cases (${caseCount}), got ${JSON.stringify(total)}`);
  if (!Number.isInteger(score) || score < 0 || score > caseCount) errs.push(`baseline score must be an integer between 0 and ${caseCount}, got ${JSON.stringify(score)}`);
  return errs;
}

/**
 * Compare the base branch's exam with this PR's. base / head: { baseline, cases, seed } (base may be null: a new exam).
 * Returns { errors (always fail), needsLabel (fail unless labelled) }.
 */
export function compareExam(base, head) {
  const errors = baselineErrors(head.baseline, head.cases.length);
  const needsLabel = [];
  if (!base) return { errors, needsLabel };
  const baseScore = Number.isInteger(base.baseline?.score) ? base.baseline.score : 0;
  if (Number.isInteger(head.baseline?.score) && head.baseline.score < baseScore) needsLabel.push(`the baseline score goes down from ${baseScore} to ${head.baseline.score}`);
  const now = new Map(head.cases.map((c) => [c.id, JSON.stringify(c)]));
  for (const c of base.cases) {
    if (!now.has(c.id)) needsLabel.push(`case ${c.id} is deleted`);
    else if (now.get(c.id) !== JSON.stringify(c)) needsLabel.push(`case ${c.id} is changed`);
  }
  const was = leaves(base.seed ?? {});
  const is = leaves(head.seed ?? {});
  const changed = [...was].filter(([k, v]) => is.get(k) !== v).map(([k]) => k);
  const list = (xs) => `${xs.slice(0, 10).join(", ")}${xs.length > 10 ? ` and ${xs.length - 10} more` : ""}`;
  if (changed.length) needsLabel.push(`seed.json values the existing cases may depend on are changed or removed: ${list(changed)}`);
  // Anything added inside an existing shared route (rows, fields, variants, filters, the list flag) or an existing principal (routes, permissions, deny) changes what existing cases see.
  const touched = (kind) => Object.keys(base.seed?.[kind] ?? {}).filter((k) => JSON.stringify(base.seed[kind][k]) !== JSON.stringify(head.seed?.[kind]?.[k]));
  const routesTouched = touched("routes");
  if (routesTouched.length) needsLabel.push(`an existing seed route is changed or extended: ${list(routesTouched)}`);
  const principalsTouched = touched("principals");
  if (principalsTouched.length) needsLabel.push(`an existing principal is changed or extended (routes, permissions, deny): ${list(principalsTouched)}`);
  const shared = new Set([...Object.keys(base.seed?.routes ?? {}), ...Object.keys(head.seed?.routes ?? {})]);
  const oldShadows = new Set(Object.entries(base.seed?.principals ?? {}).flatMap(([p, w]) => Object.keys(w?.routes ?? {}).map((r) => `${p} ${r}`)));
  const shadows = Object.entries(head.seed?.principals ?? {}).flatMap(([p, w]) => Object.keys(w?.routes ?? {}).filter((r) => shared.has(r) && !oldShadows.has(`${p} ${r}`)).map((r) => `${p} ${r}`));
  if (shadows.length) needsLabel.push(`new principal routes shadow a shared seed route: ${list(shadows)}`);
  for (const f of GRADERS) {
    const a = base.files?.[f];
    const b = head.files?.[f];
    if (a !== undefined && a !== b) needsLabel.push(`the grading code ${f} is changed`);
  }
  return { errors, needsLabel };
}

function readHead() {
  return {
    baseline: JSON.parse(readFileSync(`${DIR}/baseline.json`, "utf8")),
    cases: parseCases(readFileSync(`${DIR}/cases.jsonl`, "utf8")),
    seed: JSON.parse(readFileSync(`${DIR}/seed.json`, "utf8")),
    files: Object.fromEntries(GRADERS.map((f) => [f, existsSync(f) ? readFileSync(f, "utf8") : undefined])),
  };
}

function readBase(ref) {
  const show = (f, dir = DIR) => {
    try {
      return execFileSync("git", ["show", `${ref}:${dir ? `${dir}/` : ""}${f}`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
    } catch {
      return null;
    }
  };
  const b = show("baseline.json");
  if (b === null) return null;
  const files = Object.fromEntries(GRADERS.map((f) => [f, show(f, "") ?? undefined]));
  return { baseline: JSON.parse(b), cases: parseCases(show("cases.jsonl") ?? ""), seed: JSON.parse(show("seed.json") ?? "{}"), files };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.chdir(execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim());
  const ref = `origin/${process.env.BASE_REF || "main"}`;
  const labelled = process.env.LOWER_OK === "true";
  let result;
  try {
    result = compareExam(readBase(ref), readHead());
  } catch (e) {
    console.error(`::error::backend/mcp/golden could not be read: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  for (const e of result.errors) console.error(`::error::${e}`);
  for (const n of result.needsLabel) console.log(`${labelled ? "allowed by label" : "::error::needs the exam-baseline-lowered label"}: ${n}`);
  if (result.errors.length || (result.needsLabel.length && !labelled)) process.exit(1);
  console.log(`check-exam-baseline: OK${result.needsLabel.length ? ` (${LABEL})` : ""}`);
}
