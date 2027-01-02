import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import type { JobRow, QueueRow } from "./healthMeasures";

vi.mock("../db/client", () => ({
  getDb: () => {
    throw new Error("no database in tests");
  },
}));

const {
  HEALTH_HUB_JOB,
  aiCheck,
  aiFailureReason,
  buildHealthReport,
  crashCheck,
  databaseCheck,
  databaseMemoryCheck,
  databaseSizeCheck,
  emailCheck,
  loginsCheck,
  servicesCheck,
  trafficCheck,
  healthProblems,
  jobsCheck,
  queuesCheck,
  githubCheckCards,
  sendHealthReportToHub,
} = await import("./healthHub");
const { hubTarget } = await import("./itHub");
const { GITHUB_CHECKS, githubCheckRows } = await import("./githubChecks");
const { workingDay } = await import("./workingDay");

const NOW = Date.parse("2026-11-08T10:00:00Z");

const job = (over: Partial<JobRow>): JobRow => ({
  job: "so-pull",
  cadence_min: 5,
  last_start: "2026-11-08T09:58:00.000Z",
  last_status: "ok",
  last_good_at: null,
  last_error: null,
  failure_24h: null,
  duration_ms: 100,
  runs_24h: 288,
  failures_24h: 0,
  verdict: "ok",
  reason: "",
  ...over,
});

const queue = (over: Partial<Extract<QueueRow, { ok: true }>>): QueueRow => ({
  name: "autocount_outbox",
  label: "AutoCount write-back",
  ok: true,
  waiting: 0,
  failed: 0,
  refused: 0,
  older: 0,
  oldest_waiting_min: null,
  last_success_at: null,
  closable: true,
  listed: false,
  verdict: "ok",
  reason: "",
  ...over,
});

const ENV_OK = {
  IT_HUB_URL: "https://hub.example/",
  IT_HUB_AI_USAGE_COMPANY: "houzs",
  IT_HUB_API_KEY_HOUZS: " hub-key ",
} as unknown as Env;

describe("hubTarget", () => {
  it("needs the address, a valid company code and that company's key", () => {
    expect(hubTarget({} as Env)).toBeNull();
    expect(hubTarget({ IT_HUB_URL: "https://hub.example" } as Env)).toBeNull();
    expect(hubTarget({ IT_HUB_URL: "https://hub.example", IT_HUB_AI_USAGE_COMPANY: "HOUZS" } as Env)).toBeNull();
    expect(hubTarget({ IT_HUB_URL: "https://hub.example", IT_HUB_AI_USAGE_COMPANY: "../X", IT_HUB_API_KEY_X: "k" } as unknown as Env)).toBeNull();
    expect(hubTarget(ENV_OK)).toEqual({ base: "https://hub.example", key: "hub-key" });
  });
});

describe("emailCheck", () => {
  const outbox = (over: Partial<Extract<QueueRow, { ok: true }>>) => queue({ name: "email_outbox", label: "Email outbox", ...over });

  it("is red without the mail key, whatever the queue says", () => {
    expect(emailCheck(outbox({}), false)).toMatchObject({ key: "email", status: "critical", value: "No key" });
  });

  it("uses the Waiting queues verdict for the backlog", () => {
    expect(emailCheck(outbox({ waiting: 2 }), true)).toMatchObject({ status: "ok", value: "OK", summary: "2 waiting, 0 failed for good" });
    expect(
      emailCheck(outbox({ waiting: 7, oldest_waiting_min: 45, verdict: "warning", reason: "Oldest waiting item is 45 min old" }), true),
    ).toMatchObject({ status: "warning", value: "7", summary: "Oldest waiting item is 45 min old" });
  });

  it("names older failures without a warning", () => {
    expect(emailCheck(outbox({ older: 1800 }), true)).toMatchObject({ status: "ok", summary: "0 waiting, 0 failed for good, 1800 older" });
  });

  it("says when the outbox could not be read", () => {
    expect(emailCheck({ name: "email_outbox", label: "Email outbox", ok: false, error: "boom" }, true)).toMatchObject({ status: "critical", summary: "Could not be checked." });
    expect(emailCheck(undefined, true).status).toBe("critical");
  });
});

