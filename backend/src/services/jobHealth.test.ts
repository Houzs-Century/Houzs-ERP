import { describe, expect, it } from "vitest";
import { classifyJob, classifyQueue, missedAfterMin, setUpOf, setUpVerdict, type JobFacts } from "./jobHealth";

const NOW = Date.parse("2026-10-05T10:00:00Z");
const minAgo = (m: number) => NOW - m * 60000;
const base: JobFacts = {
  cadenceMin: 5,
  lastStartMs: minAgo(2),
  lastStatus: "ok",
  lastDurationMs: 1000,
  median7dMs: 1000,
  samples7d: 100,
  failures24h: 0,
  failuresInARow: 0,
  lastOkMs: minAgo(2),
  nowMs: NOW,
};

describe("classifyJob", () => {
  it("is ok for a recent, normal, successful run", () => {
    expect(classifyJob(base).verdict).toBe("ok");
  });

  it("is critical at the first failed run of an hourly, daily or weekly job, and of a job outside the catalogue", () => {
    for (const cadenceMin of [60, 1440, 7 * 1440, null]) {
      expect(classifyJob({ ...base, cadenceMin, lastStatus: "error", failures24h: 1, failuresInARow: 1 }).verdict).toBe("critical");
    }
  });

  it("does not raise an alarm for one failed run of a job that runs again within minutes", () => {
    const once = { ...base, lastStatus: "error" as const, failures24h: 1, failuresInARow: 1, lastOkMs: minAgo(7) };
    expect(classifyJob(once)).toEqual({ verdict: "ok", reason: "The last run failed once; the next run tries again" });
    expect(classifyJob({ ...base, failures24h: 1 }).verdict).toBe("ok");
  });

  it("warns a frequent job at 2 failures in a row or 3 in a day", () => {
    const failed = { ...base, cadenceMin: 30, lastStatus: "error" as const, lastOkMs: minAgo(62) };
    expect(classifyJob({ ...failed, failures24h: 2, failuresInARow: 2 }).verdict).toBe("warning");
    expect(classifyJob({ ...failed, failures24h: 3, failuresInARow: 1, lastOkMs: minAgo(32) }).verdict).toBe("warning");
  });

  it("is critical for a frequent job at 3 failures in a row or no good run for 3 times its interval", () => {
    const failed = { ...base, lastStatus: "error" as const, failures24h: 3 };
    expect(classifyJob({ ...failed, failuresInARow: 3, lastOkMs: null })).toEqual({ verdict: "critical", reason: "3 failed runs in a row" });
    expect(classifyJob({ ...failed, failuresInARow: 2, lastOkMs: minAgo(16) }).verdict).toBe("critical");
  });

  it("keeps the alarm of a failing job while its next run is under way", () => {
    const now = { ...base, lastStatus: "running" as const, lastDurationMs: null, failures24h: 40, failuresInARow: 12, lastOkMs: minAgo(62) };
    expect(classifyJob(now)).toEqual({ verdict: "critical", reason: "12 failed runs in a row" });
  });

  it("is critical when a 5-minute job has not started for more than 12.5 minutes", () => {
    expect(classifyJob({ ...base, lastStartMs: minAgo(12) }).verdict).toBe("ok");
    expect(classifyJob({ ...base, lastStartMs: minAgo(13) }).verdict).toBe("critical");
  });

  it("gives a daily job 26 hours before it is missed", () => {
    const daily = { ...base, cadenceMin: 1440 };
    expect(missedAfterMin(1440)).toBe(26 * 60);
    expect(classifyJob({ ...daily, lastStartMs: minAgo(25 * 60) }).verdict).toBe("ok");
    expect(classifyJob({ ...daily, lastStartMs: minAgo(27 * 60) }).verdict).toBe("critical");
  });

  it("treats a run stuck at running past the missed window as critical, not before", () => {
    expect(classifyJob({ ...base, lastStatus: "running", lastStartMs: minAgo(3) }).verdict).toBe("ok");
    const stuck = classifyJob({ ...base, lastStatus: "running", lastStartMs: minAgo(20) });
    expect(stuck.verdict).toBe("critical");
    expect(stuck.reason).toMatch(/never finished/);
  });

  it("calls a daily run unfinished once it is older than a cron run can last", () => {
    const daily = { ...base, cadenceMin: 1440, lastStatus: "running" as const };
    expect(classifyJob({ ...daily, lastStartMs: minAgo(14) }).verdict).toBe("ok");
    const cutOff = classifyJob({ ...daily, lastStartMs: minAgo(16) });
    expect(cutOff.verdict).toBe("critical");
    expect(cutOff.reason).toBe("Last run never finished (started 16 min ago)");
  });

  it("never applies the missed rule to a job outside the catalogue", () => {
    expect(classifyJob({ ...base, cadenceMin: null, lastStartMs: minAgo(10_000) }).verdict).toBe("ok");
  });

  it("warns on a slow run only with at least 20 samples, over 3x the median and over 30 s longer", () => {
    const long = { ...base, median7dMs: 20_000 };
    expect(classifyJob({ ...long, lastDurationMs: 60_001 })).toEqual({
      verdict: "warning",
      reason: "Slow: last run took over 3x its 7-day median and over 30 s longer",
    });
    expect(classifyJob({ ...long, lastDurationMs: 60_000 }).verdict).toBe("ok");
    expect(classifyJob({ ...long, lastDurationMs: 180_000, samples7d: 19 }).verdict).toBe("ok");
  });

  it("does not call a sub-second job slow on a blip", () => {
    expect(classifyJob({ ...base, lastDurationMs: 9000 }).verdict).toBe("ok");
    expect(classifyJob({ ...base, lastDurationMs: 31_000 }).verdict).toBe("ok");
    expect(classifyJob({ ...base, lastDurationMs: 31_001 }).verdict).toBe("warning");
  });

  it("warns when a run failed in 24h but the last one was ok", () => {
    expect(classifyJob({ ...base, failures24h: 3 })).toEqual({
      verdict: "warning",
      reason: "3 failed run(s) in 24h; last run ok",
    });
  });

  it("does not say the last run was ok while it is still running", () => {
    expect(classifyJob({ ...base, lastStatus: "running", lastDurationMs: null, failures24h: 3 }).reason).toBe(
      "3 failed run(s) in 24h; last run not finished yet",
    );
  });

  it("warns when a catalogued job has no run recorded", () => {
    expect(classifyJob({ ...base, lastStartMs: null, lastStatus: null }).verdict).toBe("warning");
  });
});

