import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactNameForTree, decideQueueReuse, decideQueueRun, decideReleaseReuse, filesNotOnMain, isDocsOnly, prNumberFromQueueRef } from "./lib/ci-queue-reuse.mjs";

const HEAD = "a".repeat(40);
const job = (name, conclusion = "success") => ({ name, conclusion });
const SHARED = [job("changes"), job("backend-typecheck"), job("file-size"), job("e2e-contract"), job("lint (backend)"), job("lint (frontend)"), job("backend-light-tests (1)"), job("backend-light-tests (2)")];
const BACKEND = [job("backend-tests (1)"), job("backend-tests (2)"), job("backend-tests (3)"), job("backend-postgres")];
const FRONTEND = [job("frontend-tests (1)"), job("frontend-tests (2)"), job("frontend-tests (3)"), job("frontend-checks"), job("frontend-typecheck"), job("frontend-build"), job("frontend-perf")];
const green = (over = {}) => ({
  id: 1, path: ".github/workflows/ci.yml", event: "pull_request", status: "completed", conclusion: "success",
  head_sha: HEAD, jobs: [...SHARED, ...BACKEND, ...FRONTEND], ...over,
});

test("a green PR run of this head on this tree reuses everything", () => {
  const d = decideQueueReuse({ prHeadSha: HEAD, runs: [green()] });
  assert.deepEqual([d.reuse, d.backend, d.frontend, d.runId], [true, false, false, 1]);
});

test("each proof condition, dropped on its own, stops the reuse", () => {
  const cases = {
    "another workflow": { path: ".github/workflows/deploy.yml" },
    "not a PR run": { event: "merge_group" },
    "still running": { status: "in_progress", conclusion: null },
    "failed run": { conclusion: "failure" },
    "cancelled run": { conclusion: "cancelled" },
    "a different head": { head_sha: "b".repeat(40) },
    "typecheck skipped": { jobs: [...SHARED.filter((j) => j.name !== "backend-typecheck"), job("backend-typecheck", "skipped"), ...BACKEND, ...FRONTEND] },
    "a lint leg missing": { jobs: [...SHARED.filter((j) => j.name !== "lint (frontend)"), ...BACKEND, ...FRONTEND] },
    "a light shard failed": { jobs: [...SHARED.filter((j) => j.name !== "backend-light-tests (2)"), job("backend-light-tests (2)", "failure"), ...BACKEND, ...FRONTEND] },
    "file-size absent": { jobs: [...SHARED.filter((j) => j.name !== "file-size"), ...BACKEND, ...FRONTEND] },
  };
  for (const [label, over] of Object.entries(cases)) {
    const d = decideQueueReuse({ prHeadSha: HEAD, runs: [green(over)] });
    assert.deepEqual([d.reuse, d.backend, d.frontend], [false, true, true], label);
  }
  assert.equal(decideQueueReuse({ prHeadSha: null, runs: [green()] }).reuse, false, "no PR head");
  assert.equal(decideQueueReuse({ prHeadSha: HEAD, runs: [] }).reuse, false, "no run");
});

test("a half the PR run skipped by path is run by the queue", () => {
  const frontendOnly = green({ jobs: [...SHARED, job("backend-tests", "skipped"), job("backend-postgres", "skipped"), ...FRONTEND] });
  const d = decideQueueReuse({ prHeadSha: HEAD, runs: [frontendOnly] });
  assert.deepEqual([d.reuse, d.backend, d.frontend], [true, true, false]);
  const oneShardFailed = green({ jobs: [...SHARED, ...BACKEND, ...FRONTEND.filter((j) => j.name !== "frontend-tests (2)"), job("frontend-tests (2)", "failure")] });
  assert.equal(decideQueueReuse({ prHeadSha: HEAD, runs: [oneShardFailed] }).frontend, true);
});

test("a bad run does not hide a good one for the same tree", () => {
  const d = decideQueueReuse({ prHeadSha: HEAD, runs: [green({ id: 7, conclusion: "cancelled" }), green({ id: 8 })] });
  assert.deepEqual([d.reuse, d.runId], [true, 8]);
});

test("only markdown outside the code folders counts as docs only", () => {
  assert.equal(isDocsOnly(["docs/LESSONS.md", "CLAUDE.md", "tasks/TODO.md"]), true);
  assert.equal(isDocsOnly([]), false, "an empty diff");
  for (const f of ["docs/generated/route-capability-matrix.csv", "docs/TESTING-RATCHET.md", "backend/README.md", "frontend/src/a.md",
    "shared/a.md", "scripts/a.md", "backend/src/index.ts", ".github/workflows/ci.yml", '"docs/caf\\303\\251.md"']) {
    assert.equal(isDocsOnly(["docs/LESSONS.md", f]), false, f);
  }
});