describe("jobsCheck", () => {
  it("is green when every job is on time", () => {
    expect(jobsCheck([job({}), job({ job: "keepwarm" })])).toMatchObject({ status: "ok", value: "Running", summary: "2 jobs on time" });
  });

  it("names critical jobs first, then warnings, and leaves its own job out", () => {
    const c = jobsCheck([
      job({ job: "po-pull", verdict: "warning", reason: "1 failed run(s) in 24h; last run ok" }),
      job({ job: "so-pull", verdict: "critical", reason: "Last run failed" }),
      job({ job: HEALTH_HUB_JOB, verdict: "critical", reason: "Last run failed" }),
    ]);
    expect(c).toMatchObject({ status: "critical", value: "2 of 2", summary: "so-pull: Last run failed", detail: "po-pull: 1 failed run(s) in 24h; last run ok" });
  });
});

describe("queuesCheck", () => {
  it("ignores the email outbox, which has its own card", () => {
    const c = queuesCheck([
      queue({ name: "email_outbox", label: "Email outbox", verdict: "critical", reason: "old" }),
      queue({ waiting: 3 }),
    ]);
    expect(c).toMatchObject({ status: "ok", summary: "3 waiting across 1 queue" });
  });

  it("counts neither a transfer that was never set up nor older failures", () => {
    expect(queuesCheck([queue({ verdict: "off", reason: "Not set up" }), queue({ older: 1800 })])).toMatchObject({ status: "ok" });
  });

  it("turns red for a critical or unreadable queue", () => {
    expect(queuesCheck([queue({ verdict: "warning", reason: "2 failed for good" })])).toMatchObject({ status: "warning", summary: "AutoCount write-back: 2 failed for good" });
    expect(queuesCheck([{ name: "scan_jobs", label: "Document scans (OCR)", ok: false, error: "x" }])).toMatchObject({ status: "critical", summary: "Document scans (OCR): could not be checked" });
  });
});

describe("aiCheck", () => {
  const stats = (over: Partial<{ lastSuccessAt: string | null; lastFailureAt: string | null; attempts24h: number; failures24h: number }>) => ({
    lastSuccessAt: "2026-11-08T09:50:00.000Z",
    lastFailureAt: null,
    attempts24h: 10,
    failures24h: 0,
    ...over,
  });

  it("is red without the Anthropic key", () => {
    expect(aiCheck(stats({}), [], false, NOW)).toMatchObject({ status: "critical", value: "No key" });
  });

  it("is idle with no calls", () => {
    expect(aiCheck(stats({ attempts24h: 0, lastSuccessAt: null }), [], true, NOW)).toMatchObject({ status: "ok", value: "Idle" });
  });

  it("is working when the newest call succeeded, even after earlier failures", () => {
    const c = aiCheck(
      stats({ failures24h: 1, lastFailureAt: "2026-11-08T08:00:00.000Z" }),
      [{ feature: "scan_so", model: "claude-sonnet-4-6", total: 10, failed: 1, latestOk: true, latestStatus: 200, latestError: null }],
      true,
      NOW,
    );
    expect(c).toMatchObject({ status: "ok", value: "Working", summary: "10 calls in 24h, 1 failed but working since", detail: "Models: claude-sonnet-4-6" });
  });

  it("names the failing feature and model with the reason, as the Services panel judges it", () => {
    const c = aiCheck(
      stats({ failures24h: 3, lastFailureAt: "2026-11-08T09:55:00.000Z" }),
      [
        { feature: "scan_so", model: "claude-sonnet-4-6", total: 5, failed: 3, latestOk: false, latestStatus: 401, latestError: "unauthorized" },
        { feature: "assistant", model: "claude-opus-4-6", total: 5, failed: 0, latestOk: true, latestStatus: 200, latestError: null },
      ],
      true,
      NOW,
    );
    expect(c).toMatchObject({
      status: "critical",
      value: "Problem",
      summary: "scan_so, claude-sonnet-4-6: 3 of 5 failed in 24h. Key wrong, expired or not allowed",
    });
  });
});

