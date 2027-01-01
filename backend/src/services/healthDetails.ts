import { sql } from "drizzle-orm";
import { getDb, type DB } from "../db/client";
import { SLOW_ANSWER_MS, type DatabaseLoad } from "../routes/systemHealthDatabase";
import type { ServiceRow } from "../routes/systemHealthServices";
import type { Env } from "../types";
import { writeAudit } from "./audit";
import { IS_SCREEN_CRASH } from "./clientErrors";
import { statementShape, type MemoryNow } from "./databaseMemory";
import type { GithubCheckRow } from "./githubChecks";
import type { HealthReadings, HealthStatus, HubHealthReport } from "./healthHub";
import { closeQueueFailures, listedReason, readOpenTransferItems, readQueueFailures, readQueues, type JobRow, type QueueRow } from "./healthMeasures";
import { scrubError } from "./serviceHealth";

type DetailStatus = HealthStatus | "not_measured";
type Row = Record<string, string | number | boolean | null>;
export interface DetailSection {
  status: DetailStatus;
  summary: string;
  read_at: string | null;
  total: number;
  rows: Row[];
}

const SEND_TIMEOUT_MS = 15_000;
const READ_TIMEOUT = "2s";
const ROWS_MAX = 100;
const ITEMS_MAX = 500;
const TABLES_KEY = "health:largest-tables";
const TABLES_KEPT_SECONDS = 7 * 86_400;
const TABLES_AGAIN_MS = 12 * 3_600_000;
const NIGHT_HOURS_UTC = [18, 19, 20];
const CLOSED_FROM_HUB = "system_health.closed_from_hub";

export const HUB_CLOSABLE = ["email_outbox", "venture_portal_outbox", "sync_command", "scan_jobs", "connect_signals", "mail_inbox"];
const HANDLED_BY: Record<string, string> = { connect_payment_pushes: "Finance", hris_clock: "HR" };
const handledBy = (queue: string) => HANDLED_BY[queue] ?? "IT";