test("a docs-only queue group skips both halves and keeps the always-on jobs unless they are reused", () => {
  const nothing = decideQueueReuse({ prHeadSha: HEAD, runs: [] });
  const pick = (d) => [d.reuse, d.backend, d.frontend];
  assert.deepEqual(pick(decideQueueRun({ files: ["docs/LESSONS.md"], reuse: nothing })), [false, false, false]);
  assert.deepEqual(pick(decideQueueRun({ files: ["docs/LESSONS.md", "backend/src/a.ts"], reuse: nothing })), [false, true, true]);
  assert.deepEqual(pick(decideQueueRun({ files: [], reuse: nothing })), [false, true, true]);
  const docsPr = decideQueueReuse({ prHeadSha: HEAD, runs: [green({ jobs: [...SHARED, job("backend-tests", "skipped"), job("frontend-tests", "skipped")] })] });
  assert.deepEqual(pick(docsPr), [true, true, true], "the PR run skipped both halves");
  assert.deepEqual(pick(decideQueueRun({ files: ["docs/LESSONS.md"], reuse: docsPr })), [true, false, false]);
});

test("a docs PR stacked on a code PR in the queue answers for the code below it", () => {
  const dir = mkdtempSync(join(tmpdir(), "queue-stack-"));
  try {
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: dir, stdio: "pipe" });
    const commit = (file) => { writeFileSync(join(dir, file), file); git("add", "."); git("commit", "-qm", file); };
    git("init", "-q");
    commit("base.txt");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    commit("code.ts");
    commit("note.md");
    assert.deepEqual(filesNotOnMain(dir), ["code.ts", "note.md"]);
    assert.equal(isDocsOnly(filesNotOnMain(dir)), false);
    git("update-ref", "refs/remotes/origin/main", "HEAD~1");
    assert.deepEqual(filesNotOnMain(dir), ["note.md"]);
    assert.equal(isDocsOnly(filesNotOnMain(dir)), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("queue ref and artifact name parsing", () => {
  assert.equal(prNumberFromQueueRef(`refs/heads/gh-readonly-queue/main/pr-3891-${"c".repeat(40)}`), 3891);
  assert.equal(prNumberFromQueueRef("refs/pull/3891/merge"), null);
  assert.equal(artifactNameForTree("d".repeat(40)), `ci-tree-${"d".repeat(40)}`);
  assert.throws(() => artifactNameForTree("HEAD"));
});

// The reusable jobs in the lib must be exactly the jobs ci.yml gates on `reuse`.
test("ci.yml gates exactly the always-on jobs the lib checks, and fails closed if changes fails", () => {
  const ci = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  const jobs = {};
  const heads = [...ci.matchAll(/^  ([a-z0-9-]+):\n/gm)];
  heads.forEach((m, i) => { jobs[m[1]] = ci.slice(m.index, heads[i + 1]?.index ?? ci.length); });
  const GATE = "    if: ${{ !cancelled() && (needs.changes.result != 'success' || needs.changes.outputs.reuse != 'true') }}\n";
  const gated = Object.keys(jobs).filter((n) => jobs[n].includes(GATE)).sort();
  assert.deepEqual(gated, ["backend-light-tests", "backend-typecheck", "e2e-contract", "file-size", "lint"]);
  // `frontend` is the required roll-up: a failed light test must stop a merge there.
  assert.match(jobs.frontend, /needs: \[[^\]]*\bbackend-light-tests\b/);
  assert.match(jobs.frontend, /ok backend-light-tests "\$\{\{ needs\.backend-light-tests\.result \}\}"/);
  for (const rollup of ["backend", "frontend"]) {
    assert.match(jobs[rollup], /needs: \[changes, /, `${rollup} roll-up needs changes`);
    assert.match(jobs[rollup], /must_succeed changes "\$\{\{ needs\.changes\.result \}\}"/, `${rollup} roll-up requires changes to succeed`);
  }
});

const SHA = "e".repeat(40);
const queued = (over = {}) => green({ id: 50, event: "merge_group", head_sha: SHA, ...over });
const release = (over = {}) => {
  const d = decideReleaseReuse({ sha: SHA, queueRuns: [queued()], prHeadSha: HEAD, prRuns: [], ...over });
  return [d.backend, d.frontend];
};

test("a release skips only the tests that passed on this very commit", () => {
  assert.deepEqual(release(), [true, true]);
  assert.deepEqual(release({ queueRuns: [] }), [false, false], "no queue run");
  for (const over of [{ head_sha: HEAD }, { event: "pull_request" }, { status: "in_progress", conclusion: null }, { conclusion: "failure" }, { path: ".github/workflows/deploy.yml" }]) {
    assert.deepEqual(release({ queueRuns: [queued(over)] }), [false, false], JSON.stringify(over));
  }
  const oneRed = [...SHARED, ...BACKEND.filter((j) => j.name !== "backend-tests (2)"), job("backend-tests (2)", "failure"), ...FRONTEND];
  assert.deepEqual(release({ queueRuns: [queued({ jobs: oneRed })] }), [false, true]);
});

test("a queue run that reused the PR run needs that PR run as the proof", () => {
  const skipped = queued({ jobs: [job("changes"), job("backend-light-tests", "skipped"), job("backend-tests", "skipped"), job("frontend-tests", "skipped")] });
  assert.deepEqual(release({ queueRuns: [skipped] }), [false, false]);
  assert.deepEqual(release({ queueRuns: [skipped], prRuns: [green()] }), [true, true]);
  assert.deepEqual(release({ queueRuns: [skipped], prRuns: [green({ head_sha: "b".repeat(40) })] }), [false, false], "another PR's run");
  assert.deepEqual(release({ queueRuns: [skipped], prRuns: [green({ jobs: [...SHARED, ...FRONTEND] })] }), [false, true]);
});