describe("aiFailureReason", () => {
  it("maps the statuses the sisters map", () => {
    expect(aiFailureReason(403)).toBe("Key wrong, expired or not allowed");
    expect(aiFailureReason(404)).toBe("Model not available");
    expect(aiFailureReason(429)).toBe("Rate limit reached");
    expect(aiFailureReason(529)).toBe("Anthropic overloaded");
    expect(aiFailureReason(502)).toBe("Anthropic error 502");
    expect(aiFailureReason(null)).toBe("Could not reach Anthropic");
  });
});

describe("crashCheck", () => {
  it("is green with no crash, a warning for a few users, critical from five", () => {
    expect(crashCheck({ users: 0, pages: 0, top: null })).toMatchObject({ key: "crashes", status: "ok", value: "None" });
    expect(crashCheck({ users: 4, pages: 1, top: "/scm/grns" })).toMatchObject({
      status: "warning", summary: "4 users saw a crashed screen on 1 page in 24h", detail: "Most often: /scm/grns",
    });
    expect(crashCheck({ users: 5, pages: 2, top: null }).status).toBe("critical");
  });
});

describe("loginsCheck", () => {
  it("carries the panel's verdict and no account name", () => {
    const c = loginsCheck({ verdict: "critical", failed_24h: 41, rate_limited_24h: 6 });
    expect(c).toMatchObject({ key: "logins", status: "critical", value: "41", summary: "41 failed sign-ins in 24h, 6 stopped by the rate limit" });
    expect(JSON.stringify(c)).not.toContain("@");
  });
});

describe("databaseCheck", () => {
  const ok = { ok: true as const, verdict: "ok" as const, value: 20, maxConnections: 90, poolerCap: 60, accounts: [{ account: "postgres", used: 10 }] };
  const server = { ok: true as const, verdict: "ok" as const, value: 12, startedAt: "2026-11-01T06:29:40Z", restartedRecently: false };
  it("takes the worst verdict", () => {
    expect(databaseCheck({ server, longTransactions: ok, lockWaits: ok, connections: ok })).toMatchObject({ key: "db_load", status: "ok" });
    expect(
      databaseCheck({ server, longTransactions: { ok: true, verdict: "warning" }, lockWaits: { ok: true, verdict: "critical" }, connections: ok }),
    ).toMatchObject({
      status: "critical", summary: "Waiting on locks: critical",
      detail: "Long-running transactions: warning; Answered in 12 ms; last database restart 2026-11-01 14:29 MYT",
    });
  });
  it("records the answer time and last restart in Malaysia time", () => {
    expect(databaseCheck({ server, longTransactions: ok, lockWaits: ok, connections: ok })).toMatchObject({
      status: "ok", detail: "Answered in 12 ms; last database restart 2026-11-01 14:29 MYT",
    });
  });
  it("warns the same day about a restart or a slow answer", () => {
    const restarted = { ...server, verdict: "warning" as const, restartedRecently: true };
    expect(databaseCheck({ server: restarted, longTransactions: ok, lockWaits: ok, connections: ok })).toMatchObject({
      status: "warning", summary: "Database restarted in the last 24 h (2026-11-01 14:29 MYT)",
    });
    const slow = { ...server, verdict: "warning" as const, value: 13200 };
    expect(databaseCheck({ server: slow, longTransactions: ok, lockWaits: ok, connections: ok }).summary).toBe("Database slow to answer (13.2 s)");
  });
  it("treats an unreadable metric as a warning, not a page", () => {
    expect(databaseCheck({ server, longTransactions: ok, lockWaits: { ok: false }, connections: ok })).toMatchObject({
      status: "warning", summary: "Waiting on locks: could not be checked",
    });
  });
  it("says how many connections were in use when it warns about them", () => {
    const busy = { ...ok, verdict: "warning" as const, value: 66, accounts: [{ account: "postgres", used: 44 }] };
    expect(databaseCheck({ server, longTransactions: ok, lockWaits: ok, connections: busy }).summary).toBe("Connections in use: warning (66 of 90; postgres 44 of 60)");
  });
});

