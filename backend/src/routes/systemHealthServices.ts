import { Hono } from "hono";
import { sql, type SQL } from "drizzle-orm";
import type { Env } from "../types";
import { getDb, type DB } from "../db/client";
import { todayMyt } from "../scm/lib/my-time";
import { scrubError, serviceVerdict } from "../services/serviceHealth";
import { FAILURES_FROM, setUpOf, setUpVerdict, type SetUp } from "../services/jobHealth";
import { aiServiceQuery, connectServiceQuery } from "../services/healthMeasures";
import { readHolidayToday, workingDay, type WorkingDay } from "../services/workingDay";
import { GPS_QUIET_HOURS, failureVerdict, readGpsFailure, readSilentLorries, type GpsVendor } from "../services/gpsWatch";
import { MAIL_SYNC_LATE_MINUTES, inboundStoppedSince } from "../lib/mail-sync-state";


type Status = "ok" | "warning" | "critical" | "not_set_up" | "not_tracked_yet" | "unknown";

/** `lorries`: the own lorries a GPS service gives no position for. For signed-in IT staff only, so never in `note`. */
export type ServiceRow = {
  key: string;
  name: string;
  status: Status;
  ok: boolean;
  error?: string;
  note: string | null;
  last_success_at: string | null;
  last_failure_at: string | null;
  last_error: string | null;
  attempts_24h: number | null;
  failures_24h: number | null;
  lorries?: string[];
};

type Agg = {
  last_success_at: unknown;
  last_failure_at: unknown;
  last_error: unknown;
  attempts_24h: number | null;
  failures_24h: number | null;
};

const iso = (v: unknown): string | null => {
  if (v == null || v === "") return null;
  const d = v instanceof Date ? v : new Date(String(v));
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString();
};

const empty = (key: string, name: string): ServiceRow => ({
  key, name, status: "unknown", ok: true, note: null,
  last_success_at: null, last_failure_at: null, last_error: null,
  attempts_24h: null, failures_24h: null,
});

function withSetUp(row: ServiceRow, setUp: SetUp): ServiceRow {
  const missing = row.ok ? setUpVerdict(setUp, row.last_success_at !== null) : null;
  if (!missing) return row;
  return { ...row, status: missing.verdict === "off" ? "not_set_up" : "warning", note: missing.reason, attempts_24h: null, failures_24h: null };
}

const sinceFrom = (at: string | null) => (at !== null && Date.parse(at) >= Date.parse(FAILURES_FROM) ? at : null);

type PgError = { code?: string; message?: string; cause?: { code?: string; message?: string } };

const isMissingTable = (e: PgError | null): boolean =>
  e?.code === "42P01" || e?.cause?.code === "42P01";

async function measure(
  db: DB,
  key: string,
  name: string,
  query: SQL,
  opts: { extraNote?: (a: Agg & Record<string, unknown>) => string | null; missingTable?: string } = {},
): Promise<ServiceRow> {
  const row = empty(key, name);
  try {
    const a = await db.get<Agg & Record<string, unknown>>(query);
    row.last_success_at = iso(a.last_success_at);
    row.last_failure_at = iso(a.last_failure_at);
    row.last_error = scrubError(a.last_error);
    row.attempts_24h = Number(a.attempts_24h ?? 0);
    row.failures_24h = Number(a.failures_24h ?? 0);
    const v = serviceVerdict(
      {
        lastSuccessAt: row.last_success_at,
        lastFailureAt: sinceFrom(row.last_failure_at),
        attempts24h: row.attempts_24h,
        failures24h: row.failures_24h,
      },
      Date.now(),
    );
    row.status = v.verdict;
    row.note = [v.note, opts.extraNote?.(a)].filter(Boolean).join(" · ") || null;
  } catch (caught) {
    const e = (caught ?? null) as PgError | null;
    if (opts.missingTable && isMissingTable(e)) {
      row.status = "not_tracked_yet";
      row.note = opts.missingTable;
      return row;
    }
    row.ok = false;
    row.error = scrubError(e?.cause?.message || e?.message || String(caught)) ?? "query failed";
  }
  return row;
}

const GPS_NAMES: Record<GpsVendor, string> = { velocity: "Lorry GPS (Velocity)", itrack: "Lorry GPS (iTrack)" };
const GPS_WORKED_BEFORE_DAYS = 90;

/** Pure: no lorry of this vendor has sent a position for 4 working hours. Nights, weekends and public holidays are not judged. */
export function gpsQuiet(newestIso: string | null, day: WorkingDay, nowMs: number): boolean {
  const quietSince = Math.min(nowMs, day.closeMs) - GPS_QUIET_HOURS * 3_600_000;
  if (!day.working || quietSince < day.openMs) return false;
  return newestIso === null || Date.parse(newestIso) < quietSince;
}