const RANKS: Record<DetailStatus, number> = { off: 0, ok: 1, not_measured: 2, warning: 3, critical: 4 };
const worst = (all: DetailStatus[]): DetailStatus => all.reduce((a, b) => (RANKS[b] > RANKS[a] ? b : a), "off");
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function hidePersonal(text: string | null): string {
  return (listedReason(text) ?? "")
    .replace(/\/(?!v\d+\b)[^\s/?"']*\d[^\s/?"']*/g, "/:id")
    .replace(/(?<![\w-])\+?\d(?:[ -]?\d){8,}(?![\w-])/g, "[number]");
}

export function shortAddress(ip: string): string {
  return ip.includes(":") ? `${ip.split(":").slice(0, 3).join(":")}:*` : ip.replace(/\.\d+$/, ".*");
}

const unread = (why: string): DetailSection => ({ status: "not_measured", summary: why, read_at: null, total: 0, rows: [] });

export function jobsSection(jobs: JobRow[] | null, readAt: string): DetailSection {
  if (!jobs) return unread("The jobs could not be read");
  const wrong = jobs.filter((j) => j.verdict === "warning" || j.verdict === "critical");
  const rows = [...jobs].sort((a, b) => RANKS[b.verdict] - RANKS[a.verdict] || a.job.localeCompare(b.job));
  return {
    status: worst(jobs.map((j) => j.verdict)),
    summary: wrong.length ? `${wrong.length} of ${count(jobs.length, "job needs", "jobs need")} a look` : `${count(jobs.length, "job", "jobs")} on time`,
    read_at: readAt,
    total: rows.length,
    rows: rows.map((j) => ({
      name: j.job,
      status: j.verdict,
      note: [j.reason, j.last_status === "error" ? hidePersonal(j.last_error) : ""].filter(Boolean).join(". "),
      last_at: j.last_start,
      last_good_at: j.last_good_at,
    })),
  };
}

const openOf = (q: Extract<QueueRow, { ok: true }>) => q.failed + q.refused + q.older;

export function transfersSection(queues: QueueRow[] | null, readAt: string): DetailSection {
  if (!queues) return unread("The transfers could not be read");
  const rows = queues.map((q): Row & { status: DetailStatus } => {
    const base = { key: q.name, label: q.label, handled_by: handledBy(q.name) };
    if (!q.ok) return { ...base, status: "not_measured", note: "Could not be read", can_close: false, open: null };
    return {
      ...base,
      status: q.verdict,
      note: [q.reason, q.older ? `${q.older} older, counted but not warned about` : ""].filter(Boolean).join(". "),
      can_close: q.closable && HUB_CLOSABLE.includes(q.name),
      open: openOf(q),
      waiting: q.waiting,
      oldest_waiting_min: q.oldest_waiting_min,
      failed: q.failed,
      refused: q.refused,
      older: q.older,
      last_good_at: q.last_success_at,
    };
  });
  const wrong = rows.filter((r) => RANKS[r.status] >= RANKS.not_measured).length;
  return {
    status: worst(rows.map((r) => r.status)),
    summary: wrong ? `${wrong} of ${count(rows.length, "transfer needs", "transfers need")} a look` : `${count(rows.length, "transfer", "transfers")} working`,
    read_at: readAt,
    total: rows.length,
    rows: rows.sort((a, b) => RANKS[b.status] - RANKS[a.status]),
  };
}

export function backupsSection(checks: GithubCheckRow[] | null, readAt: string): DetailSection {
  if (!checks) return unread("The checks on GitHub could not be read");
  const rows = checks.map((c) => ({ name: c.label, status: (c.verdict !== "off" && !c.measured ? "not_measured" : c.verdict) as DetailStatus, note: c.reason, last_at: c.last_good_at }));
  const wrong = rows.filter((r) => RANKS[r.status] >= RANKS.not_measured);
  const allOff = rows.every((r) => r.status === "off");
  return {
    status: worst(rows.map((r) => r.status)),
    summary: wrong[0] ? `${wrong[0].name}: ${wrong[0].note}` : allOff ? rows[0]?.note ?? "Not set up" : "The last copy and the daily checks are good",
    read_at: readAt,
    total: rows.length,
    rows,
  };
}

const SIZE = (bytes: number) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`);

const malaysiaTime = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export type KeptTables = { at: string; tables: Array<{ name: string; bytes: number }> };

export function databaseSection(load: DatabaseLoad | null, memory: MemoryNow | null, kept: KeptTables | null, readAt: string): DetailSection {
  const rows: Array<Row & { status: DetailStatus }> = [];
  const add = (name: string, metric: { ok: boolean; verdict?: HealthStatus } | undefined, value: () => string, note = "") =>
    rows.push({ name, status: metric?.ok ? metric.verdict ?? "ok" : "not_measured", value: metric?.ok ? value() : "", note: metric?.ok ? note : "Could not be read", read_at: readAt });
  const server = load?.server;
  const size = load?.databaseSize;
  const connections = load?.connections;
  const long = load?.longTransactions;
  const locks = load?.lockWaits;
  add("Answer time", server?.ok ? { ok: true, verdict: server.value >= SLOW_ANSWER_MS ? "warning" : "ok" } : server, () => `${server?.ok ? server.value : ""} ms`);
  add("Last restart", server?.ok ? { ok: true, verdict: server.restartedRecently ? "warning" : "ok" } : server, () => (server?.ok ? malaysiaTime(server.startedAt) : ""));
  add("Size", size, () => (size?.ok ? SIZE(size.value) : ""));
  rows.push(
    memory?.ok
      ? { name: "Memory", status: memory.verdict, value: `${memory.leftPercent}% free`, note: memory.swapUsedPercent === null ? "" : `${memory.swapUsedPercent}% of the overflow space on disk is used`, read_at: memory.at }
      : { name: "Memory", status: "not_measured", value: "", note: memory?.error ?? "Could not be read", read_at: null },
  );
  add("Connections in use", connections, () => (connections?.ok ? `${connections.value} of ${connections.maxConnections}` : ""));
  add("Waiting for each other", locks, () => String(locks?.ok ? locks.value : ""));
  add("Questions open over 30 seconds", long, () => String(long?.ok ? long.value : ""), long?.ok && long.hiddenSessions ? `${count(long.hiddenSessions, "connection", "connections")} could not be looked into, so there may be more` : "");
  for (const s of long?.ok ? long.sessions : []) {
    rows.push({ name: "Long question", status: "warning", value: `${Math.round(s.seconds)} s`, note: statementShape(s.query ?? "").slice(0, 200), read_at: readAt });
  }
  for (const t of kept?.tables ?? []) rows.push({ name: `Large table: ${t.name}`, status: "ok", value: SIZE(t.bytes), note: "Read once a night", read_at: kept?.at ?? null });
  const wrong = rows.filter((r) => RANKS[r.status] >= RANKS.not_measured);
  return {
    status: worst(rows.map((r) => r.status)),
    summary: wrong[0] ? `${wrong[0].name}: ${wrong[0].value || wrong[0].note}` : `${size?.ok ? SIZE(size.value) : "Size not read"}, answering${kept ? "" : ". The largest tables are read at night"}`,
    read_at: readAt,
    total: rows.length,
    rows,
  };
}

const serviceStatus = (s: ServiceRow): DetailStatus => {
  if (!s.ok || s.status === "unknown") return "not_measured";
  return s.status === "not_set_up" || s.status === "not_tracked_yet" ? "off" : s.status;
};

export function servicesSection(services: ServiceRow[] | null, readAt: string): DetailSection {
  if (!services) return unread("The outside services could not be read");
  const rows = services.map((s) => ({
    name: s.name,
    status: serviceStatus(s),
    value: s.attempts_24h === null ? "" : `${s.attempts_24h} in 24 hours, ${s.failures_24h ?? 0} failed`,
    note: s.ok ? [s.note, s.status === "warning" || s.status === "critical" ? hidePersonal(s.last_error) : ""].filter(Boolean).join(". ") : "Could not be read",
    last_at: s.last_success_at,
  }));
  const wrong = rows.filter((r) => RANKS[r.status] >= RANKS.not_measured).length;
  return {
    status: worst(rows.map((r) => r.status)),
    summary: wrong ? `${wrong} of ${count(rows.length, "service needs", "services need")} a look` : "No outside service is failing",
    read_at: readAt,
    total: rows.length,
    rows,
  };
}

export function signInsSection(logins: HealthReadings["logins"], staffNumbers: Map<number, string>, readAt: string): DetailSection {
  if (!logins) return unread("The failed sign-ins could not be read");
  const time = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
  const who = (userId: number | null) => {
    if (userId === null) return "Unknown account";
    const staffNumber = staffNumbers.get(userId);
    return staffNumber ? `Staff number ${staffNumber}` : `Account ${userId} (no staff number)`;
  };
  const rows = [
    ...logins.top_emails_24h.map((r) => ({ who: who(r.user_id === null ? null : Number(r.user_id)), kind: "Account", count: r.failures, last_at: time(r.last_attempt_at) })),
    ...logins.top_ips_24h.map((r) => ({ who: shortAddress(r.ip ?? ""), kind: "Internet address", count: r.failures, last_at: time(r.last_attempt_at) })),
  ];
  return { status: logins.verdict, summary: `${count(logins.failed_24h, "failed sign-in", "failed sign-ins")} in 24 hours, ${logins.rate_limited_24h} stopped for too many tries`, read_at: readAt, total: rows.length, rows };
}

async function limited<T>(db: DB, read: (tx: DB) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = ${sql.raw(`'${READ_TIMEOUT}'`)}`);
    return read(tx as unknown as DB);
  });
}