describe("databaseSizeCheck", () => {
  it("reports GB with one decimal and never calls a size a fault", () => {
    expect(databaseSizeCheck({ ok: true, value: 2.34 * 1024 ** 3 })).toMatchObject({ key: "db_size", value: "2.3 GB", status: "ok", summary: "The database holds 2.3 GB" });
    expect(databaseSizeCheck({ ok: true, value: 900 * 1024 ** 3 }).status).toBe("ok");
  });
  it("says it could not read the size instead of guessing one", () => {
    expect(databaseSizeCheck({ ok: false })).toMatchObject({ value: "—", status: "warning", summary: "Could not read the database size." });
  });
});

describe("databaseMemoryCheck", () => {
  const now = { ok: true as const, at: "2026-11-08T09:57:00.000Z", verdict: "ok" as const, leftPercent: 42, swapUsedPercent: 12, load1: 0.4, connections: 31 };
  it("gives the figures, and a warning says the server is short of memory", () => {
    expect(databaseMemoryCheck(now)).toEqual({
      key: "db_memory", label: "Database memory", value: "42% free", status: "ok",
      summary: "42% of the memory is free, and 12% of the overflow space on disk (swap) is used",
      detail: "Server load 0.4; 31 connections; measured 2026-11-08 17:57 MYT",
    });
    expect(databaseMemoryCheck({ ...now, verdict: "warning", leftPercent: 8, swapUsedPercent: 83 })).toMatchObject({
      status: "warning", value: "8% free",
      summary: "The database server is short of memory: 8% of the memory is free, and 83% of the overflow space on disk (swap) is used",
    });
  });
  it("says not measured instead of green", () => {
    expect(databaseMemoryCheck({ ok: false, error: "Nothing has been recorded yet" })).toMatchObject({
      status: "warning", value: "Not measured", summary: "The database memory is not measured. Nothing has been recorded yet.",
    });
  });
});

describe("servicesCheck", () => {
  const row = (over: Partial<Parameters<typeof servicesCheck>[0][number]>) => ({
    key: "whatsapp", name: "WhatsApp to customers (Houzs Connect)", status: "ok" as const, ok: true, note: null,
    last_success_at: null, last_failure_at: null, last_error: null, attempts_24h: 10, failures_24h: 0, ...over,
  });
  it("warns for one bad send and pages only when everything fails", () => {
    expect(servicesCheck([row({})])).toMatchObject({ key: "services", status: "ok" });
    expect(servicesCheck([row({ status: "critical", failures_24h: 1 })])).toMatchObject({ status: "warning" });
    expect(servicesCheck([row({ status: "critical", attempts_24h: 3, failures_24h: 3 })])).toMatchObject({
      status: "critical", summary: "WhatsApp to customers (Houzs Connect): all 3 attempts failed in 24h",
    });
  });
  it("leaves email and AI to their own cards and ignores an old failure on an idle service", () => {
    expect(servicesCheck([
      row({ key: "email", attempts_24h: 5, failures_24h: 5 }),
      row({ key: "ai", attempts_24h: 5, failures_24h: 5 }),
      row({ status: "critical", attempts_24h: 0 }),
    ]).status).toBe("ok");
  });
  it("says why a service judged without counting sends needs a look", () => {
    const quiet = row({ key: "gps_itrack", name: "Lorry GPS (iTrack)", status: "warning", attempts_24h: null, failures_24h: null, note: "No lorry has sent a position for 4 working hours" });
    expect(servicesCheck([quiet])).toMatchObject({ status: "warning", summary: "Lorry GPS (iTrack): No lorry has sent a position for 4 working hours" });
  });
});

