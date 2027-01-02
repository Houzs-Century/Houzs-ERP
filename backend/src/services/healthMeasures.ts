import { sql, type SQL } from "drizzle-orm";
import type { DB } from "../db/client";
import type { Env } from "../types";
import { isAutoCountSyncDisabled } from "./autocount";
import { scrubError } from "./serviceHealth";
import { transferItemLabel, type TransferName } from "./transferItems";
import {
  AUTOCOUNT_SYNC_JOBS, FAILURES_FROM, JOB_CADENCE_MIN, RETIRED_JOBS, RUN_LIMIT_MIN, classifyJob, classifyQueue, setUpOf, setUpVerdict, type SetUp, type Verdict,
} from "./jobHealth";


const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());

export interface JobRow {
  job: string;
  cadence_min: number | null;
  last_start: string | null;
  last_status: "running" | "ok" | "error" | null;
  last_good_at: string | null;
  last_error: string | null;
  failure_24h: string | null;
  duration_ms: number | null;
  runs_24h: number;
  failures_24h: number;
  verdict: Verdict;
  reason: string;
}

/** Last run and verdict for every catalogued job and every job that has run. Left out: retired jobs, and the AutoCount jobs
 *  while their switch is off. */
export async function readJobs(db: DB, env: Pick<Env, "AUTOCOUNT_SYNC_DISABLED">, nowMs: number): Promise<JobRow[]> {
  const rows = await db.execute<{
    job: string;
    started_at: string;
    status: "running" | "ok" | "error";
    error: string | null;
    duration_ms: number | null;
    runs_24h: number;
    failures_24h: number;
    median_ms: number | null;
    samples_7d: number;
    failures_in_a_row: number;
    last_ok_at: string | null;
    failure_24h: string | null;
  }>(sql`
    WITH last AS (
      SELECT DISTINCT ON (job) job, started_at, status, error, duration_ms
        FROM public.job_runs ORDER BY job, started_at DESC
    ), d24 AS (
      SELECT job, count(*)::int AS runs_24h, count(*) FILTER (
               WHERE status = 'error' OR (status = 'running' AND started_at < now() - make_interval(mins => ${RUN_LIMIT_MIN}::int))
             )::int AS failures_24h
        FROM public.job_runs WHERE started_at > now() - interval '24 hours' GROUP BY job
    ), d7 AS (
      SELECT job, percentile_cont(0.5) WITHIN GROUP (ORDER BY duration_ms)::float8 AS median_ms, count(*)::int AS samples_7d
        FROM public.job_runs
       WHERE started_at > now() - interval '7 days' AND duration_ms IS NOT NULL GROUP BY job
    )
    SELECT l.job, l.started_at, l.status, left(l.error, 300) AS error, l.duration_ms,
           coalesce(d24.runs_24h, 0) AS runs_24h, coalesce(d24.failures_24h, 0) AS failures_24h,
           d7.median_ms, coalesce(d7.samples_7d, 0) AS samples_7d,
           good.at AS last_ok_at, coalesce(streak.n, 0) AS failures_in_a_row,
           left(bad.error, 300) AS failure_24h
      FROM last l LEFT JOIN d24 USING (job) LEFT JOIN d7 USING (job)
      LEFT JOIN LATERAL (
        SELECT o.started_at AS at FROM public.job_runs o
         WHERE o.job = l.job AND o.status = 'ok' ORDER BY o.started_at DESC LIMIT 1
      ) good ON l.status <> 'ok'
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS n FROM public.job_runs f
         WHERE f.job = l.job AND f.started_at > coalesce(good.at, '-infinity')
           AND (f.status = 'error' OR (f.status = 'running' AND f.started_at < now() - make_interval(mins => ${RUN_LIMIT_MIN}::int)))
      ) streak ON l.status <> 'ok'
      LEFT JOIN LATERAL (
        SELECT b.error FROM public.job_runs b
         WHERE b.job = l.job AND b.status = 'error' AND b.started_at > now() - interval '24 hours'
         ORDER BY b.started_at DESC LIMIT 1
      ) bad ON d24.failures_24h > 0`);

  const byJob = new Map(rows.map((r) => [r.job, r]));
  const syncOff = isAutoCountSyncDisabled(env);
  const hidden = (job: string) => RETIRED_JOBS.has(job) || (syncOff && AUTOCOUNT_SYNC_JOBS.has(job));
  const names = [...new Set([...Object.keys(JOB_CADENCE_MIN), ...byJob.keys()])].filter((job) => !hidden(job)).sort();
  return names.map((job) => {
    const r = byJob.get(job);
    const cadenceMin = JOB_CADENCE_MIN[job] ?? null;
    const lastStart = iso(r?.started_at);
    const { verdict, reason } = classifyJob({
      cadenceMin,
      lastStartMs: lastStart ? Date.parse(lastStart) : null,
      lastStatus: r?.status ?? null,
      lastDurationMs: r?.duration_ms ?? null,
      median7dMs: r?.median_ms ?? null,
      samples7d: r?.samples_7d ?? 0,
      failures24h: r?.failures_24h ?? 0,
      failuresInARow: r?.failures_in_a_row ?? 0,
      lastOkMs: r?.last_ok_at ? Date.parse(iso(r.last_ok_at)!) : null,
      nowMs,
    });
    return {
      job,
      cadence_min: cadenceMin,
      last_start: lastStart,
      last_status: r?.status ?? null,
      last_good_at: iso(r?.last_ok_at) ?? (r?.status === "ok" ? lastStart : null),
      last_error: r?.error ?? null,
      failure_24h: r?.failure_24h ?? null,
      duration_ms: r?.duration_ms ?? null,
      runs_24h: r?.runs_24h ?? 0,
      failures_24h: r?.failures_24h ?? 0,
      verdict,
      reason,
    };
  });
}

