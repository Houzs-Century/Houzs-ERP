#!/usr/bin/env node
// Runs in deploy.yml's `changes` job. Writes backend_proved / frontend_proved to
// $GITHUB_OUTPUT when this exact commit already passed those tests in the merge queue.
// Any error writes NOTHING, so every test runs. Rules: scripts/lib/ci-queue-reuse.mjs.
import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { artifactNameForTree, decideReleaseReuse, prNumberFromQueueRef } from "./lib/ci-queue-reuse.mjs";

const repo = process.env.GITHUB_REPOSITORY;
const token = process.env.GH_TOKEN;
const sha = process.env.GITHUB_SHA;

async function api(path) {
  const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
    headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

const withJobs = async (run) => {
  const { jobs } = await api(`actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
  return { ...run, jobs: jobs.map((j) => ({ name: j.name, conclusion: j.conclusion })) };
};

try {
  const found = (await api(`actions/workflows/ci.yml/runs?head_sha=${sha}&event=merge_group&per_page=20`)).workflow_runs;
  const queueRuns = await Promise.all(found.map(withJobs));
  const pr = found.map((r) => prNumberFromQueueRef(`refs/heads/${r.head_branch}`)).find(Boolean) ?? null;
  const prHeadSha = pr ? (await api(`pulls/${pr}`)).head.sha : null;
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
  const { artifacts } = await api(`actions/artifacts?name=${artifactNameForTree(tree)}&per_page=100`);
  const ids = [...new Set(artifacts.filter((a) => !a.expired).map((a) => a.workflow_run?.id).filter(Boolean))];
  const prRuns = await Promise.all(ids.map(async (id) => withJobs(await api(`actions/runs/${id}`))));
  const d = decideReleaseReuse({ sha, queueRuns, prHeadSha, prRuns });
  for (const r of d.reasons) console.log(r);
  const say = (ok) => (ok ? "already passed on this commit" : "run again");
  console.log(`::notice title=release tests::backend ${say(d.backend)}, frontend ${say(d.frontend)}`);
  appendFileSync(process.env.GITHUB_OUTPUT, `backend_proved=${d.backend}\nfrontend_proved=${d.frontend}\n`);
} catch (e) {
  console.log(`::warning title=release tests::lookup failed, running every test: ${e.message}`);
}