describe("githubCheckCards", () => {
  const reading = (over: Record<string, unknown>, file: string) => ({
    read_at: new Date(NOW).toISOString(),
    checks: GITHUB_CHECKS.map((c) => ({
      key: c.key, read: true, set_up: "all" as const, last_run_at: new Date(NOW - 3_600_000).toISOString(), last_result: "success",
      last_good_at: new Date(NOW - 3_600_000).toISOString(), ...(c.key === file ? over : {}),
    })),
  });
  const cards = (over: Record<string, unknown>, file = "nightly-db-backup.yml") =>
    Object.fromEntries(githubCheckCards(githubCheckRows(reading(over, file), true, NOW)).map((c) => [c.key, c]));

  it("is green only when a copy was really stored", () => {
    expect(cards({}).backup).toMatchObject({ status: "ok", value: "Stored" });
    expect(cards({ last_result: "nothing_stored", last_good_at: null }).backup).toMatchObject({
      status: "critical", value: "No copy", summary: "The last run stored no copy", detail: "No good copy of our own on record",
    });
  });

  it("calls what was not read not measured, never OK", () => {
    const [backup, checks] = githubCheckCards(githubCheckRows(reading({}, ""), true, NOW + 86_400_000));
    expect(backup).toMatchObject({ status: "warning", value: "Not measured" });
    expect(checks).toMatchObject({ status: "warning", value: "Not measured" });
  });

  it("a copy that was never set up is an alarm; a comparison that was never set up is off and the other checks are not touched", () => {
    const never = { set_up: "none", last_good_at: null };
    const unset = githubCheckCards(githubCheckRows(reading(never, "nightly-db-backup.yml"), true, NOW));
    expect(unset[0]).toMatchObject({ status: "critical", value: "No copy", summary: "Not set up. No copy of our own is kept outside Supabase", detail: "No good copy of our own on record" });
    expect(buildHealthReport({ nowMs: NOW, db: { ok: true, latency_ms: 1 }, checks: unset, problems: [], counts: {} }).ok).toBe(false);
    expect(cards(never, "2990-amendments").github_checks).toMatchObject({ status: "ok", summary: `${GITHUB_CHECKS.length - 2} checks passed on time` });
    const both = githubCheckCards(githubCheckRows(null, false, NOW));
    expect(both.map((c) => [c.status, c.value])).toEqual([["off", "Not set up"], ["off", "Not set up"]]);
    expect(buildHealthReport({ nowMs: NOW, db: { ok: true, latency_ms: 1 }, checks: both, problems: [], counts: {} }).ok).toBe(true);
  });

  it("names a check that failed", () => {
    expect(cards({ last_result: "failure" }, "mirror-sentinel.yml").github_checks).toMatchObject({
      status: "warning", summary: "2990 orders match between the two systems: The last run failed or found a difference",
    });
  });
});

describe("trafficCheck", () => {
  const at = (iso: string) => Date.parse(iso);
  const check = (in24h: number, sinceOpen: number, iso: string, holiday = false) =>
    trafficCheck({ in24h, sinceOpen }, workingDay(at(iso), holiday), at(iso));

  it("says in plain words how many documents were written", () => {
    expect(check(214, 20, "2026-11-09T12:00:00+08:00")).toMatchObject({
      key: "traffic", label: "Documents (24 h)", value: "214", status: "ok", summary: "214 documents written in 24 h",
    });
    expect(check(1, 1, "2026-11-09T12:00:00+08:00").summary).toBe("1 document written in 24 h");
  });

  it("does not judge Monday before work has had time to start", () => {
    expect(check(0, 0, "2026-11-09T01:00:00+08:00").status).toBe("ok");
    expect(check(0, 0, "2026-11-09T11:59:00+08:00").status).toBe("ok");
  });

  it("warns at none since 9:00 in a working day, and is critical at none the whole day", () => {
    expect(check(30, 0, "2026-11-10T12:00:00+08:00")).toMatchObject({ status: "warning", summary: "No documents written since 9:00 on a working day" });
    expect(check(30, 0, "2026-11-10T18:00:00+08:00").status).toBe("critical");
  });

  it("does not judge a weekend or a public holiday", () => {
    expect(check(0, 0, "2026-11-08T18:00:00+08:00").status).toBe("ok");
    expect(check(0, 0, "2026-11-10T18:00:00+08:00", true).status).toBe("ok");
  });
});

