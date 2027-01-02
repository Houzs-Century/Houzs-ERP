import { sql } from "drizzle-orm";
import type { Env } from "../types";
import { getDb, type DB } from "../db/client";
import { aiServiceQuery, readJobs, readQueues, type JobRow, type QueueRow } from "./healthMeasures";
import { scrubError, serviceVerdict, type ServiceStats } from "./serviceHealth";
import { hubTarget } from "./itHub";
import { IS_SCREEN_CRASH } from "./clientErrors";
import { failedLoginsSummary, type LoginsVerdict } from "./failedLogins";
import { readDatabaseLoad, type DatabaseLoad } from "../routes/systemHealthDatabase";
import { readMemoryNow, type MemoryNow } from "./databaseMemory";
import { readServices, type ServiceRow } from "../routes/systemHealthServices";
import { BACKUP_FILE, githubCheckRows, storedGithubReading, type GithubCheckRow } from "./githubChecks";
import { largestTablesDue, sendHealthDetails } from "./healthDetails";
import { insideCard, readInside, readPeopleCounts, type Inside, type Probe } from "./healthInside";
import { countsOf, readHealthKept, stockCard, type HealthKept } from "./healthKept";
import { readHolidayToday, workingDay, type WorkingDay } from "./workingDay";

export const HEALTH_HUB_JOB = "health-hub";

export type HealthStatus = "ok" | "warning" | "critical" | "off";

export interface HealthCheck {
  key: string;
  label: string;
  value: string;
  status: HealthStatus;
  summary: string;
  detail?: string;
}

export interface HealthProblem {
  at: string;
  what: string;
  where: string | null;
  error: string | null;
}

export interface HubHealthReport {
  ok: boolean;
  time: string;
  db: { ok: boolean; latency_ms: number; error?: string };
  r2?: Probe;
  counts: Record<string, number | string | null>;
  checks: HealthCheck[];
  problems: HealthProblem[];
}

/** One feature x model over the last 24 h; "latest" is its newest call. */
export interface AiGroup {
  feature: string;
  model: string;
  total: number;
  failed: number;
  latestOk: boolean;
  latestStatus: number | null;
  latestError: string | null;
}

export interface AiFailedCall {
  at: string;
  feature: string;
  model: string;
  status: number | null;
  error: string | null;
}

const DAY_MS = 86_400_000;
const MYT_OFFSET_MS = 8 * 3_600_000;
const HUB_TIMEOUT_MS = 15_000;
const MAX_LINES = 10;
const CRASH_CRITICAL_USERS = 5;
const DOWN_MIN_ATTEMPTS = 3;
const OWN_CARD_SERVICES = ["email", "ai"];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const lines = (all: string[]) => (all.length > 1 ? { detail: all.slice(1, MAX_LINES).join("; ") } : {});

/** Pure: what a failed AI call's HTTP status means (same wording as Hookka). */
export function aiFailureReason(status: number | null): string {
  if (status === 401 || status === 403) return "Key wrong, expired or not allowed";
  if (status === 404) return "Model not available";
  if (status === 400) return "Refused: out of credit, or a file it could not read";
  if (status === 429) return "Rate limit reached";
  if (status === 529) return "Anthropic overloaded";
  if (status && status >= 500) return `Anthropic error ${status}`;
  if (!status) return "Could not reach Anthropic";
  return `Answered ${status}`;
}

/** Pure: the email card. The backlog verdict is the Waiting queues panel's. */
export function emailCheck(outbox: QueueRow | undefined, hasKey: boolean): HealthCheck {
  const base = { key: "email", label: "Email" };
  if (!hasKey) return { ...base, value: "No key", status: "critical", summary: "RESEND_API_KEY is not set, so no email goes out." };
  if (!outbox) return { ...base, value: "—", status: "critical", summary: "Could not be checked." };
  if (!outbox.ok) return { ...base, value: "—", status: "critical", summary: "Could not be checked.", detail: scrubError(outbox.error) ?? undefined };
  const waiting = `${outbox.waiting} waiting, ${outbox.failed} failed for good${outbox.older ? `, ${outbox.older} older` : ""}`;
  if (outbox.verdict === "ok" || outbox.verdict === "off") return { ...base, value: "OK", status: "ok", summary: waiting };
  return { ...base, value: String(outbox.waiting + outbox.failed), status: outbox.verdict, summary: outbox.reason, detail: waiting };
}

