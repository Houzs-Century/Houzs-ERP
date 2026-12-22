// Read-only report: how many emails the ERP tried to send each day from 15 to
// 22 Dec 2026, by purpose and outcome, and what the provider said when a send
// failed (the quota error, if any). Also the 3PL invite and Forgot-password
// asks and their outcome. Counts only: no addresses, no bodies, no tokens.
//
// Run from the "Run a backend script on production" workflow in plan mode.
// Strictly SELECT statements. Exits 0 when it can answer; non-zero only when
// the database cannot be reached or a query fails.
import { readFileSync } from "node:fs";
import postgres from "postgres";

function resolveUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    return readFileSync(".dev.vars", "utf8").match(/DATABASE_URL="([^"]+)"/)?.[1];
  } catch {
    return undefined;
  }
}

const url = resolveUrl();
if (!url) {
  console.error("DATABASE_URL not set (env var or .dev.vars). Aborting.");
  process.exit(1);
}

const FROM = "2026-12-15T00:00:00Z";
const TO = "2026-12-23T00:00:00Z";
const pg = postgres(url, { ssl: "require", prepare: false, max: 1 });

const show = (title, rows) => {
  console.log(`\n== ${title} ==`);
  if (!rows.length) console.log("(no rows)");
  for (const r of rows) console.log(JSON.stringify(r));
};