describe("healthProblems", () => {
  it("merges failed AI calls and failed jobs, newest first, with secrets scrubbed", () => {
    const p = healthProblems(
      [{ at: "2026-11-08T09:00:00.000Z", feature: "scan_so", model: "m", status: null, error: "fetch https://x.example/v1?key=abc failed" }],
      [
        job({ job: "so-pull", last_status: "error", last_start: "2026-11-08T09:30:00.000Z", last_error: "token=abcdef boom" }),
        job({ job: HEALTH_HUB_JOB, last_status: "error", last_start: "2026-11-08T09:59:00.000Z" }),
        job({ job: "keepwarm" }),
      ],
    );
    expect(p).toEqual([
      { at: "2026-11-08T09:30:00.000Z", what: "Background job failed", where: "so-pull", error: "token=[redacted] boom" },
      { at: "2026-11-08T09:00:00.000Z", what: "AI call failed", where: "scan_so, m", error: "fetch https://x.example/v1?[redacted] failed" },
    ]);
  });
});

describe("buildHealthReport", () => {
  const db = { ok: true, latency_ms: 4 };
  const card = (status: "ok" | "warning" | "critical") => ({ key: status, label: status, value: "", status, summary: "" });

  it("is ok only with a live database and no red card", () => {
    expect(buildHealthReport({ nowMs: NOW, db, checks: [card("ok"), card("warning")], problems: [], counts: {} }).ok).toBe(true);
    expect(buildHealthReport({ nowMs: NOW, db, checks: [card("critical")], problems: [], counts: {} }).ok).toBe(false);
    expect(buildHealthReport({ nowMs: NOW, db: { ok: false, latency_ms: 1, error: "x" }, checks: [], problems: [], counts: {} }).ok).toBe(false);
  });

  it("is not ok while the file storage is down, and says nothing about one not set up", () => {
    const base = { nowMs: NOW, db, checks: [], problems: [], counts: {} };
    expect(buildHealthReport({ ...base, r2: { bound: true, ok: false, latency_ms: 9 } }).ok).toBe(false);
    expect(buildHealthReport({ ...base, r2: { bound: false, ok: false, latency_ms: 0 } }).ok).toBe(true);
  });

  it("has exactly the sisters' top-level shape", () => {
    const r = buildHealthReport({ nowMs: NOW, db, checks: [], problems: [], counts: { ai_calls_24h: 1 } });
    expect(Object.keys(r).sort()).toEqual(["checks", "counts", "db", "ok", "problems", "time"]);
    expect(r.time).toBe("2026-11-08T10:00:00.000Z");
  });
});

describe("sendHealthReportToHub", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends nothing and throws nothing when the hub is not set up", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(sendHealthReportToHub({} as Env, NOW)).resolves.toEqual({ sent: false });
    await expect(sendHealthReportToHub({ IT_HUB_URL: "https://hub.example" } as Env, NOW)).resolves.toEqual({ sent: false });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("posts to /api/v1/sys/health with the company key, and a dead database is a red report, not a missing one", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const r = await sendHealthReportToHub({ ...ENV_OK, RESEND_API_KEY: "x", ANTHROPIC_API_KEY: "y" } as Env, NOW);
    expect(r).toEqual({ sent: true, ok: false, checks: 15 });
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://hub.example/api/v1/sys/health");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer hub-key");
    const body = JSON.parse(String(init.body));
    expect(body.db).toEqual({ ok: false, latency_ms: expect.any(Number), error: "Did not answer a live query" });
    expect(body.checks.map((c: { key: string; status: string }) => `${c.key}:${c.status}`)).toEqual([
      "email:critical",
      "queues:critical",
      "jobs:critical",
      "backup:off",
      "github_checks:off",
      "ai:critical",
      "crashes:warning",
      "logins:warning",
      "db_load:warning",
      "db_size:warning",
      "db_memory:warning",
      "services:warning",
      "traffic:warning",
      "connections:off",
      "ledger:off",
    ]);
    expect(JSON.stringify(body)).not.toContain("no database in tests");
  });

  it("throws when the hub refuses, so the job run records the failure", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 401 })));
    await expect(sendHealthReportToHub(ENV_OK, NOW)).rejects.toThrow("hub answered HTTP 401");
  });
});
