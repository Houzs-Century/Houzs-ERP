import type { Env } from "../types";
import { startGithubWorkflow, type WorkflowStart } from "./github-workflow";

/** Starts the mail-sync GitHub workflow (Gmail IMAP -> Mail Center). GitHub's own
 *  `*\/5` schedule really fires every 6-9 h, so the worker's 5-minute cron asks
 *  for a run instead. The workflow's concurrency group keeps runs from overlapping. */
export const triggerMailSync = (env: Env): Promise<WorkflowStart> => startGithubWorkflow(env, "mail-sync.yml");
