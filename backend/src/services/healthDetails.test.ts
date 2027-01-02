import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DB } from "../db/client";
import type { Env } from "../types";
import type { HealthReadings, HubHealthReport } from "./healthHub";
import type { JobRow, QueueRow } from "./healthMeasures";

const close = vi.fn(async (..._args: unknown[]) => 3);
const readQueuesAgain = vi.fn(async (): Promise<QueueRow[]> => []);
const audits: Array<Record<string, unknown>> = [];
const answers: Array<(text: string) => unknown[] | undefined> = [];
const asked: string[] = [];

const db = {
  execute: async (query: unknown) => {
    const text = JSON.stringify(query);
    asked.push(text);
    for (const answer of answers) {
      const rows = answer(text);
      if (rows) return rows;
    }
    return [];
  },
  transaction: async (work: (tx: unknown) => unknown) => work(db),
};

vi.mock("../db/client", () => ({ getDb: () => db }));
vi.mock("./audit", () => ({ writeAudit: async (_env: unknown, entry: Record<string, unknown>) => void audits.push(entry) }));
vi.mock("./healthMeasures", async (original) => ({
  ...(await original<typeof import("./healthMeasures")>()),
  closeQueueFailures: (...args: unknown[]) => close(...args),
  readQueues: () => readQueuesAgain(),
}));

const { HUB_CLOSABLE, backupsSection, buildHealthDetails, databaseSection, fitMessage, jobsSection, largestTablesDue, readAsked, sendHealthDetails, providerCopyRow, servicesSection, shortAddress, signInsSection, transfersSection } = await import("./healthDetails");
const { errorKind, hidePersonal } = await import("./healthErrors");
const { QUEUES } = await import("./healthMeasures");

const NOW = Date.parse("2026-11-08T10:00:00Z");
const AT = new Date(NOW).toISOString();
const TARGET = { base: "https://hub.example", key: "k" };

const queue = (over: Partial<Extract<QueueRow, { ok: true }>>): QueueRow => ({
  name: "email_outbox", label: "Emails going out", ok: true, waiting: 2, failed: 3, refused: 0, older: 140, oldest_waiting_min: 4,
  last_success_at: AT, closable: true, listed: true, verdict: "warning", reason: "3 failed", ...over,
});
const job = (over: Partial<JobRow>): JobRow => ({
  job: "so-pull", cadence_min: 5, last_start: AT, last_status: "ok", last_good_at: AT, last_error: null, failure_24h: null, duration_ms: 1, runs_24h: 1, failures_24h: 0, verdict: "ok", reason: "", ...over,
});
const load = (answerMs = 20) => ({ server: { ok: true, verdict: "ok", value: answerMs, startedAt: AT, restartedRecently: false }, databaseSize: { ok: true, verdict: "ok", value: 3 * 1024 ** 3, largestTables: [] }, connections: { ok: false, error: "x" }, lockWaits: { ok: true, verdict: "ok", value: 0 }, longTransactions: { ok: true, verdict: "warning", value: 1, sessions: [{ seconds: 40, state: null, waitEventType: null, query: "select * from people where name = 'ZZTEST Person'" }] } }) as unknown as HealthReadings["load"];
const readings = (over: Partial<HealthReadings> = {}): HealthReadings => ({ jobs: [job({})], queues: [queue({})], github: null, logins: null, load: load(), memory: null, services: null, inside: null, kept: null, ...over });
const up = { bound: true, ok: true, latency_ms: 9 };
const INSIDE = { storage: up, cache: up, supplyChain: up, signedSessions: true };
const report = { ok: true, time: AT, db: { ok: true, latency_ms: 5 }, counts: {}, checks: [{ key: "crashes", label: "", value: "", status: "warning", summary: "" }], problems: [] } satisfies HubHealthReport;

