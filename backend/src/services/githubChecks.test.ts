import { describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { BACKUP_FILE, BACKUP_UPLOAD_STEP, GITHUB_CHECKS, READING_MAX_AGE_MS, githubCheckRows, readGithubChecks, storedGithubReading } from "./githubChecks";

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
function githubAnswers(of: { runs: (file: string) => Run[] | null; uploadStep: string | null }) {
  return vi.fn(async (url: string) => {
    if (url.includes("/jobs")) return Response.json({ jobs: [{ steps: of.uploadStep ? [{ name: BACKUP_UPLOAD_STEP, conclusion: of.uploadStep }] : [] }] });
    const file = /workflows\/([^/]+)\/runs/.exec(url)![1]!;
    const runs = of.runs(file);
    return runs ? Response.json({ workflow_runs: runs }) : new Response("no", { status: 403 });
  }) as unknown as typeof fetch;
}
const good: Run[] = [{ id: 1, conclusion: "success", created_at: ago(5) }];
const rowsAfter = async (env: Env) => Object.fromEntries(githubCheckRows(await storedGithubReading(env), NOW).map((r) => [r.file, r]));

describe("the nightly copy of the database", () => {
  it("a green run that stored nothing is critical", async () => {
    for (const uploadStep of ["skipped", null]) {
      const env = envWith();
      await readGithubChecks(env, NOW, githubAnswers({ runs: () => good, uploadStep }));
      expect((await rowsAfter(env))[BACKUP_FILE]).toMatchObject({ verdict: "critical", measured: true, last_good_at: null, reason: "The last run stored no copy" });
    }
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

  it("read as not measured when GitHub did not answer, the reading is old, or there is none", async () => {
    const env = envWith();
    await readGithubChecks(env, NOW, githubAnswers({ uploadStep: "success", runs: (f) => (f === "mirror-sentinel.yml" ? null : good) }));
    expect((await rowsAfter(env))["mirror-sentinel.yml"]).toMatchObject({ measured: false, verdict: "warning", reason: "Not measured" });
    const old = githubCheckRows(await storedGithubReading(env), NOW + READING_MAX_AGE_MS + 1);
    expect(old.every((r) => !r.measured && r.verdict === "warning")).toBe(true);
    expect(githubCheckRows(null, NOW).map((r) => r.reason)).toEqual(GITHUB_CHECKS.map(() => "Not measured"));
  });

  it("the run fails when GitHub answered for none of them, and does nothing without the key", async () => {
    await expect(readGithubChecks(envWith(), NOW, githubAnswers({ uploadStep: null, runs: () => null }))).rejects.toThrow("GitHub did not answer");
    expect(await readGithubChecks({} as Env, NOW, githubAnswers({ uploadStep: null, runs: () => good }))).toEqual({ skipped: true });
  });
});