type Queue = {
  name: string;
  label: string;
  query: SQL;
  close: ((throughIso: string, userId: number | null) => SQL) | null;
  list: SQL | null;
  setUp: ((env: QueueEnv) => SetUp) | null;
  forAPerson: boolean;
};

type QueueEnv = Pick<Env,
  | "AUTOCOUNT_SYNC_DISABLED" | "HOUZS_OWNS_2990" | "CONNECT_WEBHOOK_URL" | "CONNECT_WEBHOOK_KEY" | "HRIS_ATTENDANCE_KEY"
  | "BRIDGE_2990_SUPABASE_URL" | "BRIDGE_2990_ANON_KEY" | "BRIDGE_2990_API_URL" | "BRIDGE_2990_EMAIL" | "BRIDGE_2990_PASSWORD">;

const isNew = (at: SQL) => sql`${at} >= ${FAILURES_FROM}::timestamptz`;
const isOlder = (at: SQL) => sql`${at} < ${FAILURES_FROM}::timestamptz`;

const EMAIL_AT = sql`coalesce(failed_at, created_at)`;
const SCAN_OPEN = sql`status = 'error' AND closed_at IS NULL AND review_state IS DISTINCT FROM 'discarded'`;
const VP_OPEN = sql`SELECT o.doc_no AS what, (array_agg(o.last_error ORDER BY o.updated_at DESC))[1] AS reason, max(o.updated_at) AS at
                       FROM scm.venture_portal_outbox o
                      WHERE (o.status = 'pending' AND o.queued_at IS NOT NULL)
                         OR (o.status = 'failed' AND o.closed_at IS NULL AND NOT EXISTS (
                              SELECT 1 FROM scm.venture_portal_outbox later
                               WHERE later.doc_no = o.doc_no AND later.status IN ('sent', 'skipped')
                                 AND coalesce(later.sent_at, later.updated_at) > o.updated_at))
                      GROUP BY o.doc_no`;

/** Every transfer that waits for its turn. A failed item has no time limit: it counts until it is delivered or closed. One
 *  given up before FAILURES_FROM counts as `older`, which is listed but turns nothing yellow.
 *  `close` marks failures up to a time as dealt with by a person; null = handled on its own page, or clears itself.
 *  `list` gives the open failures as what / reason / at, never a name, phone or amount; null = there is no such list here.
 *  `setUp` says whether its settings are there; null = it needs none of its own. `forAPerson`: see classifyQueue. */