beforeEach(() => {
  asked.length = answers.length = audits.length = 0;
  close.mockClear();
  readQueuesAgain.mockReset().mockResolvedValue([queue({ failed: 0, older: 0 })]);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("what is hidden before it leaves", () => {
  it("amounts, addresses, phone numbers and record numbers in a page address", () => {
    expect(hidePersonal("RM 1,200.50 for a@b.example at +60 12-345 6789")).toBe("RM [hidden] for [email address] at [number]");
    expect(hidePersonal("GET /api/v1/orders/SO-2610-001/lines failed")).toBe("GET /api/v1/orders/:id/lines failed");
    expect(hidePersonal("SO-2610-0012 refused on 2026-10-21")).toBe("SO-2610-0012 refused on 2026-10-21");
    expect(hidePersonal(null)).toBe("");
    expect(shortAddress("203.0.113.77")).toBe("203.0.113.*");
    expect(shortAddress("2001:db8:1:2::3")).toBe("2001:db8:1:*");
  });

  it("the words of a long question, and the person behind a failed sign-in", () => {
    const database = databaseSection(load(), null, null, AT);
    expect(JSON.stringify(database)).not.toContain("ZZTEST Person");
    expect(database.rows.slice(0, 2).map((r) => [r.name, r.status, r.value])).toEqual([["Answer time", "ok", "20 ms"], ["Last restart", "ok", "08 Nov 2026, 18:00"]]);
    const partly = { ...load()!, longTransactions: { ok: true, verdict: "ok", value: 0, sessions: [], hiddenSessions: 2 } } as unknown as HealthReadings["load"];
    expect(databaseSection(partly, null, null, AT).rows.find((r) => r.name === "Questions open over 30 seconds")).toMatchObject({ value: "0", note: "2 connections could not be looked into, so there may be more" });
    const logins = { verdict: "ok", failed_24h: 5, rate_limited_24h: 0, top_emails_24h: [{ email: "a@b.example", user_id: 7, failures: 4, last_attempt_at: AT }, { email: "c@d.example", user_id: null, failures: 1, last_attempt_at: AT }], top_ips_24h: [{ ip: "203.0.113.77", failures: 5, last_attempt_at: AT }] } as unknown as HealthReadings["logins"];
    const section = signInsSection(logins, new Map([[7, "T-014"]]), AT);
    expect(section.rows.map((r) => r.who)).toEqual(["Staff number T-014", "Unknown account", "203.0.113.*"]);
    expect(JSON.stringify(section)).not.toContain("example");
  });
});

describe("sections", () => {
  it("transfers name who handles them, and only IT's own can be closed from the hub", () => {
    const names = ["email_outbox", "connect_payment_pushes", "hris_clock", "autocount_outbox"];
    const section = transfersSection([...names.map((name) => queue({ name, closable: name !== "autocount_outbox", ...(name === "connect_payment_pushes" ? { refused: 1 } : {}) })), { name: "scan_jobs", label: "Scans", ok: false, error: "secret detail" }], AT, 3);
    expect(section.rows.map((r) => [r.key, r.handled_by, r.can_close])).toEqual([
      ["email_outbox", "IT", true], ["connect_payment_pushes", "Finance", false], ["hris_clock", "HR", false], ["autocount_outbox", "IT", false], ["scan_jobs", "IT", false],
    ]);
    expect(section.rows[0]).toMatchObject({ open: 143, status: "warning" });
    expect(JSON.stringify(section)).not.toContain("secret detail");
    const payments = (failed: number, refused: number) => transfersSection([queue({ name: "connect_payment_pushes", failed, refused })], AT, 0).rows[0];
    expect(payments(2, 0)).toMatchObject({ handled_by: "IT", note: expect.stringContaining("sent again by Houzs Connect") });
    expect(payments(2, 1)).toMatchObject({ handled_by: "Finance" });
    expect(transfersSection([queue({ name: "scan_jobs" })], AT, 3).rows[0].note).toContain("Order slips that could not be read, last 7 days: 3");
  });

  it("each transfer offered to the hub can really be closed, and never a payment or a clock record", () => {
    for (const name of HUB_CLOSABLE) expect(QUEUES.find((q) => q.name === name)?.close, name).toBeTruthy();
    expect(HUB_CLOSABLE).not.toContain("connect_payment_pushes");
    expect(HUB_CLOSABLE).not.toContain("hris_clock");
  });

  it("puts the failing job first, and what could not be read is never ok", () => {
    const section = jobsSection([job({ job: "a" }), job({ job: "b", verdict: "critical", reason: "Last run failed", last_status: "error", last_error: "RM 5.00 lost" })], AT);
    expect(section).toMatchObject({ status: "critical", total: 2, summary: "1 of 2 jobs need a look" });
    expect(section.rows[0]).toMatchObject({ name: "b", note: "Last run failed. RM [hidden] lost. Took 1 ms. Failed in 24 hours: 0 of 1" });
    for (const empty of [jobsSection(null, AT), transfersSection(null, AT, null), backupsSection(null, AT, [], null), servicesSection(null, null, AT), signInsSection(null, new Map(), AT), databaseSection(null, null, null, AT)]) expect(empty.status).toBe("not_measured");
  });

  it("a check or a service never set up is off, one not read is not measured", () => {
    const check = { key: "x", label: "Copy", last_run_at: null, last_good_at: null, measured: false, verdict: "off" as const, reason: "Not set up" };
    const copy = { last_kept_at: AT, last_failed_at: null };
    expect(backupsSection([check], AT, [], copy)).toMatchObject({ summary: check.reason, rows: [{ status: "off" }, { status: "ok" }] });
    expect(backupsSection([{ ...check, verdict: "warning", reason: "Not measured" }], AT, [], copy)).toMatchObject({ status: "not_measured", summary: "Copy: Not measured" });
    const service = { key: "s", name: "Push", status: "not_set_up" as const, ok: true, note: null, last_success_at: null, last_failure_at: null, last_error: null, attempts_24h: null, failures_24h: null };
    expect(servicesSection([service, { ...service, status: "ok" }], INSIDE, AT).status).toBe("ok");
    expect(servicesSection([{ ...service, status: "ok", last_failure_at: AT, last_error: "no box a@b.example" }], INSIDE, AT).rows[0]!.note).toMatch(/^Last failure .+\. no box \[email address\]$/);
    expect(servicesSection([{ ...service, ok: false }], INSIDE, AT).rows[0]).toMatchObject({ status: "not_measured", note: "Could not be read" });
  });

  it("says why a job failed earlier today although its last run was good", () => {
    const [row] = jobsSection([job({ verdict: "warning", reason: "15 failed run(s) in 24h; last run ok", failures_24h: 15, runs_24h: 288, failure_24h: "provider -> 520 for a@b.example" })], AT).rows;
    expect(row!.note).toContain("Last failure: provider -> 520 for [email address]");
    expect(jobsSection([job({})], AT).rows[0]!.note).not.toContain("Last failure");
  });

  it("measures Supabase's own copy, and never lets it stand in for ours", async () => {
    const minutesAgo = (n: number) => new Date(NOW - n * 60_000).toISOString();
    const status = (last_kept_at: string | null, last_failed_at: string | null) => providerCopyRow({ last_kept_at, last_failed_at }, AT).status;
    expect([status(minutesAgo(2), minutesAgo(90)), status(minutesAgo(2), minutesAgo(1)), status(minutesAgo(61), null), status(null, null), providerCopyRow(null, AT).status]).toEqual(["ok", "warning", "warning", "not_measured", "not_measured"]);
    const ours = { key: "k", label: "Nightly copy", last_run_at: AT, last_good_at: null, measured: true, verdict: "critical" as const, reason: "Not set up" };
    expect(backupsSection([ours], AT, [], { last_kept_at: minutesAgo(2), last_failed_at: null })).toMatchObject({ status: "critical", summary: expect.stringContaining("Nightly copy: Not set up") });
    answers.push((text) => (text.includes("pg_stat_archiver") ? [{ kept: minutesAgo(2), failed: null }] : undefined));
    const details = await buildHealthDetails({} as Env, db as unknown as DB, report, readings(), NOW);
    expect(details.sections.backups.rows.find((r) => r.name === "Supabase's own running copy")).toMatchObject({ status: "ok", last_at: minutesAgo(2) });
  });

  it("names the kind of error", () => {
    expect([errorKind("x", true), errorKind("[http 500] GET /api/x", false), errorKind("boom", false)]).toEqual(["Page stopped", "Request failed", "Error on the page"]);
  });
});

describe("the heavy reading", () => {
  const kept = (value: unknown) => ({ SESSION_CACHE: { get: async () => value } }) as unknown as Env;
  it("runs once a night, and never without a place to keep it", async () => {
    const night = Date.parse("2026-11-08T18:05:00Z");
    expect(await largestTablesDue(kept(null), night)).toBe(true);
    expect(await largestTablesDue(kept(null), NOW)).toBe(false);
    expect(await largestTablesDue(kept({ at: "2026-11-08T18:00:00Z", tables: [] }), night)).toBe(false);
    expect(await largestTablesDue(kept({ at: "2026-11-07T18:00:00Z", tables: [] }), night)).toBe(true);
    expect(await largestTablesDue({} as Env, night)).toBe(false);
    const broken = { SESSION_CACHE: { get: async () => { throw new Error("down"); } } } as unknown as Env;
    expect(await largestTablesDue(broken, night)).toBe(false);
  });
});

describe("buildHealthDetails", () => {
  it("asks the database nothing more when it is slow, and says so", async () => {
    const details = await buildHealthDetails({} as Env, db as unknown as DB, report, readings({ load: load(3000) }), NOW);
    expect(asked).toEqual([]);
    expect(details.sections.errors).toMatchObject({ status: "not_measured", summary: "Not read: the database is busy" });
    expect(details.sections.transfers.rows).toHaveLength(1);
  });

  it("reads lists only for a transfer with something open, each under a time limit", async () => {
    answers.push((text) => (text.includes("client_errors") ? [{ message: "[route-crash] broke", route: "/orders/SO-1", n: 2, people: 1, last_at: AT, crash: true, build: "abcdef123456", total: 250, hash: "h" }] : undefined));
    answers.push((text) => (text.includes("last_error AS reason") ? [{ what: "Email: notice", reason: "no such box a@b.example", at: AT, older: false }] : undefined));
    const details = await buildHealthDetails({} as Env, db as unknown as DB, report, readings({ queues: [queue({}), queue({ name: "sync_command", failed: 0, older: 0 })] }), NOW);
    expect(details.sections.transfer_items.rows).toEqual([{ transfer: "email_outbox", what: "Email: notice", status: "Failed", reason: "no such box [email address]", at: AT }]);
    expect(details.sections.errors).toMatchObject({ status: "warning", total: 250, rows: [{ kind: "Page stopped", place: "/orders/:id (version abcdef1)", message: "broke" }] });
    expect(asked.filter((text) => text.includes("statement_timeout"))).toHaveLength(5);
  });
});

describe("the size of the message", () => {
  it("shortens the longest list and keeps its true total", () => {
    const section = (n: number) => ({ status: "ok" as const, summary: "", read_at: AT, total: n, rows: Array(n).fill({ reason: "x".repeat(300) }) });
    const { sections } = fitMessage({ sections: { jobs: section(5), transfer_items: section(2000) } });
    expect(JSON.stringify(sections).length).toBeLessThan(256_000);
    expect(sections.jobs!.rows).toHaveLength(5);
    expect(sections.transfer_items!.total).toBe(2000);
  });
});

describe("when every transfer is failing at once", () => {
  it("the signals, which have no other list, are not the ones cut off", async () => {
    answers.push((text) => (text.includes("scm.transfer_log") ? [{ transfer: "connect_signal", item_key: "balance_paid:SO-1:x", status: "failed", reason: "no answer", updated_at: AT }] : undefined));
    answers.push((text) => (text.includes("AS reason") ? Array(101).fill({ what: "Email: notice", reason: "x", at: AT, older: false }) : undefined));
    const names = ["email_outbox", "venture_portal_outbox", "sync_command", "scan_jobs", "connect_payment_pushes"];
    const queues = [...names.map((name) => queue({ name })), queue({ name: "connect_signals", listed: false })];
    const { transfer_items: items } = (await buildHealthDetails({} as Env, db as unknown as DB, report, readings({ queues }), NOW)).sections;
    expect(items.rows).toHaveLength(500);
    expect(items.rows.filter((r) => r.transfer === "connect_signals")).toHaveLength(1);
    for (const name of names.slice(0, 4)) expect(items.rows.filter((r) => r.transfer === name), name).toHaveLength(100);
  });
});

describe("sendHealthDetails", () => {
  const hub = (requests: unknown[]) => {
    const calls: Array<{ url: string; body: { results?: unknown[] } }> = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return Response.json({ ok: true, requests });
    });
    return calls;
  };
  const request = { id: 12, transfer: "email_outbox", through: AT, asked_by: "ZZTEST Alice" };

  it("an older hub that refuses the details never fails the job", async () => {
    vi.stubGlobal("fetch", async () => new Response("no", { status: 400 }));
    await expect(sendHealthDetails({} as Env, TARGET, report, readings(), NOW)).resolves.toBe("not sent");
    vi.stubGlobal("fetch", async () => { throw new Error("down"); });
    await expect(sendHealthDetails({} as Env, TARGET, report, readings(), NOW)).resolves.toBe("not sent");
  });

  it("closes up to the time the list was read, keeps the name from the hub and answers with what really closed", async () => {
    const calls = hub([request]);
    await sendHealthDetails({} as Env, TARGET, report, readings(), NOW);
    expect(close).toHaveBeenCalledWith(db, "email_outbox", AT, null);
    expect(audits[0]).toMatchObject({ entityId: "hub-12", meta: { closed: 143, asked_by: "ZZTEST Alice" } });
    expect(calls[1].url).toBe("https://hub.example/api/v1/sys/health/details/results");
    expect(calls[1].body.results).toEqual([{ id: 12, ok: true, closed: 143, error: null }]);
  });

  it("a request it has already done is answered again, not done again", async () => {
    const calls = hub([request]);
    answers.push((text) => (text.includes("audit_events") ? [{ meta: JSON.stringify({ transfer: "email_outbox", through: AT, closed: 143 }) }] : undefined));
    await sendHealthDetails({} as Env, TARGET, report, readings(), NOW);
    expect(close).not.toHaveBeenCalled();
    expect(calls[1].body.results).toEqual([{ id: 12, ok: true, closed: 143, error: null }]);
  });

  it("refuses a payment, a clock record, an unknown name and a time still to come, whatever the hub says", async () => {
    const calls = hub([{ ...request, transfer: "connect_payment_pushes" }, { ...request, transfer: "hris_clock" }, { ...request, transfer: "x" }, { ...request, through: "2030-01-01T00:00:00Z" }, { ...request, through: "soon" }]);
    await sendHealthDetails({} as Env, TARGET, report, readings(), NOW);
    expect(close).not.toHaveBeenCalled();
    expect(calls[1].body.results).toHaveLength(5);
    expect((calls[1].body.results as Array<{ ok: boolean }>).some((r) => r.ok)).toBe(false);
  });

  it("says so when the database refuses, without the database's own words", async () => {
    const calls = hub([request]);
    close.mockRejectedValueOnce(new Error("secret detail"));
    await sendHealthDetails({} as Env, TARGET, report, readings(), NOW);
    expect(calls[1].body.results).toEqual([{ id: 12, ok: false, closed: null, error: "Houzs ERP could not save it" }]);
    expect(audits).toHaveLength(0);
  });

  it("takes only whole requests", () => {
    expect(readAsked(null)).toEqual([]);
    expect(readAsked({ requests: [null, { id: "1" }, request] })).toEqual([request]);
  });
});