/** The newest position per GPS vendor, read from the time index and never past `days`. */
export function gpsNewestQuery(vendor: GpsVendor, days: number): SQL {
  const mine = vendor === "itrack" ? sql`device_id LIKE 'itrack:%'` : sql`device_id NOT LIKE 'itrack:%'`;
  // company-scope: system-wide IT health, one time and no lorry
  return sql`SELECT recorded_at FROM scm.lorry_positions
      WHERE recorded_at > now() - make_interval(days => ${days}::int) AND ${mine}
      ORDER BY recorded_at DESC LIMIT 1`;
}

async function gpsRow(db: DB, env: ServiceEnv, vendor: GpsVendor, setUp: SetUp, holiday: () => Promise<boolean>, nowMs: number): Promise<ServiceRow> {
  const row = empty(`gps_${vendor}`, GPS_NAMES[vendor]);
  try {
    const day = workingDay(nowMs, await holiday());
    const [newest] = await db.execute<{ recorded_at: unknown }>(gpsNewestQuery(vendor, setUp === "none" ? GPS_WORKED_BEFORE_DAYS : 7));
    row.last_success_at = iso((newest as { recorded_at: unknown } | undefined)?.recorded_at);
    const quiet = gpsQuiet(row.last_success_at, day, nowMs);
    row.status = quiet ? "warning" : "ok";
    row.note = quiet ? `No lorry has sent a position for ${GPS_QUIET_HOURS} working hours` : null;
    if (setUp !== "all") return withSetUp(row, setUp);

    const kept = await readGpsFailure(env, vendor);
    const failing = failureVerdict(vendor, kept, nowMs);
    if (kept && failing) {
      row.last_failure_at = kept.last;
      row.last_error = kept.error;
      if (failing.note) return { ...row, status: failing.status, note: failing.note };
    }
    if (quiet) return row;
    const silent = await readSilentLorries(db, env, vendor, day, nowMs);
    if (!silent.length) return row;
    const why = [...new Set(silent.map((s) => s.why))].join("; ");
    return { ...row, status: "warning", note: `${silent.length === 1 ? "1 lorry sends" : `${silent.length} lorries send`} no position: ${why}`, lorries: silent.map((s) => s.plate) };
  } catch (e) {
    row.ok = false;
    row.error = scrubError((e as Error).message) ?? "query failed";
  }
  return row;
}

async function mailRow(db: DB, nowMs: number): Promise<ServiceRow> {
  const row = empty("mail_inbox_sync", "Mail-inbox sync");
  try {
    // company-scope: sync state is per Google account, not per company; only times and a scrubbed error leave here.
    const rows = [...await db.execute<{
      account: string; last_attempt_at: string | null; last_success_at: string | null; last_error: string | null; alerted_at: string | null;
    }>(sql`SELECT account, last_attempt_at, last_success_at, last_error, alerted_at FROM public.mail_sync_state`)];
    if (!rows.length) return { ...row, status: "not_tracked_yet", note: "No pull has been reported yet" };
    const stopped = inboundStoppedSince(rows, new Date(nowMs));
    const good = rows.map((r) => r.last_success_at).filter((v): v is string => !!v).sort();
    row.last_success_at = iso(stopped ? stopped.since : good.at(-1));
    row.last_error = scrubError(rows.find((r) => r.last_error)?.last_error);
    row.status = stopped ? "critical" : "ok";
    row.note = stopped ? `a mailbox has had no finished pull for over ${MAIL_SYNC_LATE_MINUTES} minutes` : null;
  } catch (e) {
    row.ok = false;
    row.error = scrubError((e as Error).message) ?? "query failed";
  }
  return row;
}

type ServiceEnv = Pick<Env,
  | "SESSION_CACHE"
  | "VELOCITY_REFRESH_TOKEN" | "VELOCITY_CUSTOMER_ID" | "ITRACK_ACCOUNT" | "ITRACK_PASSWORD" | "CONNECT_WEBHOOK_URL" | "CONNECT_WEBHOOK_KEY"
  | "APNS_TEAM_ID" | "APNS_KEY_ID" | "APNS_PRIVATE_KEY">;

const gpsRows = (db: DB, env: ServiceEnv, holiday: () => Promise<boolean>, nowMs: number) => [
  gpsRow(db, env, "velocity", setUpOf([env.VELOCITY_REFRESH_TOKEN]), holiday, nowMs),
  gpsRow(db, env, "itrack", setUpOf([env.ITRACK_ACCOUNT, env.ITRACK_PASSWORD]), holiday, nowMs),
];