export const QUEUES: Queue[] = [
  {
    name: "email_outbox",
    label: "Emails going out",
    // company-scope: system-wide counts for IT health, no row data returned.
    query: sql`SELECT count(*) FILTER (WHERE status = 'pending')::int AS waiting,
                      count(*) FILTER (WHERE status = 'failed' AND ${isNew(EMAIL_AT)})::int AS failed,
                      count(*) FILTER (WHERE status = 'failed' AND ${isOlder(EMAIL_AT)})::int AS older,
                      0 AS refused,
                      extract(epoch FROM now() - min(created_at) FILTER (WHERE status = 'pending'))::int AS oldest_s,
                      (SELECT created_at FROM public.email_log WHERE status = 'sent' ORDER BY id DESC LIMIT 1) AS last_success_at
                 FROM public.email_outbox
                WHERE status = 'pending' OR (status = 'failed' AND closed_at IS NULL)`,
    close: (through, userId) => sql`UPDATE public.email_outbox SET closed_at = now(), closed_by = ${userId}
                WHERE status = 'failed' AND closed_at IS NULL AND coalesce(failed_at, created_at) <= ${through}`,
    list: sql`SELECT 'Email: ' || replace(coalesce(purpose, 'no type'), '_', ' ') AS what, last_error AS reason, ${EMAIL_AT} AS at
                FROM public.email_outbox WHERE status = 'failed' AND closed_at IS NULL`,
    setUp: null,
    forAPerson: false,
  },
  {
    name: "autocount_outbox",
    label: "AutoCount write-back",
    // company-scope: system-wide counts for IT health, no row data returned.
    query: sql`SELECT count(*) FILTER (WHERE status = 'pending')::int AS waiting,
                      count(*) FILTER (WHERE status = 'failed')::int AS failed,
                      0 AS refused,
                      extract(epoch FROM now() - min(created_at) FILTER (WHERE status = 'pending'))::int AS oldest_s,
                      NULL::timestamptz AS last_success_at
                 FROM scm.autocount_outbox
                WHERE archived_at IS NULL AND status IN ('pending', 'failed')`,
    close: null,
    list: null,
    setUp: null,
    forAPerson: false,
  },
  {
    name: "venture_portal_outbox",
    label: "Venture Portal feed",
    // An order counts as failed once however many deliveries of it failed, and stops counting when a later one got through.
    // queued_at is set only when a given-up delivery is put back in the queue: it waits from then, and still counts as failed.
    // company-scope: system-wide counts for IT health, no row data returned.
    query: sql`SELECT (SELECT count(*)::int FROM scm.venture_portal_outbox WHERE status = 'pending') AS waiting,
                      (SELECT count(*)::int FROM (${VP_OPEN}) o WHERE ${isNew(sql`o.at`)}) AS failed,
                      (SELECT count(*)::int FROM (${VP_OPEN}) o WHERE ${isOlder(sql`o.at`)}) AS older,
                      0 AS refused,
                      (SELECT extract(epoch FROM now() - min(coalesce(queued_at, created_at)))::int
                         FROM scm.venture_portal_outbox WHERE status = 'pending') AS oldest_s,
                      (SELECT sent_at FROM scm.venture_portal_outbox WHERE status = 'sent'
                        ORDER BY sent_at DESC LIMIT 1) AS last_success_at`,
    close: (through, userId) => sql`UPDATE scm.venture_portal_outbox SET closed_at = now(), closed_by = ${userId}
                WHERE status = 'failed' AND closed_at IS NULL AND updated_at <= ${through}`,
    list: VP_OPEN,
    setUp: null,
    forAPerson: false,
  },
  {
    name: "sync_command",
    label: "Order changes sent to 2990",
    // SENT is in flight to 2990 and not finished, so it counts as waiting.
    // company-scope: system-wide counts for IT health, no row data returned.
    query: sql`SELECT count(*) FILTER (WHERE status IN ('PENDING', 'SENT'))::int AS waiting,
                      count(*) FILTER (WHERE status = 'FAILED' AND ${isNew(sql`updated_at`)})::int AS failed,
                      count(*) FILTER (WHERE status = 'FAILED' AND ${isOlder(sql`updated_at`)})::int AS older,
                      0 AS refused,
                      extract(epoch FROM now() - min(created_at) FILTER (WHERE status IN ('PENDING', 'SENT')))::int AS oldest_s,
                      max(completed_at) FILTER (WHERE status IN ('DONE', 'CONVERGED')) AS last_success_at
                 FROM scm.sync_command
                WHERE status <> 'FAILED' OR closed_at IS NULL`,
    close: (through, userId) => sql`UPDATE scm.sync_command SET closed_at = now(), closed_by = ${userId}
                WHERE status = 'FAILED' AND closed_at IS NULL AND updated_at <= ${through}`,
    list: sql`SELECT entity_key || ', ' || action AS what, last_error AS reason, updated_at AS at
                FROM scm.sync_command WHERE status = 'FAILED' AND closed_at IS NULL`,
    setUp: (env) => setUpOf([env.BRIDGE_2990_SUPABASE_URL, env.BRIDGE_2990_ANON_KEY, env.BRIDGE_2990_API_URL, env.BRIDGE_2990_EMAIL, env.BRIDGE_2990_PASSWORD]),
    forAPerson: false,
  },
  {
    name: "stock_allocation_recompute_queue",
    label: "Working out which stock goes to which order",
    // company-scope: a single GLOBAL row with no company column.
    query: sql`SELECT count(*) FILTER (WHERE state = 'PENDING')::int AS waiting,
                      count(*) FILTER (WHERE state = 'DEAD')::int AS failed,
                      0 AS refused,
                      extract(epoch FROM now() - min(requested_at) FILTER (WHERE state = 'PENDING'))::int AS oldest_s,
                      NULL::timestamptz AS last_success_at
                 FROM scm.stock_allocation_recompute_queue`,
    close: null,
    list: null,
    setUp: null,
    forAPerson: false,
  },
  {
    name: "scan_jobs",
    label: "Reading scanned documents",
    // A scan is waiting while queued or running; its failure status is 'error'.
    // company-scope: system-wide counts for IT health, no row data returned.
    query: sql`SELECT (SELECT count(*)::int FROM scm.scan_jobs WHERE status IN ('queued', 'running')) AS waiting,
                      (SELECT count(*)::int FROM scm.scan_jobs WHERE ${SCAN_OPEN} AND ${isNew(sql`updated_at`)}) AS failed,
                      (SELECT count(*)::int FROM scm.scan_jobs WHERE ${SCAN_OPEN} AND ${isOlder(sql`updated_at`)}) AS older,
                      0 AS refused,
                      (SELECT extract(epoch FROM now() - min(created_at))::int
                         FROM scm.scan_jobs WHERE status IN ('queued', 'running')) AS oldest_s,
                      (SELECT updated_at FROM scm.scan_jobs WHERE status = 'done'
                        ORDER BY created_at DESC LIMIT 1) AS last_success_at`,
    close: (through, userId) => sql`UPDATE scm.scan_jobs SET closed_at = now(), closed_by = ${userId}
                WHERE status = 'error' AND closed_at IS NULL AND updated_at <= ${through}`,
    list: sql`SELECT CASE document_type WHEN 'SO' THEN 'Order slip' WHEN 'PI' THEN 'Supplier invoice' WHEN 'GR' THEN 'Goods received note'
                       ELSE 'Document' END || coalesce(', ' || so_doc_no, '') AS what, error AS reason, updated_at AS at
                FROM scm.scan_jobs WHERE ${SCAN_OPEN}`,
    setUp: null,
    forAPerson: false,
  },
  {
    name: "connect_payment_pushes",
    label: "Customer payments from Houzs Connect",
    // A person books these, so a payment waiting since any day still counts: none is "older".
    // needs_manual: the money is known but not on an order, and Finance enters it there. Nothing here changes a payment.
    // Houzs Connect may send a failed one again: if that fails too it is newer than its closing, and counts again.
    // company-scope: system-wide counts for IT health, no row data returned.
    query: sql`SELECT count(*) FILTER (WHERE status = 'processing')::int AS waiting,
                      count(*) FILTER (WHERE status = 'failed' AND (closed_at IS NULL OR closed_at < updated_at))::int AS failed,
                      count(*) FILTER (WHERE status = 'needs_manual' AND (closed_at IS NULL OR closed_at < updated_at))::int AS refused,
                      extract(epoch FROM now() - min(updated_at) FILTER (WHERE status = 'processing'))::int AS oldest_s,
                      max(updated_at) FILTER (WHERE status = 'recorded') AS last_success_at
                 FROM scm.connect_payment_pushes`,
    close: (through, userId) => sql`UPDATE scm.connect_payment_pushes SET closed_at = now(), closed_by = ${userId}
                WHERE status IN ('failed', 'needs_manual') AND (closed_at IS NULL OR closed_at < updated_at) AND updated_at <= ${through}`,
    list: sql`SELECT coalesce('Order ' || so_doc_no, 'No order found') AS what, error AS reason, updated_at AS at
                FROM scm.connect_payment_pushes
               WHERE status IN ('failed', 'needs_manual') AND (closed_at IS NULL OR closed_at < updated_at)`,
    setUp: null,
    forAPerson: true,
  },
  {
    name: "connect_signals",
    label: "Updates to Houzs Connect (payment and case stages)",
    // company-scope: system-wide counts for IT health, no row data returned.
    query: transferCounts(["connect_signal", "connect_case_received"]),
    close: (through, userId) => closeTransfers(["connect_signal", "connect_case_received"], through, userId),
    list: null,
    setUp: (env) => setUpOf([env.CONNECT_WEBHOOK_URL, env.CONNECT_WEBHOOK_KEY]),
    forAPerson: false,
  },
  {
    name: "hris_clock",
    label: "Clock records to Houzs HR",
    // company-scope: system-wide counts for IT health, no row data returned.
    query: sql`SELECT 0 AS waiting,
                      count(*) FILTER (WHERE status = 'failed')::int AS failed,
                      count(*) FILTER (WHERE status = 'refused')::int AS refused,
                      NULL::int AS oldest_s,
                      (SELECT started_at FROM public.job_runs WHERE job = 'hr-hris-attendance' AND status = 'ok'
                        ORDER BY started_at DESC LIMIT 1) AS last_success_at
                 FROM scm.transfer_log WHERE transfer = 'hris_clock' AND status IN ('failed', 'refused')`,
    close: (through, userId) => closeTransfers(["hris_clock"], through, userId),
    list: null,
    setUp: (env) => setUpOf([env.HRIS_ATTENDANCE_KEY]),
    forAPerson: false,
  },
  {
    name: "mail_inbox",
    label: "Incoming mail that could not be saved",
    // company-scope: sync state is per Google account, not per company; counts only.
    query: sql`SELECT 0 AS waiting,
                      (SELECT count(*)::int FROM public.mail_sync_state s
                        CROSS JOIN LATERAL jsonb_array_elements(coalesce(s.failed_messages, '[]')::jsonb) m
                        WHERE m->>'closed_at' IS NULL) AS failed,
                      0 AS refused,
                      NULL::int AS oldest_s,
                      (SELECT max(last_success_at) FROM public.mail_sync_state) AS last_success_at`,
    close: (through, userId) => sql`UPDATE public.mail_sync_state s SET failed_messages = (
                 SELECT jsonb_agg(CASE WHEN m->>'closed_at' IS NULL AND (m->>'at')::timestamptz <= ${through}::timestamptz
                                       THEN m || jsonb_build_object('closed_at', now(), 'closed_by', ${userId}::bigint) ELSE m END)::text
                   FROM jsonb_array_elements(s.failed_messages::jsonb) m)
                WHERE coalesce(s.failed_messages, '[]') <> '[]'`,
    list: null,
    setUp: null,
    forAPerson: false,
  },
];