/** Pure: the background jobs card, from the Background jobs panel's verdicts.
 *  This report's own job is left out: the hub knows when a report did not come. */
export function jobsCheck(jobs: JobRow[]): HealthCheck {
  const base = { key: "jobs", label: "Background jobs" };
  const watched = jobs.filter((j) => j.job !== HEALTH_HUB_JOB);
  const critical = watched.filter((j) => j.verdict === "critical");
  const warning = watched.filter((j) => j.verdict === "warning");
  if (!critical.length && !warning.length) {
    return { ...base, value: "Running", status: "ok", summary: `${plural(watched.length, "job")} on time` };
  }
  const all = [...critical, ...warning].map((j) => `${j.job}: ${j.reason}`);
  return {
    ...base,
    value: `${critical.length + warning.length} of ${watched.length}`,
    status: critical.length ? "critical" : "warning",
    summary: all[0]!,
    ...lines(all),
  };
}

/** Pure: two cards from what GitHub told us. The database copy has its own, and is good only when a copy was really stored:
 *  a copy that was never set up is critical. Another check that was never set up is "off" and counts towards nothing. */
export function githubCheckCards(rows: GithubCheckRow[]): HealthCheck[] {
  const copy = rows.find((r) => r.key === BACKUP_FILE);
  const others = rows.filter((r) => r.key !== BACKUP_FILE && r.verdict !== "off");
  const off = copy?.verdict === "off";
  const offValue = rows.some((r) => r.reason.startsWith("Not set up")) ? "Not set up" : "Not measured";
  const backup: HealthCheck = {
    key: "backup",
    label: "Our own database copy",
    value: off ? offValue : !copy?.measured ? "Not measured" : copy.verdict === "ok" ? "Stored" : "No copy",
    status: copy?.verdict ?? "warning",
    summary: off ? copy.reason : !copy?.measured ? "Not measured" : copy.verdict === "ok" ? "Last night's copy of the database was stored" : copy.reason,
    detail: copy?.last_good_at ? `Last good copy ${mytMinute(copy.last_good_at)} MYT` : "No good copy of our own on record",
  };
  const base = { key: "github_checks", label: "Checks on GitHub" };
  if (!others.length) return [backup, { ...base, value: offValue, status: "off", summary: rows[0]?.reason ?? "Not set up" }];
  const unmeasured = others.filter((r) => !r.measured);
  const bad = others.filter((r) => r.measured && r.verdict !== "ok");
  const all = [
    ...bad.map((r) => `${r.label}: ${r.reason}`),
    ...(unmeasured.length ? [`${plural(unmeasured.length, "check")} not measured`] : []),
  ];
  if (!all.length) return [backup, { ...base, value: "OK", status: "ok", summary: `${plural(others.length, "check")} passed on time` }];
  const value = bad.length ? String(bad.length) : "Not measured";
  return [backup, { ...base, value, status: "warning", summary: all[0]!, ...lines(all) }];
}

/** Pure: every other waiting queue (the email outbox has its own card). */
export function queuesCheck(queues: QueueRow[]): HealthCheck {
  const base = { key: "queues", label: "Waiting queues" };
  const others = queues.filter((q) => q.name !== "email_outbox");
  const unreadable = others.filter((q): q is Extract<QueueRow, { ok: false }> => !q.ok);
  const read = others.filter((q): q is Extract<QueueRow, { ok: true }> => q.ok);
  const bad = read.filter((q) => q.verdict === "warning" || q.verdict === "critical");
  const all = [
    ...bad.filter((q) => q.verdict === "critical").map((q) => `${q.label}: ${q.reason}`),
    ...bad.filter((q) => q.verdict === "warning").map((q) => `${q.label}: ${q.reason}`),
    ...unreadable.map((q) => `${q.label}: could not be checked`),
  ];
  if (!all.length) {
    const waiting = read.reduce((a, q) => a + q.waiting, 0);
    return { ...base, value: "OK", status: "ok", summary: `${waiting} waiting across ${plural(read.length, "queue")}` };
  }
  const critical = bad.some((q) => q.verdict === "critical") || unreadable.length > 0;
  return { ...base, value: String(all.length), status: critical ? "critical" : "warning", summary: all[0]!, ...lines(all) };
}

