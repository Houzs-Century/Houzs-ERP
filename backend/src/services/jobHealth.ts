
/** "off": never set up, so there is nothing to judge. It is not a warning and never an alarm. */
export type Verdict = "ok" | "warning" | "critical" | "off";

/** Items given up before this moment are older than the lights: they are listed on their own and turn nothing yellow. */
export const FAILURES_FROM = "2027-01-01T00:00:00+08:00";

export type SetUp = "all" | "part" | "none";

/** How much of what a feature needs is there. */
export function setUpOf(values: Array<string | undefined>): SetUp {
  const there = values.filter((v) => (v ?? "").trim() !== "").length;
  if (there === 0) return "none";
  return there === values.length ? "all" : "part";
}

/** What missing settings mean, or null when all are there. Never used and not set up is not a fault; a feature that worked
 *  before and lost its settings is. */
export function setUpVerdict(setUp: SetUp, everWorked: boolean): { verdict: Verdict; reason: string } | null {
  if (setUp === "all") return null;
  if (setUp === "part") return { verdict: "warning", reason: "Only partly set up: some settings are missing" };
  return everWorked
    ? { verdict: "warning", reason: "It worked before, but its settings are now missing" }
    : { verdict: "off", reason: "Not set up" };
}

const DAY = 24 * 60;

/** How often each job named in scheduled() (index.ts) is expected to start, in
 *  minutes. Jobs gated to one hour of a sub-daily slot (push-reminders,
 *  fair-reconcile) count as daily, or they would read as missed
 *  every night. mrp-snapshot runs every 30 min only in office hours
 *  (scm/lib/cron-cadence.ts), so it counts as hourly. AutoCount
 *  pulls only run while the sync kill switch is off. */
export const JOB_CADENCE_MIN: Record<string, number> = {
  keepwarm: 5,
  "email-outbox": 5,
  "meeting-mail": 5,
  "mail-sync-trigger": 5,
  "mail-sync-stale": 5,
  "so-pull": 5,
  "amendment-cmd": 5,
  "ac-writeback": 5,
  "vp-feed": 5,
  "vp-catalogue": 5,
  "vp-attendance": 5,
  "vp-commission": 5,
  "vp-retail": 5,
  "vp-delivery-photos": 5,
  "gps-velocity": 5,
  "ac-relink-sweep": 5,
  "health-hub": 5,
  "it-hub-watch": 5,
  "ac-delivery-dates": 5,
  "so-allocation": 5,
  "upgrade-prices": 5,
  "mcp-brief": 15,
  "deploy-watchdog": 15,
  "vp-reconcile": 30,
  "connect-signals": 30,
  "github-checks": 30,
  "pos-alerts": 30,
  "mcp-alerts": 30,
  "mcp-owner-alerts": DAY,
  "forecast-kept": 30,
  "connect-sync": 30,
  "hr-auto-clockout": 30,
  "hr-hris-attendance": 30,
  "assr-alerts": 30,
  "ann-escalation": 30,
  "lead-time-schedule": 30,
  "agent-heartbeat": 30,
  "slip-reaper": 30,
  "threepl-bills": 30,
  "job-alerts": 60,
  "meetings-directory": 60,
  "mrp-snapshot": 60,
  "procurement-overview": 60,
  "push-reminders": DAY,
  "fair-reconcile": DAY,
  "fair-claim": DAY,
  sla: DAY,
  "assr-digest": DAY,
  "tf-due-reminders": DAY,
  "client-errors": DAY,
  "idempotency-sweep": DAY,
  "ar-aging-refresh": DAY,
  "job-runs-retention": DAY,
  "job-runs-sweep": DAY,
  "failed-logins-retention": DAY,
  "hr-trip-sync": DAY,
  "stock-close": DAY,
  "commission-release": DAY,
  "lorry-day-routes": DAY,
  "do-stamp-retry": DAY,
  "integrity-nightly": DAY,
  "self-check": DAY,
  "supplier-price-apply": DAY,
  "deliver-due": DAY,
  "final-invoice": DAY,
  "delivery-invoice": DAY,
  "return-credit": DAY,
  "ai-usage-hub": DAY,
  "print-preview-sweep": DAY,
  "scan-so-distill": 7 * DAY,
  "assr-weekly-status": 7 * DAY,
  "google-cache-expiry": DAY,
};

/** Jobs that no longer run on a schedule. Their old job_runs rows stay as history, but a job that will never run again
 *  can never recover, so its last failure would keep System Health and the IT Hub critical for good. The AutoCount five
 *  were retired on 2026-12-27 (#6917); proj-reminders became a notice in the app on 2026-12-25 (#6856);
 *  scan-so-warm stopped on 2026-12-30, no scan could use what it cached. */
export const RETIRED_JOBS: ReadonlySet<string> = new Set([
  "do-mirror", "po-docs-pull", "po-pull", "ac-snapshot-so", "ac-snapshot-po", "proj-reminders", "scan-so-warm",
]);

/** Jobs scheduled() starts only while AutoCount sync is on. While AUTOCOUNT_SYNC_DISABLED is "true" they are off on
 *  purpose, so their silence is not a missed run; System Health checks them again once the switch is back on. */
export const AUTOCOUNT_SYNC_JOBS: ReadonlySet<string> = new Set([
  "so-pull", "ac-writeback", "ac-relink-sweep", "ac-delivery-dates",
]);