function transferIn(transfers: TransferName[]): SQL {
  return sql`transfer IN (${sql.raw(transfers.map((t) => `'${t}'`).join(", "))})`;
}

function transferCounts(transfers: TransferName[]): SQL {
  const mine = transferIn(transfers);
  return sql`SELECT count(*) FILTER (WHERE status = 'pending')::int AS waiting,
                    count(*) FILTER (WHERE status = 'failed')::int AS failed,
                    count(*) FILTER (WHERE status = 'refused')::int AS refused,
                    extract(epoch FROM now() - min(queued_at) FILTER (WHERE status = 'pending'))::int AS oldest_s,
                    (SELECT max(sent_at) FROM scm.transfer_log WHERE ${mine} AND status = 'sent') AS last_success_at
               FROM scm.transfer_log
              WHERE ${mine} AND status IN ('pending', 'failed', 'refused')`;
}

function closeTransfers(transfers: TransferName[], through: string, userId: number | null): SQL {
  return sql`UPDATE scm.transfer_log SET status = 'closed', closed_at = now(), closed_by = ${userId}, updated_at = now()
              WHERE ${transferIn(transfers)} AND status IN ('failed', 'refused') AND updated_at <= ${through}`;
}

export type QueueRow =
  | {
      name: string;
      label: string;
      ok: true;
      waiting: number;
      failed: number;
      refused: number;
      older: number;
      oldest_waiting_min: number | null;
      last_success_at: string | null;
      closable: boolean;
      listed: boolean;
      verdict: Verdict;
      reason: string;
    }
  | { name: string; label: string; ok: false; error: string };

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Every queue, each on its own: one that cannot be read says so. Left out: AutoCount while its switch is off. */
export async function readQueues(db: DB, env: QueueEnv): Promise<QueueRow[]> {
  const syncOff = isAutoCountSyncDisabled(env);
  return Promise.all(
    QUEUES.filter((q) => !(syncOff && q.name === "autocount_outbox")).map(async ({ name, label, query, close, list, setUp, forAPerson }): Promise<QueueRow> => {
      try {
        const [r] = await db.execute<{
          waiting: number; failed: number; refused: number; older?: number; oldest_s: number | null; last_success_at: string | null;
        }>(query);
        const oldestWaitingMin = r.oldest_s == null ? null : Math.round(r.oldest_s / 60);
        const { waiting, failed, refused } = r;
        const older = r.older ?? 0;
        const judged = classifyQueue({ oldestWaitingMin, failed, refused, forAPerson });
        const stoppedOnPurpose = name === "sync_command" && env.HOUZS_OWNS_2990 === "true";
        const there = setUp?.(env) ?? "all";
        const missing = setUpVerdict(stoppedOnPurpose && there === "part" ? "none" : there, r.last_success_at !== null && !stoppedOnPurpose);
        return {
          name,
          label,
          ok: true,
          waiting,
          failed,
          refused,
          older,
          oldest_waiting_min: oldestWaitingMin,
          last_success_at: iso(r.last_success_at),
          closable: close !== null,
          listed: list !== null,
          ...(judged.verdict === "ok" && missing ? missing : judged),
        };
      } catch (e) {
        return { name, label, ok: false, error: errMsg(e) };
      }
    }),
  );
}

