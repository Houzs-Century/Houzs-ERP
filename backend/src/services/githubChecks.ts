import type { Env } from "../types";
import { setUpVerdict, type SetUp, type Verdict } from "./jobHealth";

const KV_KEY = "health:github-checks";
const TIMEOUT_MS = 10_000;
const HOUR_MS = 3_600_000;
/** A reading older than this says nothing about now. */
export const READING_MAX_AGE_MS = 3 * HOUR_MS;
export const BACKUP_FILE = "nightly-db-backup.yml";
export const BACKUP_UPLOAD_STEP = "Upload the encrypted files to R2";

export const BACKUP_NOT_SET_UP_STEP = "Not set up, nothing stored";
export const BACKUP_PARTLY_SET_UP_STEP = "Only partly set up, nothing stored";
export const MIRROR_FILE = "mirror-sentinel.yml";
export const AMENDMENTS_KEY = "2990-amendments";
export const AMENDMENTS_STEP = "Compare the 2990 order changes";

const ownFile = (file: string, label: string, lateAfterH: number) => ({ key: file, file, label, lateAfterH });

/** The daily and hourly checks that run on GitHub. lateAfterH allows for GitHub starting scheduled work hours late. */
export const GITHUB_CHECKS: ReadonlyArray<{ key: string; file: string; label: string; lateAfterH: number }> = [
  ownFile(BACKUP_FILE, "Nightly copy of the database", 36),
  ownFile(MIRROR_FILE, "2990 orders match between the two systems", 24),
  { key: AMENDMENTS_KEY, file: MIRROR_FILE, label: "2990 order changes match between the two systems", lateAfterH: 24 },
  ownFile("do-link-sentinel.yml", "Delivery orders keep their sales order", 24),
  ownFile("check-2990-retail-price-sentinel.yml", "2990 selling prices", 36),
  ownFile("check-do-out-unconsumed-lot.yml", "Delivered goods left the stock", 36),
  ownFile("diag-po-receipt-drift.yml", "Received quantity on purchase orders", 36),
  ownFile("nightly-restamp-so-cost.yml", "Product cost on sales orders", 36),
  ownFile("pos2990-vendor-drift.yml", "2990 commission rules", 36),
];

export type CheckReading = {
  key: string;
  read: boolean;
  set_up: SetUp;
  last_run_at: string | null;
  last_result: string | null;
  last_good_at: string | null;
};

export type GithubReading = { read_at: string; checks: CheckReading[] };

export type GithubCheckRow = {
  key: string;
  label: string;
  last_run_at: string | null;
  last_good_at: string | null;
  measured: boolean;
  verdict: Verdict;
  reason: string;
};

type Run = { id: number; conclusion: string | null; created_at: string };