/** Jobs the database runs itself (pg_cron) that write their own job_runs row (owner 2026-12-17). */
export const DB_CRON_JOBS = ["google-cache-expiry"] as const;

/** Sub-daily: 2.5 cadences. Daily or longer: the cadence plus 2 hours (26h for
 *  a daily job). */
export function missedAfterMin(cadenceMin: number): number {
  return cadenceMin >= DAY ? cadenceMin + 120 : cadenceMin * 2.5;
}

/** A slow run must also lose this much real time, so a sub-second job does not
 *  flag on a blip. Same floor as Carres. */
export const SLOW_MIN_EXCESS_MS = 30_000;

/** A cron run is cut at 15 minutes, so an older one still marked running is dead. */
export const RUN_LIMIT_MIN = 15;

/** A job that runs at least this often has its next try minutes away, so one failed run is not an alarm. */
export const FREQUENT_MAX_MIN = 30;

export interface JobFacts {
  cadenceMin: number | null;
  lastStartMs: number | null;
  lastStatus: "running" | "ok" | "error" | null;
  lastDurationMs: number | null;
  median7dMs: number | null;
  samples7d: number;
  failures24h: number;
  failuresInARow: number;
  lastOkMs: number | null;
  nowMs: number;
}

function classifyFrequentFailure(f: JobFacts, cadenceMin: number): { verdict: Verdict; reason: string } {
  const sinceOkMin = f.lastOkMs == null ? null : (f.nowMs - f.lastOkMs) / 60000;
  if (f.failuresInARow >= 3) return { verdict: "critical", reason: `${f.failuresInARow} failed runs in a row` };
  if (sinceOkMin != null && sinceOkMin > 3 * cadenceMin) {
    return { verdict: "critical", reason: `No good run for ${fmtMin(sinceOkMin)}, expected every ${fmtMin(cadenceMin)}` };
  }
  if (f.failuresInARow >= 2) return { verdict: "warning", reason: "2 failed runs in a row" };
  if (f.failures24h >= 3) return { verdict: "warning", reason: `${f.failures24h} failed runs in 24h; the last run failed` };
  return { verdict: "ok", reason: "The last run failed once; the next run tries again" };
}

export function classifyJob(f: JobFacts): { verdict: Verdict; reason: string } {
  if (f.lastStartMs == null) {
    return { verdict: "warning", reason: "No run recorded in the last 14 days" };
  }
  const agoMin = (f.nowMs - f.lastStartMs) / 60000;
  const frequent = f.cadenceMin != null && f.cadenceMin <= FREQUENT_MAX_MIN;
  const missed = f.cadenceMin != null && agoMin > missedAfterMin(f.cadenceMin);
  if (f.lastStatus === "error" && !(frequent && !missed)) return { verdict: "critical", reason: "Last run failed" };
  if (f.lastStatus === "error") return classifyFrequentFailure(f, f.cadenceMin!);
  if (f.lastStatus === "running" && agoMin > RUN_LIMIT_MIN) {
    return { verdict: "critical", reason: `Last run never finished (started ${fmtMin(agoMin)} ago)` };
  }
  if (f.cadenceMin != null && agoMin > missedAfterMin(f.cadenceMin)) {
    return { verdict: "critical", reason: `Missed: last start ${fmtMin(agoMin)} ago, expected every ${fmtMin(f.cadenceMin)}` };
  }
  if (
    f.lastDurationMs != null && f.median7dMs != null && f.median7dMs > 0 &&
    f.samples7d >= 20 && f.lastDurationMs > 3 * f.median7dMs &&
    f.lastDurationMs - f.median7dMs > SLOW_MIN_EXCESS_MS
  ) {
    return { verdict: "warning", reason: `Slow: last run took over 3x its 7-day median and over 30 s longer` };
  }
  if (frequent && f.lastStatus === "running" && f.failuresInARow > 1) return classifyFrequentFailure(f, f.cadenceMin!);
  if (frequent && f.failures24h > 0 && f.failures24h < 3) {
    return { verdict: "ok", reason: `${f.failures24h} failed run(s) in 24h; running again since` };
  }
  if (f.failures24h > 0) {
    return { verdict: "warning", reason: `${f.failures24h} failed run(s) in 24h; last run ${f.lastStatus === "ok" ? "ok" : "not finished yet"}` };
  }
  return { verdict: "ok", reason: "" };
}

/** Failed and refused items count until they are delivered or a person marks them as dealt with. `forAPerson`: the items wait
 *  for somebody to handle them, which is work and not a fault, so never more than a warning. */
export function classifyQueue(q: { oldestWaitingMin: number | null; failed: number; refused: number; forAPerson: boolean }): {
  verdict: Verdict;
  reason: string;
} {
  const age = q.oldestWaitingMin ?? 0;
  const open = [
    q.failed > 0 ? `${q.failed} failed for good` : "",
    q.refused > 0 ? `${q.refused} ${q.forAPerson ? "waiting for a person" : "refused"}` : "",
  ].filter(Boolean).join(", ");
  const wait = age > 30 ? `Oldest waiting item is ${fmtMin(age)} old` : "";
  const reason = [wait, open].filter(Boolean).join("; ");
  if (age > 120 && !q.forAPerson) return { verdict: "critical", reason };
  return { verdict: reason ? "warning" : "ok", reason };
}

function fmtMin(min: number): string {
  if (min < 60) return `${Math.round(min)} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / DAY)} d`;
}