/** A person says the failures of one queue up to `throughIso` are dealt with. Nothing is sent again. Returns how many, or
 *  null for a queue that cannot be closed here. */
export async function closeQueueFailures(db: DB, name: string, throughIso: string, userId: number | null): Promise<number | null> {
  const close = QUEUES.find((q) => q.name === name)?.close;
  if (!close) return null;
  const r = await db.execute(close(throughIso, userId));
  return (r as unknown as { count: number }).count;
}

export const FAILURES_PAGE = 100;
export type FailureItem = { what: string; reason: string | null; at: string | null; older: boolean };

export const listedReason = (reason: string | null) =>
  scrubError(reason)?.replace(/\bRM\s*-?[\d,]+(\.\d+)?/g, "RM [hidden]").replace(/[^\s<>"'(]+@[^\s<>"'),]+/g, "[email address]") ?? null;

/** One page of the open failures of a queue, newest first, or null for a queue without a list. */
export async function readQueueFailures(db: DB, name: string, offset: number): Promise<{ rows: FailureItem[]; more: boolean } | null> {
  const list = QUEUES.find((q) => q.name === name)?.list;
  if (!list) return null;
  // company-scope: IT health list across companies: a type or document number with the reason, no name, phone or amount
  const rows = [...await db.execute<{ what: string; reason: string | null; at: string; older: boolean }>(sql`
    SELECT what, left(reason, 200) AS reason, at, ${isOlder(sql`at`)} AS older FROM (${list}) f
     ORDER BY at DESC, what LIMIT ${FAILURES_PAGE + 1} OFFSET ${offset}`)];
  return {
    rows: rows.slice(0, FAILURES_PAGE).map((r) => ({ what: r.what, reason: listedReason(r.reason), at: iso(r.at), older: r.older })),
    more: rows.length > FAILURES_PAGE,
  };
}

export type OpenTransferItem = { queue: string; what: string; status: "failed" | "refused"; reason: string | null; at: string | null };

/** The signals and clock records the other side refused or never took, newest first, with the reason given. */
export async function readOpenTransferItems(db: DB): Promise<OpenTransferItem[]> {
  const rows = await db.execute<{ transfer: TransferName; item_key: string; status: "failed" | "refused"; reason: string | null; updated_at: string }>(sql`
    -- company-scope: IT health list across companies: a document or staff number with the reason, no name, phone or amount
    SELECT transfer, item_key, status, left(reason, 200) AS reason, updated_at
      FROM scm.transfer_log WHERE status IN ('failed', 'refused')
     ORDER BY updated_at DESC LIMIT 50`);
  return [...rows].map((r) => ({
    queue: r.transfer === "hris_clock" ? "hris_clock" : "connect_signals",
    what: transferItemLabel(r.transfer, r.item_key),
    status: r.status,
    reason: scrubError(r.reason),
    at: iso(r.updated_at),
  }));
}

/** The "AI (Anthropic)" row of GET /services: system-wide aggregates plus one
 *  error string, which the caller scrubs. */
export function aiServiceQuery(cutoffIso: string): SQL {
  // company-scope: system-wide IT health aggregates plus one scrubbed error string
  return sql`SELECT
        max(created_at) FILTER (WHERE ok) AS last_success_at,
        max(created_at) FILTER (WHERE NOT ok) AS last_failure_at,
        (SELECT error FROM public.ai_usage_events WHERE NOT ok
          ORDER BY created_at DESC LIMIT 1) AS last_error,
        count(*) FILTER (WHERE created_at >= ${cutoffIso})::int AS attempts_24h,
        count(*) FILTER (WHERE NOT ok AND created_at >= ${cutoffIso})::int AS failures_24h
      FROM public.ai_usage_events`;
}

const CONTACT_COPY_SOURCES = ["connect-sync-cron", "connect-sync"];
const NOT_A_CUSTOMER_MESSAGE = [...CONTACT_COPY_SOURCES, "chat-callback", "board-status-pick"];
const sources = (names: string[]) => sql.raw(names.map((n) => `'${n}'`).join(", "));

/** The two Houzs Connect rows of GET /services, each judged on its own sends and read from an index, never from the whole log.
 *  A customer's answer and a status picked on the board are written to the same log and count as neither. */
export function connectServiceQuery(of: "messages" | "contacts", cutoffIso: string): SQL {
  const mine = of === "messages"
    ? sql`source NOT IN (${sources(NOT_A_CUSTOMER_MESSAGE)})`
    : sql`source IN (${sources(CONTACT_COPY_SOURCES)})`;
  // company-scope: system-wide IT health aggregates plus one scrubbed error string
  return sql`SELECT
        (SELECT created_at FROM scm.wa_message_log WHERE success AND ${mine}
          ORDER BY created_at DESC LIMIT 1) AS last_success_at,
        (SELECT created_at FROM scm.wa_message_log WHERE NOT success AND ${mine}
          ORDER BY created_at DESC LIMIT 1) AS last_failure_at,
        (SELECT coalesce(error, 'HTTP ' || http_code::text) FROM scm.wa_message_log
          WHERE NOT success AND ${mine} ORDER BY created_at DESC LIMIT 1) AS last_error,
        count(*)::int AS attempts_24h,
        (count(*) FILTER (WHERE NOT success))::int AS failures_24h
      FROM scm.wa_message_log
      WHERE created_at >= ${cutoffIso} AND ${mine}`;
}
