import { describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import {
  AMENDMENTS_KEY, AMENDMENTS_STEP, BACKUP_FILE, BACKUP_NOT_SET_UP_STEP, BACKUP_PARTLY_SET_UP_STEP, BACKUP_UPLOAD_STEP, GITHUB_CHECKS, READING_MAX_AGE_MS,
  amendmentsRun, githubCheckRows, readGithubChecks, storedGithubReading,
} from "./githubChecks";

const NOW = Date.parse("2027-01-02T04:00:00Z");
const H = 3_600_000;
const ago = (h: number) => new Date(NOW - h * H).toISOString();

const envWith = (store = new Map<string, string>()) => ({
  GITHUB_TOKEN: "t",
  SESSION_CACHE: {
    get: async (k: string) => (store.has(k) ? JSON.parse(store.get(k)!) as unknown : null),
    put: async (k: string, v: string) => void store.set(k, v),
  },
}) as unknown as Env;

type Run = { id: number; conclusion: string; created_at: string };
function githubAnswers(of: { runs: (file: string) => Run[] | null; uploadStep: string | null; steps?: string[]; stepsEnd?: string }) {
  return vi.fn(async (url: string) => {
    if (url.includes("/jobs")) {
      const done = (of.steps ?? []).map((name) => ({ name, conclusion: of.stepsEnd ?? "success" }));
      return Response.json({ jobs: [{ steps: done }, { steps: of.uploadStep ? [{ name: BACKUP_UPLOAD_STEP, conclusion: of.uploadStep }] : [] }] });
    }
    const file = /workflows\/([^/]+)\/runs/.exec(url)![1]!;
    const runs = of.runs(file);
    return runs ? Response.json({ workflow_runs: runs }) : new Response("no", { status: 403 });
  }) as unknown as typeof fetch;
}
const good: Run[] = [{ id: 1, conclusion: "success", created_at: ago(5) }];
const rowsAfter = async (env: Env) => Object.fromEntries(githubCheckRows(await storedGithubReading(env), true, NOW).map((r) => [r.key, r]));

describe("the nightly copy of the database", () => {
  const backupAfter = async (of: { conclusion: string; uploadStep: string | null; steps?: string[]; stepsEnd?: string }, env = envWith()) => {
    await readGithubChecks(env, NOW, githubAnswers({ runs: () => [{ id: 1, conclusion: of.conclusion, created_at: ago(5) }], uploadStep: of.uploadStep, steps: of.steps, stepsEnd: of.stepsEnd }));
    return (await rowsAfter(env))[BACKUP_FILE];
  };

  it("was never set up: critical, for the nightly run that fails, a run by hand, and a run from before this release", async () => {
    const alarm = { verdict: "critical", reason: "Not set up. No copy of our own is kept outside Supabase", last_good_at: null };
    expect(await backupAfter({ conclusion: "failure", uploadStep: null, steps: [BACKUP_NOT_SET_UP_STEP], stepsEnd: "failure" })).toMatchObject(alarm);
    expect(await backupAfter({ conclusion: "success", uploadStep: null, steps: [BACKUP_NOT_SET_UP_STEP] })).toMatchObject(alarm);
    expect(await backupAfter({ conclusion: "success", uploadStep: "skipped" })).toMatchObject(alarm);
  });

  it("is only partly set up: critical, whether that run failed or was started by hand", async () => {
    const alarm = { verdict: "critical", reason: "Only partly set up: some settings are missing. No copy of our own is kept outside Supabase" };
    expect(await backupAfter({ conclusion: "failure", uploadStep: null, steps: [BACKUP_PARTLY_SET_UP_STEP], stepsEnd: "failure" })).toMatchObject(alarm);
    expect(await backupAfter({ conclusion: "success", uploadStep: null, steps: [BACKUP_PARTLY_SET_UP_STEP] })).toMatchObject(alarm);
  });

  it("stored copies before and has lost some of its settings: critical", async () => {
    const env = envWith();
    await backupAfter({ conclusion: "success", uploadStep: "success" }, env);
    expect(await backupAfter({ conclusion: "success", uploadStep: null, steps: [BACKUP_PARTLY_SET_UP_STEP] }, env)).toMatchObject({ verdict: "critical" });
  });

  it("is set up and failed or stored nothing: critical", async () => {
    expect(await backupAfter({ conclusion: "failure", uploadStep: "skipped" })).toMatchObject({ verdict: "critical", reason: "The last run failed, so no copy was stored" });
    expect(await backupAfter({ conclusion: "success", uploadStep: null })).toMatchObject({ verdict: "critical", reason: "The last run stored no copy" });
  });

  it("stored copies before and has lost its settings: critical", async () => {
    const env = envWith();
    await backupAfter({ conclusion: "success", uploadStep: "success" }, env);
    expect(await backupAfter({ conclusion: "success", uploadStep: null, steps: [BACKUP_NOT_SET_UP_STEP] }, env)).toMatchObject({ verdict: "critical", last_good_at: ago(5) });
  });

  it("is ok once the copy was stored, and that date is kept when later nights fail", async () => {
    const env = envWith();
    await readGithubChecks(env, NOW, githubAnswers({ runs: () => good, uploadStep: "success" }));
    expect((await rowsAfter(env))[BACKUP_FILE]).toMatchObject({ verdict: "ok", last_good_at: ago(5) });
    await readGithubChecks(env, NOW, githubAnswers({ runs: () => [{ id: 2, conclusion: "failure", created_at: ago(1) }], uploadStep: null }));
    expect((await rowsAfter(env))[BACKUP_FILE]).toMatchObject({ verdict: "critical", last_good_at: ago(5) });
  });
});

describe("the other checks", () => {
  it("warn when the last run failed or is late; a cancelled run is passed over", async () => {
    const env = envWith();
    await readGithubChecks(env, NOW, githubAnswers({
      uploadStep: "success",
      runs: (file) => {
        if (file === "mirror-sentinel.yml") return [{ id: 3, conclusion: "cancelled", created_at: ago(1) }, { id: 4, conclusion: "failure", created_at: ago(2) }];
        return file === "do-link-sentinel.yml" ? [{ id: 5, conclusion: "success", created_at: ago(30) }] : good;
      },
    }));
    const rows = await rowsAfter(env);
    expect(rows["mirror-sentinel.yml"]).toMatchObject({ verdict: "warning", last_run_at: ago(2) });
    expect(rows["do-link-sentinel.yml"]).toMatchObject({ verdict: "warning", reason: "Late: last run 30 h ago" });
    expect(rows["pos2990-vendor-drift.yml"]).toMatchObject({ verdict: "ok" });
  });

  it("the 2990 order changes are neutral while they are not compared, and judged like the orders once they are", async () => {
    const env = envWith();
    await readGithubChecks(env, NOW, githubAnswers({ uploadStep: null, runs: () => good }));
    expect((await rowsAfter(env))[AMENDMENTS_KEY]).toMatchObject({ verdict: "off", reason: "Not set up" });
    await readGithubChecks(env, NOW, githubAnswers({ uploadStep: null, steps: [AMENDMENTS_STEP], runs: () => good }));
    expect((await rowsAfter(env))[AMENDMENTS_KEY]).toMatchObject({ verdict: "ok" });
    await readGithubChecks(env, NOW, githubAnswers({ uploadStep: null, steps: [AMENDMENTS_STEP], runs: () => [{ id: 9, conclusion: "failure", created_at: ago(1) }] }));
    expect((await rowsAfter(env))[AMENDMENTS_KEY]).toMatchObject({ verdict: "warning" });
  });

  it("a run that broke off early does not turn the 2990 order changes into Not set up", () => {
    const compare = (conclusion: string) => ({ name: AMENDMENTS_STEP, conclusion });
    expect(amendmentsRun([{ name: "Install", conclusion: "failure" }, compare("skipped")], "failure")).toBeNull();
    expect(amendmentsRun([], "failure")).toBeNull();
    expect(amendmentsRun([{ name: "Install", conclusion: "success" }, compare("skipped")], "failure")).toBe("none");
    expect(amendmentsRun([{ name: "Install", conclusion: "success" }, compare("success")], "failure")).toBe("all");
  });

  it("read as not measured when GitHub did not answer or the reading is old", async () => {
    const env = envWith();
    await readGithubChecks(env, NOW, githubAnswers({ uploadStep: "success", runs: (f) => (f === "mirror-sentinel.yml" ? null : good) }));
    expect((await rowsAfter(env))["mirror-sentinel.yml"]).toMatchObject({ measured: false, verdict: "warning", reason: "Not measured" });
    const old = githubCheckRows(await storedGithubReading(env), true, NOW + READING_MAX_AGE_MS + 1);
    expect(old.every((r) => !r.measured && r.verdict === "warning")).toBe(true);
  });

  it("are neutral without the GitHub key and before the first reading", () => {
    const verdicts = (hasKey: boolean) => githubCheckRows(null, hasKey, NOW).map((r) => r.verdict);
    expect(verdicts(false)).toEqual(GITHUB_CHECKS.map(() => "off"));
    expect(verdicts(true)).toEqual(GITHUB_CHECKS.map(() => "off"));
    expect(githubCheckRows(null, false, NOW)[0]!.reason).toContain("Not set up");
  });

  it("the run fails when GitHub answered for none of them, and does nothing without the key", async () => {
    await expect(readGithubChecks(envWith(), NOW, githubAnswers({ uploadStep: null, runs: () => null }))).rejects.toThrow("GitHub did not answer");
    expect(await readGithubChecks({} as Env, NOW, githubAnswers({ uploadStep: null, runs: () => good }))).toEqual({ skipped: true });
  });
});