export function errorKind(message: string, crash: boolean): string {
  if (crash) return "Page stopped";
  return /^\[[^\]]*\] (GET|POST|PUT|PATCH|DELETE) /.test(message) ? "Request failed" : "Error on the page";
}

async function readErrors(db: DB, cutoffIso: string, status: DetailStatus, readAt: string): Promise<DetailSection> {
  const found = [...await db.execute<{ message: string; route: string; n: number; people: number; last_at: string; crash: boolean; total: number }>(sql`
    -- company-scope: IT health list across companies: page address, message and counts, no name
    WITH g AS (
      SELECT max(message) AS message, max(route) AS route, sum(count)::int AS n, count(DISTINCT user_id)::int AS people,
             max(last_seen_at) AS last_at, bool_or(${sql.raw(IS_SCREEN_CRASH)}) AS crash
        FROM public.client_errors WHERE last_seen_at >= ${cutoffIso} AND message NOT LIKE '[slow %' GROUP BY dedup_hash
    )
    SELECT left(message, 300) AS message, route, n, people, last_at, crash, count(*) OVER ()::int AS total
      FROM g ORDER BY crash DESC, n DESC LIMIT ${ROWS_MAX}`)];
  const total = found[0]?.total ?? 0;
  return {
    status,
    summary: total ? `${count(total, "kind of error", "kinds of error")} in 24 hours` : "No error in 24 hours",
    read_at: readAt,
    total,
    rows: found.map((r) => ({
      kind: errorKind(r.message, r.crash),
      place: hidePersonal(r.route) || "unknown page",
      message: hidePersonal(r.message.replace(/^\[([^\]]*)\]\s*/, r.crash ? "" : "$1: ")),
      count: r.n,
      people: r.people,
      last_at: r.last_at,
    })),
  };
}