/** Pure: the AI card. The verdict is the Services panel's "AI (Anthropic)" row;
 *  the lines name each feature and model whose newest call failed. */
export function aiCheck(stats: ServiceStats, groups: AiGroup[], hasKey: boolean, nowMs: number): HealthCheck {
  const base = { key: "ai", label: "AI" };
  if (!hasKey) return { ...base, value: "No key", status: "critical", summary: "ANTHROPIC_API_KEY is not set, so every AI call fails." };
  const v = serviceVerdict(stats, nowMs);
  if (stats.attempts24h === 0) return { ...base, value: "Idle", status: "ok", summary: "No AI calls in 24h" };
  const failing = groups
    .filter((g) => !g.latestOk)
    .map((g) => `${g.feature}, ${g.model}: ${g.failed} of ${g.total} failed in 24h. ${g.latestStatus != null ? aiFailureReason(g.latestStatus) : scrubError(g.latestError) ?? aiFailureReason(null)}`);
  const models = [...new Set(groups.map((g) => g.model))].sort().join(", ");
  if (v.verdict === "ok") {
    return {
      ...base,
      value: "Working",
      status: "ok",
      summary: `${plural(stats.attempts24h, "call")} in 24h${stats.failures24h ? `, ${stats.failures24h} failed but working since` : ""}`,
      ...(models ? { detail: `Models: ${models}` } : {}),
    };
  }
  const all = failing.length ? failing : [`${stats.failures24h} of ${stats.attempts24h} calls failed in 24h${v.note ? ` (${v.note})` : ""}`];
  return { ...base, value: v.verdict === "critical" ? "Problem" : "Check", status: v.verdict, summary: all[0]!, ...lines(all) };
}

/** Pure: screens that failed to show in 24 h. Critical once enough different people hit one. */
export function crashCheck(c: { users: number; pages: number; top: string | null }): HealthCheck {
  const base = { key: "crashes", label: "Screen crashes" };
  if (!c.users) return { ...base, value: "None", status: "ok", summary: "No screen crashed in 24h" };
  return {
    ...base,
    value: plural(c.users, "user"),
    status: c.users >= CRASH_CRITICAL_USERS ? "critical" : "warning",
    summary: `${plural(c.users, "user")} saw a crashed screen on ${plural(c.pages, "page")} in 24h`,
    ...(c.top ? { detail: `Most often: ${c.top}` } : {}),
  };
}

/** Pure: the failed sign-ins card, with the panel's verdict. Counts only, never an email or address. */
export function loginsCheck(s: { verdict: LoginsVerdict; failed_24h: number; rate_limited_24h: number }): HealthCheck {
  return {
    key: "logins",
    label: "Failed sign-ins",
    value: String(s.failed_24h),
    status: s.verdict,
    summary: `${plural(s.failed_24h, "failed sign-in")} in 24h, ${s.rate_limited_24h} stopped by the rate limit`,
    ...(s.verdict === "ok" ? {} : { detail: "The list of failed sign-ins shows which account is being tried" }),
  };
}

type Measured = { ok: true; verdict: "ok" | "warning" | "critical" } | { ok: false };

type MeasuredConnections =
  | { ok: true; verdict: "ok" | "warning" | "critical"; value: number; maxConnections: number; poolerCap: number; accounts: ReadonlyArray<{ account: string; used: number }> }
  | { ok: false };