async function github<T>(env: Env, path: string, fetchFn: typeof fetch): Promise<T | null> {
  const repo = env.GITHUB_REPO || "Houzs-Century/Houzs-ERP";
  try {
    const res = await fetchFn(`https://api.github.com/repos/${repo}/actions/${path}`, {
      headers: { Authorization: `Bearer ${env.GITHUB_TOKEN}`, Accept: "application/vnd.github+json", "User-Agent": "houzs-erp-worker" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[github-checks] ${path.split("?")[0]}: HTTP ${res.status}`);
      return null;
    }
    return await res.json<T>();
  } catch (e) {
    console.error(`[github-checks] ${path.split("?")[0]}:`, (e as Error).message);
    return null;
  }
}

type Step = { name: string; conclusion: string | null };

async function stepsOf(env: Env, runId: number, fetchFn: typeof fetch): Promise<Step[] | null> {
  const r = await github<{ jobs: Array<{ steps?: Step[] }> }>(env, `runs/${runId}/jobs`, fetchFn);
  return r && r.jobs.flatMap((j) => j.steps ?? []);
}

/** Pure: what the steps of one backup run say. A "set up" step that ran names the state whether it passed (a run started
 *  by hand) or failed (the nightly run, which fails when nothing is set up). A run from before those steps existed skipped
 *  the upload and finished green when its settings were missing. */
export function backupRun(steps: Step[], conclusion: string | null): { stored: boolean; setUp: SetUp } {
  const ended = (name: string) => steps.find((s) => s.name === name)?.conclusion ?? null;
  const ran = (name: string) => ended(name) === "success" || ended(name) === "failure";
  if (ended(BACKUP_UPLOAD_STEP) === "success") return { stored: true, setUp: "all" };
  if (ran(BACKUP_PARTLY_SET_UP_STEP)) return { stored: false, setUp: "part" };
  const skippedGreen = conclusion === "success" && ended(BACKUP_UPLOAD_STEP) === "skipped";
  return { stored: false, setUp: ran(BACKUP_NOT_SET_UP_STEP) || skippedGreen ? "none" : "all" };
}

export function amendmentsRun(steps: Step[], conclusion: string | null): SetUp | null {
  const at = steps.findIndex((s) => s.name === AMENDMENTS_STEP);
  if (at < 0) return conclusion === "success" ? "none" : null;
  if (steps[at]!.conclusion === "success") return "all";
  return steps.slice(0, at).every((s) => s.conclusion === "success") ? "none" : null;
}

async function readCheck(env: Env, of: (typeof GITHUB_CHECKS)[number], before: CheckReading | undefined, fetchFn: typeof fetch): Promise<CheckReading> {
  const known = before?.last_good_at ?? null;
  const unread: CheckReading = { key: of.key, read: false, set_up: "all", last_run_at: null, last_result: null, last_good_at: known };
  const r = await github<{ workflow_runs: Run[] }>(env, `workflows/${of.file}/runs?status=completed&branch=main&per_page=10`, fetchFn);
  if (!r) return unread;
  const runs = r.workflow_runs.filter((x) => x.conclusion !== "cancelled" && x.conclusion !== "skipped");
  const last = runs.at(0);
  const good = runs.find((x) => x.conclusion === "success");
  const reading: CheckReading = {
    ...unread, read: true, last_run_at: last?.created_at ?? null, last_result: last?.conclusion ?? null, last_good_at: good?.created_at ?? known,
  };
  if (!last || (of.key !== BACKUP_FILE && of.key !== AMENDMENTS_KEY)) return reading;

  const steps = await stepsOf(env, last.id, fetchFn);
  if (steps === null) return unread;
  if (of.key === AMENDMENTS_KEY) {
    const setUp = amendmentsRun(steps, last.conclusion);
    return {
      ...reading, set_up: setUp ?? before?.set_up ?? "all", last_good_at: setUp === "all" && last.conclusion === "success" ? last.created_at : known,
    };
  }
  const newest = backupRun(steps, last.conclusion);
  if (newest.stored) return { ...reading, last_good_at: last.created_at };
  const green = good && good !== last ? await stepsOf(env, good.id, fetchFn) : [];
  if (green === null) return unread;
  return {
    ...reading,
    set_up: newest.setUp,
    last_result: last.conclusion === "success" ? "nothing_stored" : last.conclusion,
    last_good_at: good && backupRun(green, good.conclusion).stored ? good.created_at : known,
  };
}

/** The 30-minute job: asks GitHub how each check went and keeps one small note, so no screen asks GitHub itself. */
export async function readGithubChecks(env: Env, nowMs: number, fetchFn: typeof fetch): Promise<{ skipped: true } | { read: number; of: number }> {
  if (!env.GITHUB_TOKEN || !env.SESSION_CACHE) return { skipped: true };
  const before = await env.SESSION_CACHE.get<GithubReading>(KV_KEY, "json");
  const checks = await Promise.all(
    GITHUB_CHECKS.map((c) => readCheck(env, c, before?.checks.find((b) => b.key === c.key), fetchFn)),
  );
  const read = checks.filter((c) => c.read).length;
  if (read === 0) throw new Error("GitHub did not answer for any of the checks");
  await env.SESSION_CACHE.put(KV_KEY, JSON.stringify({ read_at: new Date(nowMs).toISOString(), checks } satisfies GithubReading));
  return { read, of: checks.length };
}

export async function storedGithubReading(env: Pick<Env, "SESSION_CACHE">): Promise<GithubReading | null> {
  return env.SESSION_CACHE ? env.SESSION_CACHE.get<GithubReading>(KV_KEY, "json") : null;
}

const hoursAgo = (iso: string, nowMs: number) => Math.round((nowMs - Date.parse(iso)) / HOUR_MS);

function judge(of: (typeof GITHUB_CHECKS)[number], c: CheckReading, nowMs: number): { verdict: Verdict; reason: string } {
  const backup = of.key === BACKUP_FILE;
  const bad: Verdict = backup ? "critical" : "warning";
  const missing = setUpVerdict(c.set_up, c.last_good_at !== null);
  if (missing) {
    if (!backup) return missing;
    return { verdict: "critical", reason: `${missing.reason}. No copy of our own is kept outside Supabase` };
  }
  if (c.last_result === "nothing_stored") return { verdict: bad, reason: "The last run stored no copy" };
  if (c.last_result !== "success") {
    return { verdict: bad, reason: c.last_result === null ? "No finished run found" : backup ? "The last run failed, so no copy was stored" : "The last run failed or found a difference" };
  }
  const age = c.last_run_at ? hoursAgo(c.last_run_at, nowMs) : null;
  if (age === null || age > of.lateAfterH) return { verdict: bad, reason: `Late: last run ${age ?? "?"} h ago` };
  return { verdict: "ok", reason: "" };
}

/** Pure: one row per check. What GitHub did not tell us reads "Not measured", never as a good result. Without a GitHub key,
 *  or before the first reading, there is nothing to judge yet; if that first reading fails, its own job says so. */
export function githubCheckRows(reading: GithubReading | null, hasKey: boolean, nowMs: number): GithubCheckRow[] {
  const fresh = reading !== null && nowMs - Date.parse(reading.read_at) <= READING_MAX_AGE_MS;
  return GITHUB_CHECKS.map((of) => {
    const c = reading?.checks.find((x) => x.key === of.key);
    const measured = fresh && c?.read === true;
    const blank = reading !== null
      ? { verdict: "warning" as const, reason: "Not measured" }
      : { verdict: "off" as const, reason: hasKey ? "The first reading comes within 30 minutes" : "Not set up: the system has no key to ask GitHub" };
    return {
      key: of.key,
      label: of.label,
      last_run_at: c?.last_run_at ?? null,
      last_good_at: c?.last_good_at ?? null,
      measured,
      ...(measured ? judge(of, c, nowMs) : blank),
    };
  });
}