async function readItems(db: DB, queues: QueueRow[], readAt: string): Promise<DetailSection> {
  const rows: Row[] = [];
  const withOpen = queues.filter((q): q is Extract<QueueRow, { ok: true }> => q.ok && openOf(q) > 0);
  if (withOpen.some((q) => q.name === "connect_signals" || q.name === "hris_clock")) {
    for (const r of await limited(db, readOpenTransferItems)) rows.push({ transfer: r.queue, what: r.what, status: r.status === "refused" ? "Refused" : "Failed", reason: hidePersonal(r.reason), at: r.at });
  }
  for (const q of withOpen.filter((w) => w.listed)) {
    const page = await limited(db, (tx) => readQueueFailures(tx, q.name, 0));
    for (const r of page?.rows ?? []) rows.push({ transfer: q.name, what: r.what, status: r.older ? "Failed before we counted" : "Failed", reason: hidePersonal(r.reason), at: r.at });
  }
  return { status: rows.length ? "warning" : "ok", summary: `${rows.length} not sent`, read_at: readAt, total: withOpen.reduce((a, q) => a + openOf(q), 0), rows: rows.slice(0, ITEMS_MAX) };
}

async function readStaffNumbers(db: DB, logins: HealthReadings["logins"]): Promise<Map<number, string>> {
  const ids = [...new Set((logins?.top_emails_24h ?? []).flatMap((r) => (r.user_id === null ? [] : [Number(r.user_id)])))];
  if (!ids.length) return new Map();
  const found = await db.execute<{ user_id: number; emp_no: string }>(sql`
    -- company-scope: IT health: staff numbers of the accounts with failed sign-ins, any company
    SELECT user_id, min(emp_no) AS emp_no FROM public.hr_employees
     WHERE user_id IN (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) GROUP BY user_id`);
  return new Map([...found].map((r) => [Number(r.user_id), r.emp_no]));
}

async function keptTables(env: Env): Promise<KeptTables | null> {
  return (await env.SESSION_CACHE?.get<KeptTables>(TABLES_KEY, "json")) ?? null;
}

export async function largestTablesDue(env: Env, nowMs: number): Promise<boolean> {
  if (!env.SESSION_CACHE || !NIGHT_HOURS_UTC.includes(new Date(nowMs).getUTCHours())) return false;
  try {
    const kept = await keptTables(env);
    return !kept || nowMs - Date.parse(kept.at) > TABLES_AGAIN_MS;
  } catch (e) {
    console.error(`[health-hub] largest tables of last night: ${scrubError(e instanceof Error ? e.message : e)}`);
    return false;
  }
}

async function tablesOfLastNight(env: Env, load: DatabaseLoad | null, readAt: string): Promise<KeptTables | null> {
  const fresh = load?.databaseSize.ok ? load.databaseSize.largestTables : [];
  const now: KeptTables | null = fresh.length ? { at: readAt, tables: fresh } : null;
  try {
    if (!now) return await keptTables(env);
    await env.SESSION_CACHE?.put(TABLES_KEY, JSON.stringify(now), { expirationTtl: TABLES_KEPT_SECONDS });
  } catch (e) {
    console.error(`[health-hub] largest tables of last night: ${scrubError(e instanceof Error ? e.message : e)}`);
  }
  return now;
}

export async function buildHealthDetails(env: Env, db: DB, report: HubHealthReport, readings: HealthReadings, nowMs: number): Promise<{ time: string; sections: Record<string, DetailSection> }> {
  const readAt = new Date(nowMs).toISOString();
  const server = readings.load?.server;
  const calm = report.db.ok && report.db.latency_ms < SLOW_ANSWER_MS && server?.ok === true && server.value < SLOW_ANSWER_MS;
  const crashes: DetailStatus = report.checks.find((c) => c.key === "crashes")?.status ?? "not_measured";
  const why = calm ? "Could not be read" : "Not read: the database is busy";
  const extra = async <T,>(what: string, read: () => Promise<T>, otherwise: T): Promise<T> => {
    if (!calm) return otherwise;
    try {
      return await read();
    } catch (e) {
      console.error(`[health-hub] details, ${what}: ${scrubError(e instanceof Error ? e.message : e)}`);
      return otherwise;
    }
  };
  const t0 = Date.now();
  const items = await extra("transfer items", () => readItems(db, readings.queues ?? [], readAt), unread(why));
  const errors = await extra("errors", () => limited(db, (tx) => readErrors(tx, new Date(nowMs - 86_400_000).toISOString(), crashes, readAt)), unread(why));
  const staffNumbers = await extra("staff numbers", () => limited(db, (tx) => readStaffNumbers(tx, readings.logins)), new Map<number, string>());
  console.log(`[health-hub] added reads took ${Date.now() - t0} ms`);
  const tables = await tablesOfLastNight(env, readings.load, readAt);
  return {
    time: readAt,
    sections: {
      jobs: jobsSection(readings.jobs, readAt),
      transfers: transfersSection(readings.queues, readAt),
      transfer_items: items,
      errors,
      backups: backupsSection(readings.github, readAt),
      database: databaseSection(readings.load, readings.memory, tables, readAt),
      services: servicesSection(readings.services, readAt),
      sign_ins: signInsSection(readings.logins, staffNumbers, readAt),
    },
  };
}