function connectionFigures(c: MeasuredConnections): string {
  if (!c.ok || c.verdict === "ok") return "";
  const top = c.accounts.slice(0, 1).map((a) => `; ${a.account} ${a.used} of ${c.poolerCap}`).join("");
  return ` (${c.value} of ${c.maxConnections}${top})`;
}

type MeasuredServer =
  | { ok: true; verdict: "ok" | "warning" | "critical"; value: number; startedAt: string; restartedRecently: boolean }
  | { ok: false };

const mytMinute = (iso: string) => new Date(Date.parse(iso) + MYT_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ");
const answered = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

/** Pure: the database load card, the worst of the Database panel's verdicts.
 *  A metric that could not be read is a warning: a dead database already shows as db.ok false. */
export function databaseCheck(load: {
  server: MeasuredServer; longTransactions: Measured; lockWaits: Measured; connections: MeasuredConnections;
}): HealthCheck {
  const base = { key: "db_load", label: "Database load" };
  const parts: Array<[string, Measured]> = [
    ["Long-running transactions", load.longTransactions],
    ["Waiting on locks", load.lockWaits],
    ["Connections in use", load.connections],
    ["Restart and answer time", load.server],
  ];
  const of = (v: "warning" | "critical") => parts.filter(([, m]) => m.ok && m.verdict === v).map(([name]) => name);
  const critical = of("critical");
  const bad = [
    ...critical.map((n) => `${n}: critical`),
    ...of("warning").map((n) => `${n}: warning`),
    ...parts.filter(([, m]) => !m.ok).map(([n]) => `${n}: could not be checked`),
  ];
  const figures = connectionFigures(load.connections);
  const srv = load.server;
  const times = srv.ok ? `Answered in ${answered(srv.value)}; last database restart ${mytMinute(srv.startedAt)} MYT` : null;
  const said = bad.map((b) => {
    if (b.startsWith("Connections in use: ")) return `${b}${figures}`;
    if (b === "Restart and answer time: warning" && srv.ok) {
      return srv.restartedRecently ? `Database restarted in the last 24 h (${mytMinute(srv.startedAt)} MYT)` : `Database slow to answer (${answered(srv.value)})`;
    }
    return b;
  });
  if (!bad.length) {
    return { ...base, value: "OK", status: "ok", summary: "No long transactions, lock waits or connection pressure", ...(times ? { detail: times } : {}) };
  }
  const detail = [...said.slice(1, MAX_LINES), ...(times ? [times] : [])].join("; ");
  return { ...base, value: String(bad.length), status: critical.length ? "critical" : "warning", summary: said[0]!, ...(detail ? { detail } : {}) };
}

/** Pure: the database size card. A size is not a fault, so it is always ok when
 *  read; the hub keeps the figure so growth shows as a trend. */
export function databaseSizeCheck(size: { ok: true; value: number } | { ok: false }): HealthCheck {
  const base = { key: "db_size", label: "Database size" };
  if (!size.ok) return { ...base, value: "—", status: "warning", summary: "Could not read the database size." };
  const gb = `${(size.value / 1024 ** 3).toFixed(1)} GB`;
  return { ...base, value: gb, status: "ok", summary: `The database holds ${gb}` };
}

/** Pure: the database memory card. Not measured is a warning, never a pass. */
export function databaseMemoryCheck(now: MemoryNow): HealthCheck {
  const base = { key: "db_memory", label: "Database memory" };
  if (!now.ok) return { ...base, value: "Not measured", status: "warning", summary: `The database memory is not measured. ${now.error}.` };
  const swap = now.swapUsedPercent === null ? "" : `, and ${now.swapUsedPercent}% of the overflow space on disk (swap) is used`;
  const figures = `${now.leftPercent}% of the memory is free${swap}`;
  const detail = [
    ...(now.load1 === null ? [] : [`Server load ${now.load1}`]),
    ...(now.connections === null ? [] : [plural(now.connections, "connection")]),
    `measured ${mytMinute(now.at)} MYT`,
  ].join("; ");
  return {
    ...base,
    value: `${now.leftPercent}% free`,
    status: now.verdict,
    summary: now.verdict === "ok" ? figures : `The database server is short of memory: ${figures}`,
    detail,
  };
}

/** Pure: the outside services card. Email and AI have their own cards. Critical
 *  only when every one of several attempts failed; a single bad send is a warning. */
export function servicesCheck(rows: ServiceRow[]): HealthCheck {
  const base = { key: "services", label: "Outside services" };
  const watched = rows.filter((r) => !OWN_CARD_SERVICES.includes(r.key));
  const down = watched.filter((r) => (r.attempts_24h ?? 0) >= DOWN_MIN_ATTEMPTS && r.failures_24h === r.attempts_24h);
  const shaky = watched.filter(
    (r) => !down.includes(r) && (!r.ok || ((r.failures_24h === null || r.failures_24h > 0) && (r.status === "warning" || r.status === "critical"))),
  );
  const lostGps = shaky.some((r) => r.key.startsWith("gps_") && r.status === "critical");
  const all = [
    ...down.map((r) => `${r.name}: all ${r.attempts_24h} attempts failed in 24h`),
    ...shaky.map((r) => {
      if (!r.ok) return `${r.name}: could not be checked`;
      return r.failures_24h === null ? `${r.name}: ${r.note ?? "needs a look"}` : `${r.name}: ${r.failures_24h} of ${r.attempts_24h} attempts failed in 24h`;
    }),
  ];
  if (!all.length) return { ...base, value: "OK", status: "ok", summary: "No outside service is failing" };
  return { ...base, value: String(all.length), status: down.length || lostGps ? "critical" : "warning", summary: all[0]!, ...lines(all) };
}

/** Nothing written in the first hours of a working day is normal. */
export const QUIET_START_HOURS = 3;

/** Pure: how busy the system is, the hub's Load signal. Volume is not a fault, except none at all in the working hours of a
 *  working day: intake may be broken. Nights, weekends and public holidays are not judged. */
export function trafficCheck(documents: { in24h: number; sinceOpen: number }, day: WorkingDay, nowMs: number): HealthCheck {
  const base = {
    key: "traffic",
    label: "Documents (24 h)",
    value: String(documents.in24h),
    detail: "Sales orders, delivery orders and purchase orders created, both companies",
  };
  const silent = day.working && documents.sinceOpen === 0 && nowMs >= day.openMs + QUIET_START_HOURS * 3_600_000;
  if (!silent) return { ...base, status: "ok", summary: `${plural(documents.in24h, "document")} written in 24 h` };
  const wholeDay = nowMs >= day.closeMs;
  return {
    ...base,
    status: wholeDay ? "critical" : "warning",
    summary: wholeDay ? "No documents written in the whole working day" : "No documents written since 9:00 on a working day",
  };
}

/** Pure: newest first, failed AI calls and jobs whose last run failed. */
export function healthProblems(aiCalls: AiFailedCall[], jobs: JobRow[]): HealthProblem[] {
  const ai = aiCalls.map((c) => ({
    at: c.at,
    what: "AI call failed",
    where: `${c.feature}, ${c.model}`,
    error: c.status != null ? aiFailureReason(c.status) : scrubError(c.error),
  }));
  const failedJobs = jobs
    .filter((j) => j.job !== HEALTH_HUB_JOB && j.last_status === "error" && j.last_start)
    .map((j) => ({ at: j.last_start!, what: "Background job failed", where: j.job, error: scrubError(j.last_error) }));
  return [...ai, ...failedJobs].sort((a, b) => b.at.localeCompare(a.at)).slice(0, MAX_LINES);
}

/** Pure: the report from what was measured. A part that could not be measured
 *  arrives as a ready-made "could not be checked" card, never as a gap. */
export function buildHealthReport(m: {
  nowMs: number;
  db: HubHealthReport["db"];
  checks: HealthCheck[];
  problems: HealthProblem[];
  counts: HubHealthReport["counts"];
  r2?: Probe;
}): HubHealthReport {
  return {
    ok: m.db.ok && !(m.r2?.bound && !m.r2.ok) && !m.checks.some((c) => c.status === "critical"),
    time: new Date(m.nowMs).toISOString(),
    db: m.db,
    ...(m.r2 ? { r2: m.r2 } : {}),
    counts: m.counts,
    checks: m.checks,
    problems: m.problems,
  };
}

const unchecked = (key: string, label: string, status: HealthStatus = "critical"): HealthCheck => ({ key, label, value: "—", status, summary: "Could not be checked." });
const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

async function readAi(db: DB, cutoffIso: string) {
  const stats = await db.get<{ last_success_at: unknown; last_failure_at: unknown; attempts_24h: number | null; failures_24h: number | null }>(aiServiceQuery(cutoffIso));
  const groups = await db.execute<{
    feature: string; model: string; total: number; failed: number;
    latest_ok: boolean; latest_status: number | null; latest_error: string | null;
  }>(sql`
    -- company-scope: system-wide IT health aggregates, no row data returned
    SELECT feature, model, count(*)::int AS total, count(*) FILTER (WHERE NOT ok)::int AS failed,
           (array_agg(ok ORDER BY created_at DESC))[1] AS latest_ok,
           (array_agg(http_status ORDER BY created_at DESC))[1] AS latest_status,
           (array_agg(left(error, 300) ORDER BY created_at DESC))[1] AS latest_error
      FROM public.ai_usage_events
     WHERE created_at >= ${cutoffIso}
     GROUP BY feature, model`);
  const failed = await db.execute<{ created_at: string; feature: string; model: string; http_status: number | null; error: string | null }>(sql`
    -- company-scope: system-wide IT health, feature / model / status only
    SELECT created_at, feature, model, http_status, left(error, 300) AS error
      FROM public.ai_usage_events
     WHERE NOT ok AND created_at >= ${cutoffIso}
     ORDER BY created_at DESC LIMIT ${MAX_LINES}`);
  return {
    stats: {
      lastSuccessAt: iso(stats.last_success_at),
      lastFailureAt: iso(stats.last_failure_at),
      attempts24h: Number(stats.attempts_24h ?? 0),
      failures24h: Number(stats.failures_24h ?? 0),
    } satisfies ServiceStats,
    groups: [...groups].map((g): AiGroup => ({
      feature: g.feature, model: g.model, total: Number(g.total), failed: Number(g.failed),
      latestOk: g.latest_ok === true, latestStatus: g.latest_status == null ? null : Number(g.latest_status), latestError: g.latest_error,
    })),
    failed: [...failed].map((f): AiFailedCall => ({
      at: iso(f.created_at) ?? String(f.created_at), feature: f.feature, model: f.model,
      status: f.http_status == null ? null : Number(f.http_status), error: f.error,
    })),
  };
}

async function readCrashes(db: DB, cutoffIso: string) {
  const [r] = await db.execute<{ users: number; pages: number; top: string | null }>(sql`
    -- company-scope: system-wide IT health counts, one page path and no row data
    WITH crash AS (
      SELECT user_id, route FROM public.client_errors
       WHERE last_seen_at >= ${cutoffIso}
         AND ${sql.raw(IS_SCREEN_CRASH)}
    )
    SELECT count(DISTINCT user_id)::int AS users, count(DISTINCT route)::int AS pages,
           (SELECT route FROM crash GROUP BY route ORDER BY count(*) DESC, route LIMIT 1) AS top
      FROM crash`);
  return { users: Number(r.users), pages: Number(r.pages), top: r.top || null };
}

async function readDocumentsWritten(db: DB, cutoffIso: string, openIso: string) {
  const table = (name: string) => sql`(SELECT created_at FROM ${sql.raw(name)} WHERE created_at >= ${cutoffIso})`;
  const r = await db.get<{ in_24h: number; since_open: number }>(sql`
    -- company-scope: deliberately cross-company. An ops load figure for the IT hub
    -- (is anything being written at all), two counts and no row data.
    SELECT count(*)::int AS in_24h, (count(*) FILTER (WHERE created_at >= ${openIso}))::int AS since_open
      FROM (${table("scm.mfg_sales_orders")} UNION ALL ${table("scm.delivery_orders")} UNION ALL ${table("scm.purchase_orders")}) d`);
  return { in24h: Number(r.in_24h), sinceOpen: Number(r.since_open) };
}

export interface HealthReadings {
  jobs: JobRow[] | null;
  queues: QueueRow[] | null;
  github: GithubCheckRow[] | null;
  logins: Awaited<ReturnType<typeof failedLoginsSummary>> | null;
  load: DatabaseLoad | null;
  memory: MemoryNow | null;
  services: ServiceRow[] | null;
  inside: Inside | null;
  kept: HealthKept | null;
}

/** Measures with whatever still works: a failed part becomes a red card. Never throws. */
export async function measureHealthForHub(env: Env, nowMs: number): Promise<{ report: HubHealthReport; readings: HealthReadings }> {
  const readings: HealthReadings = { jobs: null, queues: null, github: null, logins: null, load: null, memory: null, services: null, inside: null, kept: null };
  let db: DB | null = null;
  try {
    db = getDb(env);
  } catch {
    console.error("[health-hub] no database binding");
  }

  const t0 = Date.now();
  let dbState: HubHealthReport["db"];
  try {
    if (!db) throw new Error("no database");
    await db.execute(sql`SELECT 1 AS x`);
    dbState = { ok: true, latency_ms: Date.now() - t0 };
  } catch {
    console.error("[health-hub] database check failed");
    dbState = { ok: false, latency_ms: Date.now() - t0, error: "Did not answer a live query" };
  }

  let jobs: JobRow[] = [];
  let queues: QueueRow[] = [];
  let ai: Awaited<ReturnType<typeof readAi>> | null = null;
  const checks: HealthCheck[] = [];
  const counts: HubHealthReport["counts"] = {};

  try {
    if (!db) throw new Error("no database");
    queues = await readQueues(db, env);
    readings.queues = queues;
    const outbox = queues.find((q) => q.name === "email_outbox");
    if (outbox?.ok) counts.email_waiting = outbox.waiting;
    checks.push(emailCheck(outbox, !!env.RESEND_API_KEY));
    checks.push(queuesCheck(queues));
  } catch {
    console.error("[health-hub] queues could not be read");
    checks.push(unchecked("email", "Email"), unchecked("queues", "Waiting queues"));
  }
  try {
    if (!db) throw new Error("no database");
    jobs = await readJobs(db, env, nowMs);
    readings.jobs = jobs.filter((j) => j.job !== HEALTH_HUB_JOB);
    checks.push(jobsCheck(jobs));
    counts.jobs_failing = jobs.filter((j) => j.job !== HEALTH_HUB_JOB && j.verdict !== "ok").length;
  } catch {
    console.error("[health-hub] job runs could not be read");
    checks.push(unchecked("jobs", "Background jobs"));
  }
  try {
    readings.github = githubCheckRows(await storedGithubReading(env), !!env.GITHUB_TOKEN, nowMs);
    checks.push(...githubCheckCards(readings.github));
  } catch {
    console.error("[health-hub] the GitHub checks could not be read");
    checks.push(unchecked("backup", "Our own database copy", "warning"), unchecked("github_checks", "Checks on GitHub", "warning"));
  }
  try {
    if (!db) throw new Error("no database");
    ai = await readAi(db, new Date(nowMs - DAY_MS).toISOString());
    checks.push(aiCheck(ai.stats, ai.groups, !!env.ANTHROPIC_API_KEY, nowMs));
    counts.ai_calls_24h = ai.stats.attempts24h;
    counts.ai_failures_24h = ai.stats.failures24h;
  } catch {
    console.error("[health-hub] AI calls could not be read");
    checks.push(unchecked("ai", "AI"));
  }
  try {
    if (!db) throw new Error("no database");
    const crashes = await readCrashes(db, new Date(nowMs - DAY_MS).toISOString());
    checks.push(crashCheck(crashes));
    counts.users_with_crashes_24h = crashes.users;
  } catch {
    console.error("[health-hub] screen crashes could not be read");
    checks.push(unchecked("crashes", "Screen crashes", "warning"));
  }
  try {
    if (!db) throw new Error("no database");
    const logins = await failedLoginsSummary(env);
    readings.logins = logins;
    checks.push(loginsCheck(logins));
    counts.failed_logins_24h = logins.failed_24h;
  } catch {
    console.error("[health-hub] failed sign-ins could not be read");
    checks.push(unchecked("logins", "Failed sign-ins", "warning"));
  }
  try {
    if (!db) throw new Error("no database");
    const load = await readDatabaseLoad(db, await largestTablesDue(env, nowMs));
    readings.load = load;
    checks.push(databaseCheck(load), databaseSizeCheck(load.databaseSize));
  } catch {
    console.error("[health-hub] database load could not be read");
    checks.push(unchecked("db_load", "Database load", "warning"), databaseSizeCheck({ ok: false }));
  }
  try {
    readings.memory = await readMemoryNow(env, nowMs);
    checks.push(databaseMemoryCheck(readings.memory));
  } catch {
    console.error("[health-hub] database memory could not be read");
    checks.push(databaseMemoryCheck({ ok: false, error: "The record could not be read" }));
  }
  try {
    if (!db) throw new Error("no database");
    readings.services = await readServices(db, env, nowMs);
    checks.push(servicesCheck(readings.services));
  } catch {
    console.error("[health-hub] outside services could not be read");
    checks.push(unchecked("services", "Outside services", "warning"));
  }
  try {
    if (!db) throw new Error("no database");
    const day = workingDay(nowMs, await readHolidayToday(db, nowMs));
    const documents = await readDocumentsWritten(db, new Date(nowMs - DAY_MS).toISOString(), new Date(day.openMs).toISOString());
    checks.push(trafficCheck(documents, day, nowMs));
    counts.documents_24h = documents.in24h;
  } catch {
    console.error("[health-hub] documents written could not be read");
    checks.push(unchecked("traffic", "Documents (24 h)", "warning"));
  }

  try {
    readings.inside = await readInside(env);
    checks.push(insideCard(readings.inside));
  } catch {
    console.error("[health-hub] the inside connections could not be read");
    checks.push(unchecked("connections", "Inside connections", "warning"));
  }
  readings.kept = await readHealthKept(env);
  checks.push(stockCard(readings.kept.stock, nowMs));
  Object.assign(counts, countsOf(readings.kept.counts, nowMs));
  try {
    if (!db) throw new Error("no database");
    Object.assign(counts, await readPeopleCounts(db));
  } catch {
    console.error("[health-hub] the people counts could not be read");
  }

  const r2 = readings.inside?.storage;
  return { report: buildHealthReport({ nowMs, db: dbState, checks, problems: healthProblems(ai?.failed ?? [], jobs), counts, ...(r2 ? { r2 } : {}) }), readings };
}

/** The 5-minute cron job. Not set up => { sent: false }, nothing measured, nothing
 *  thrown. A hub that refuses throws, so job_runs records the failure and the
 *  job alarm tells IT. */
export async function sendHealthReportToHub(env: Env, nowMs: number): Promise<{ sent: false } | { sent: true; ok: boolean; checks: number }> {
  const target = hubTarget(env);
  if (!target) return { sent: false };
  const { report, readings } = await measureHealthForHub(env, nowMs);
  const res = await fetch(`${target.base}/api/v1/sys/health`, {
    method: "POST",
    headers: { Authorization: `Bearer ${target.key}`, "Content-Type": "application/json" },
    body: JSON.stringify(report),
    signal: AbortSignal.timeout(HUB_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`hub answered HTTP ${res.status}: ${scrubError((await res.text()).slice(0, 200)) ?? ""}`);
  await sendHealthDetails(env, target, report, readings, nowMs);
  return { sent: true, ok: report.ok, checks: report.checks.length };
}