export async function readGpsRows(db: DB, env: ServiceEnv, nowMs: number): Promise<ServiceRow[]> {
  const holiday = readHolidayToday(db, nowMs);
  return Promise.all(gpsRows(db, env, () => holiday, nowMs));
}

/** One verdict row per outside service, as GET /services returns them. */
export async function readServices(db: DB, env: ServiceEnv, nowMs: number): Promise<ServiceRow[]> {
  let holidayRead: Promise<boolean> | null = null;
  const holiday = () => (holidayRead ??= readHolidayToday(db, nowMs));
  const cutoff = new Date(nowMs - 24 * 60 * 60 * 1000).toISOString();
  const pushCutoffDay = todayMyt(-1);
  const connect = setUpOf([env.CONNECT_WEBHOOK_URL, env.CONNECT_WEBHOOK_KEY]);

  const services = await Promise.all([
    measure(db, "email", "Email (Resend)",
      // company-scope: system-wide IT health aggregates plus one scrubbed error string
      sql`SELECT
            max(created_at) FILTER (WHERE status = 'sent') AS last_success_at,
            max(created_at) FILTER (WHERE status = 'error') AS last_failure_at,
            (SELECT error FROM email_log WHERE status = 'error'
              ORDER BY created_at DESC NULLS LAST LIMIT 1) AS last_error,
            count(*) FILTER (WHERE status IN ('sent', 'error') AND created_at >= ${cutoff})::int AS attempts_24h,
            count(*) FILTER (WHERE status = 'error' AND created_at >= ${cutoff})::int AS failures_24h
          FROM email_log`),

    measure(db, "whatsapp", "WhatsApp to customers (Houzs Connect)", connectServiceQuery("messages", cutoff)).then((r) => withSetUp(r, connect)),

    measure(db, "connect_contacts", "Contacts copied to Houzs Connect", connectServiceQuery("contacts", cutoff)).then((r) => withSetUp(r, connect)),

    // company-scope: system-wide IT health aggregate over push_devices
    measure(db, "push", "iPhone notifications (APNs)",
      sql`SELECT
            (max(last_reminder_sent_on) || 'T00:00:00+08:00') AS last_success_at,
            NULL AS last_failure_at,
            (SELECT last_error FROM push_devices WHERE disabled_at IS NULL AND last_error IS NOT NULL
              ORDER BY last_seen_at DESC NULLS LAST LIMIT 1) AS last_error,
            count(*) FILTER (WHERE last_reminder_sent_on >= ${pushCutoffDay})::int AS attempts_24h,
            0 AS failures_24h,
            count(*) FILTER (WHERE disabled_at IS NULL AND last_error IS NOT NULL)::int AS devices_with_error
          FROM push_devices`,
      {
        extraNote: (a) => {
          const n = Number(a.devices_with_error ?? 0);
          return n > 0 ? `${n} device(s) carry an untimed send error` : null;
        },
      }).then((r) => withSetUp(r, setUpOf([env.APNS_TEAM_ID, env.APNS_KEY_ID, env.APNS_PRIVATE_KEY]))),

    measure(db, "venture_portal", "Venture Portal",
      // company-scope: system-wide IT health aggregates plus one scrubbed error string
      sql`SELECT
            (SELECT sent_at FROM scm.venture_portal_outbox WHERE status = 'sent' ORDER BY sent_at DESC LIMIT 1) AS last_success_at,
            (SELECT updated_at FROM scm.venture_portal_outbox WHERE status = 'failed' AND closed_at IS NULL
              ORDER BY updated_at DESC LIMIT 1) AS last_failure_at,
            (SELECT last_error FROM scm.venture_portal_outbox WHERE status = 'failed' AND closed_at IS NULL
              ORDER BY updated_at DESC LIMIT 1) AS last_error,
            sent.n + missed.n AS attempts_24h,
            missed.n AS failures_24h
          FROM (SELECT count(*)::int AS n FROM scm.venture_portal_outbox WHERE status = 'sent' AND sent_at >= ${cutoff}) sent,
               (SELECT count(*)::int AS n FROM scm.venture_portal_outbox
                 WHERE status = 'failed' AND closed_at IS NULL AND updated_at >= ${cutoff}) missed`),

    measure(db, "ai", "AI (Anthropic)", aiServiceQuery(cutoff),
      { missingTable: "AI calls are not recorded yet." }),

    mailRow(db, nowMs),
    ...gpsRows(db, env, holiday, nowMs),
  ]);

  return services;
}

const app = new Hono<{ Bindings: Env }>();

app.get("/services", async (c) => {
  const services = await readServices(getDb(c.env), c.env, Date.now());
  return c.json({ ok: true, time: new Date().toISOString(), services });
});

export default app;
