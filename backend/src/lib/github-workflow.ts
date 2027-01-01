import type { Env } from "../types";

export type WorkflowStart = { skipped: true } | { ok: boolean; status: number };

/** Asks GitHub to run a workflow on main. GitHub's own schedules start hours late, so the worker's cron asks
 *  instead. No-op until the GITHUB_TOKEN secret (Actions: write on the repo) is set. */
export async function startGithubWorkflow(env: Env, file: string): Promise<WorkflowStart> {
  if (!env.GITHUB_TOKEN) return { skipped: true };
  const repo = env.GITHUB_REPO || "Houzs-Century/Houzs-ERP";
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${file}/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "houzs-erp-worker",
    },
    body: JSON.stringify({ ref: "main" }),
  });
  return { ok: res.ok, status: res.status };
}

/** Starts the deploy watchdog. A refusal throws, so System Health shows the job as failed: nothing else
 *  notices a watchdog that does not start. */
export async function triggerDeployWatchdog(env: Env): Promise<WorkflowStart> {
  const started = await startGithubWorkflow(env, "deploy-watchdog.yml");
  if ("ok" in started && !started.ok) throw new Error(`GitHub did not start the deploy watchdog (HTTP ${started.status})`);
  return started;
}