type CloseAsked = { id: number; transfer: string; through: string; asked_by: string };
type CloseAnswer = { id: number; ok: boolean; closed: number | null; error: string | null };

export function readAsked(body: unknown): CloseAsked[] {
  const requests = (body as { requests?: unknown } | null)?.requests;
  if (!Array.isArray(requests)) return [];
  return requests.slice(0, 20).filter(
    (r): r is CloseAsked => Number.isSafeInteger(r?.id) && typeof r.transfer === "string" && typeof r.through === "string" && typeof r.asked_by === "string",
  );
}

async function closeOne(env: Env, db: DB, asked: CloseAsked, before: QueueRow[], readAt: string): Promise<CloseAnswer> {
  const refuse = (error: string): CloseAnswer => ({ id: asked.id, ok: false, closed: null, error });
  if (!HUB_CLOSABLE.includes(asked.transfer)) return refuse("This one is closed in Houzs ERP by the people who handle it");
  const through = Date.parse(asked.through);
  if (Number.isNaN(through) || through > Date.parse(readAt)) return refuse("The time the list was read is missing or wrong");
  const entityId = `hub-${asked.id}`;
  try {
    const [done] = await db.execute<{ meta: string }>(sql`
      SELECT meta FROM public.audit_events
       WHERE entity_type = 'health_transfer' AND entity_id = ${entityId} AND action = ${CLOSED_FROM_HUB}
       ORDER BY id DESC LIMIT 1`);
    if (done) {
      const earlier = JSON.parse(done.meta) as { transfer: string; through: string; closed: number };
      if (earlier.transfer === asked.transfer && earlier.through === asked.through) return { id: asked.id, ok: true, closed: earlier.closed, error: null };
    }
    await closeQueueFailures(db, asked.transfer, new Date(through).toISOString(), null);
    const openIn = (queues: QueueRow[]) => {
      const q = queues.find((x) => x.name === asked.transfer);
      return q?.ok ? openOf(q) : 0;
    };
    const closed = Math.max(0, openIn(before) - openIn(await readQueues(db, env)));
    const askedBy = asked.asked_by.slice(0, 100);
    await writeAudit(env, {
      action: CLOSED_FROM_HUB,
      entityType: "health_transfer",
      entityId,
      summary: `${closed} failed in ${asked.transfer} marked as dealt with from the IT Hub by ${askedBy}`,
      meta: { transfer: asked.transfer, through: asked.through, closed, asked_by: askedBy },
    });
    return { id: asked.id, ok: true, closed, error: null };
  } catch (e) {
    console.error(`[health-hub] close ${asked.transfer}: ${scrubError(e instanceof Error ? e.message : e)}`);
    return refuse("Houzs ERP could not save it");
  }
}

export async function sendHealthDetails(env: Env, target: { base: string; key: string }, report: HubHealthReport, readings: HealthReadings, nowMs: number): Promise<"sent" | "not sent"> {
  const post = (path: string, body: unknown) =>
    fetch(`${target.base}/api/v1/sys/health/details${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${target.key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  try {
    const db = getDb(env);
    const details = await buildHealthDetails(env, db, report, readings, nowMs);
    const res = await post("", details);
    if (!res.ok) {
      console.error(`[health-hub] details not taken: HTTP ${res.status}`);
      return "not sent";
    }
    const asked = readAsked(await res.json());
    if (!asked.length) return "sent";
    const results: CloseAnswer[] = [];
    for (const request of asked) results.push(await closeOne(env, db, request, readings.queues ?? [], details.time));
    const answered = await post("/results", { results });
    if (!answered.ok) console.error(`[health-hub] results not taken: HTTP ${answered.status}`);
    return "sent";
  } catch (e) {
    console.error(`[health-hub] details: ${scrubError(e instanceof Error ? e.message : e)}`);
    return "not sent";
  }
}