try {
  show(
    "email_log per UTC day, status, purpose",
    await pg`
      SELECT (created_at::timestamptz AT TIME ZONE 'UTC')::date AS day, status, purpose, count(*)::int AS n
        FROM email_log
       WHERE created_at::timestamptz >= ${FROM}::timestamptz AND created_at::timestamptz < ${TO}::timestamptz
       GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`,
  );
  show(
    "email_log error classes (provider text trimmed to the code)",
    await pg`
      SELECT (created_at::timestamptz AT TIME ZONE 'UTC')::date AS day, purpose,
             CASE
               WHEN error LIKE '%daily_quota_exceeded%' THEN 'daily_quota_exceeded'
               WHEN error LIKE '%monthly_quota_exceeded%' THEN 'monthly_quota_exceeded'
               WHEN error LIKE 'resend %' THEN left(error, 12)
               ELSE left(coalesce(error, ''), 60)
             END AS error_class,
             count(*)::int AS n
        FROM email_log
       WHERE status = 'error'
         AND created_at::timestamptz >= ${FROM}::timestamptz AND created_at::timestamptz < ${TO}::timestamptz
       GROUP BY 1, 2, 3 ORDER BY 1, 4 DESC`,
  );
  show(
    "email_outbox rows created in the window, by status and purpose",
    await pg`
      SELECT status, purpose, count(*)::int AS n, sum(attempts)::int AS attempts_total
        FROM email_outbox
       WHERE created_at >= ${FROM}::timestamptz AND created_at < ${TO}::timestamptz
       GROUP BY 1, 2 ORDER BY 1, 2`,
  );
  show(
    "email_outbox last_error classes in the window",
    await pg`
      SELECT CASE
               WHEN last_error LIKE '%daily_quota_exceeded%' THEN 'daily_quota_exceeded'
               WHEN last_error LIKE '%monthly_quota_exceeded%' THEN 'monthly_quota_exceeded'
               ELSE left(coalesce(last_error, ''), 60)
             END AS error_class,
             count(*)::int AS n
        FROM email_outbox
       WHERE last_error IS NOT NULL
         AND created_at >= ${FROM}::timestamptz AND created_at < ${TO}::timestamptz
       GROUP BY 1 ORDER BY 2 DESC`,
  );
  show(
    "3PL logins: invite, link and reset events per UTC day",
    await pg`
      SELECT (at AT TIME ZONE 'UTC')::date AS day, kind, count(*)::int AS n
        FROM scm.threepl_events
       WHERE at >= ${FROM}::timestamptz AND at < ${TO}::timestamptz
         AND kind IN ('person_added', 'link_issued', 'reset_requested', 'reset_mailed', 'reset_not_mailed', 'signin', 'password_set')
       GROUP BY 1, 2 ORDER BY 1, 2`,
  );
  show(
    "3PL reset_not_mailed reasons",
    await pg`
      SELECT detail->>'reason' AS reason, count(*)::int AS n
        FROM scm.threepl_events
       WHERE kind = 'reset_not_mailed' AND at >= ${FROM}::timestamptz AND at < ${TO}::timestamptz
       GROUP BY 1 ORDER BY 2 DESC`,
  );
  show(
    "month to date (UTC from 1 Dec): sent per UTC day, with running total",
    await pg`
      SELECT day, n, sum(n) OVER (ORDER BY day)::int AS running_total
        FROM (SELECT (created_at::timestamptz AT TIME ZONE 'UTC')::date AS day, count(*)::int AS n
                FROM email_log
               WHERE status = 'sent' AND created_at::timestamptz >= '2026-12-01T00:00:00Z'::timestamptz
               GROUP BY 1) d
       ORDER BY day`,
  );
  show(
    "month to date (UTC from 1 Dec): sent by purpose, distinct cases and recipients",
    await pg`
      SELECT purpose, count(*)::int AS sends, count(DISTINCT ref_id)::int AS distinct_refs,
             count(DISTINCT lower(to_addr))::int AS distinct_recipients
        FROM email_log
       WHERE status = 'sent' AND created_at::timestamptz >= '2026-12-01T00:00:00Z'::timestamptz
       GROUP BY 1 ORDER BY 2 DESC`,
  );
  show(
    "month to date: recipients per sent API call (Resend counts each To, Cc and Bcc address as one email)",
    await pg`
      SELECT (created_at::timestamptz AT TIME ZONE 'UTC')::date AS day,
             count(*)::int AS api_calls,
             sum(array_length(regexp_split_to_array(trim(to_addr), '[,;]\\s*'), 1))::int AS to_recipients
        FROM email_log
       WHERE status = 'sent' AND created_at::timestamptz >= '2026-12-01T00:00:00Z'::timestamptz
       GROUP BY 1 ORDER BY 1`,
  );
  show(
    "month to date: outbox rows with Cc or Bcc (their extra addresses also count at Resend)",
    await pg`
      SELECT count(*)::int AS rows_with_cc_or_bcc,
             sum(array_length(regexp_split_to_array(coalesce(cc_address, ''), '[,;]\\s*'), 1) FILTER (WHERE cc_address IS NOT NULL AND cc_address <> ''))::int AS cc_addresses,
             sum(array_length(regexp_split_to_array(coalesce(bcc_address, ''), '[,;]\\s*'), 1) FILTER (WHERE bcc_address IS NOT NULL AND bcc_address <> ''))::int AS bcc_addresses
        FROM email_outbox
       WHERE status = 'sent' AND created_at >= '2026-12-01T00:00:00Z'::timestamptz
         AND ((cc_address IS NOT NULL AND cc_address <> '') OR (bcc_address IS NOT NULL AND bcc_address <> ''))`,
  );
  show(
    "ASSR alert sends per UTC day, 1-22 Dec: distinct cases",
    await pg`
      SELECT (created_at::timestamptz AT TIME ZONE 'UTC')::date AS day, count(*)::int AS sends,
             count(DISTINCT ref_id)::int AS distinct_cases
        FROM email_log
       WHERE status = 'sent' AND purpose LIKE 'assr_alert_%'
         AND created_at::timestamptz >= '2026-12-01T00:00:00Z'::timestamptz
       GROUP BY 1 ORDER BY 1`,
  );
  show(
    "duplicates: sent ASSR emails, sends vs distinct (ref, recipient) per UTC day",
    await pg`
      SELECT day, purpose, count(*)::int AS sends, count(DISTINCT k)::int AS distinct_targets
        FROM (SELECT (created_at::timestamptz AT TIME ZONE 'UTC')::date AS day, purpose,
                     ref_type || ':' || coalesce(ref_id::text, '') || '|' || lower(to_addr) AS k
                FROM email_log
               WHERE status = 'sent' AND purpose LIKE 'assr_%'
                 AND created_at::timestamptz >= ${FROM}::timestamptz AND created_at::timestamptz < ${TO}::timestamptz) x
       GROUP BY 1, 2 ORDER BY 1, 2`,
  );
  console.log("\nDone. Read-only: SELECT only.");
} catch (e) {
  console.error("Query failed:", e instanceof Error ? e.message.slice(0, 300) : "unknown");
  process.exitCode = 1;
} finally {
  await pg.end();
}