describe("classifyQueue", () => {
  it("is ok when nothing waits long and nothing failed", () => {
    expect(classifyQueue({ oldestWaitingMin: null, failed: 0, refused: 0, forAPerson: false }).verdict).toBe("ok");
    expect(classifyQueue({ oldestWaitingMin: 30, failed: 0, refused: 0, forAPerson: false }).verdict).toBe("ok");
  });

  it("warns past 30 minutes and is critical past 2 hours", () => {
    expect(classifyQueue({ oldestWaitingMin: 31, failed: 0, refused: 0, forAPerson: false }).verdict).toBe("warning");
    expect(classifyQueue({ oldestWaitingMin: 121, failed: 0, refused: 0, forAPerson: false }).verdict).toBe("critical");
  });

  it("warns on any failed or refused item, and keeps saying so beside an old wait", () => {
    expect(classifyQueue({ oldestWaitingMin: 1, failed: 1, refused: 0, forAPerson: false })).toEqual({ verdict: "warning", reason: "1 failed for good" });
    expect(classifyQueue({ oldestWaitingMin: null, failed: 0, refused: 2, forAPerson: false })).toEqual({ verdict: "warning", reason: "2 refused" });
    expect(classifyQueue({ oldestWaitingMin: 180, failed: 1, refused: 2, forAPerson: false })).toEqual({
      verdict: "critical", reason: "Oldest waiting item is 3 h old; 1 failed for good, 2 refused",
    });
  });
});

describe("items that wait for a person", () => {
  it("are a warning however long they wait, never an alarm", () => {
    expect(classifyQueue({ oldestWaitingMin: 9000, failed: 1, refused: 2, forAPerson: true })).toEqual({
      verdict: "warning", reason: "Oldest waiting item is 6 d old; 1 failed for good, 2 waiting for a person",
    });
  });
});

describe("a feature without its settings", () => {
  it("is not a fault when it was never used, a warning when only part is there or when it worked before", () => {
    expect(setUpOf([undefined, " "])).toBe("none");
    expect(setUpOf(["a", ""])).toBe("part");
    expect(setUpOf(["a", "b"])).toBe("all");
    expect(setUpVerdict("none", false)).toEqual({ verdict: "off", reason: "Not set up" });
    expect(setUpVerdict("none", true)?.verdict).toBe("warning");
    expect(setUpVerdict("part", false)?.verdict).toBe("warning");
    expect(setUpVerdict("all", false)).toBeNull();
  });
});
