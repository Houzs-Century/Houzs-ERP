import type { Env } from "../types";
import { usersOnDeskFor } from "../services/permissionHolders";
import { postPersonalNotice } from "../services/personalNotice";

export const MAIL_SYNC_STALE_MINUTES = 20;
export const MAIL_SYNC_KNOWN_MAX = 500;
const MAIL_MANAGE_PERM = "mail_center.manage";
const SOURCE = "mail_sync";

type StateRow = {
  account: string;
  last_success_at: string | null;
  last_error: string | null;
  alerted_at: string | null;
};

function accountKey(account: string): string {
  return account.trim().toLowerCase().slice(0, 320);
}

type FailedMail = { key: string; at: string; closed_at?: string; closed_by?: number };
const FAILED_MAIL_KEY = /^[^|]{1,200}\|\d{1,20}\|\d{1,12}$/;
export const FAILED_MAIL_MAX = 200;

const parseFailed = (stored: string | null | undefined): FailedMail[] => (stored ? JSON.parse(stored) as FailedMail[] : []);

/** The stored list after a pull. A key is `<folder>|<mailbox version>|<number in that folder>`, never an address
 *  or subject. What it still could not save keeps its first date and whether a person closed it; what it saved is gone. */
export function mergeFailedMail(stored: string | null, reported: unknown[], nowIso: string): string {
  const before = new Map(parseFailed(stored).map((m) => [m.key, m]));
  const keys = [...new Set(reported.filter((k): k is string => typeof k === "string" && FAILED_MAIL_KEY.test(k)))];
  return JSON.stringify(keys.slice(0, FAILED_MAIL_MAX).map((key) => before.get(key) ?? { key, at: nowIso }));
}

/** When the given mailbox account last finished a pull, or null if it never has, and the mails to try again however old. */
export async function readMailSyncState(
  db: D1Database,
  account: string,
): Promise<{ lastSuccessAt: string | null; retry: string[] }> {
  // company-scope: sync state is per Google account, not per company; the caller is the secret-guarded sync job, not a session.
  const row = await db
    .prepare(`SELECT last_success_at, failed_messages FROM mail_sync_state WHERE account = ? LIMIT 1`)
    .bind(accountKey(account))
    .first<{ last_success_at: string | null; failed_messages: string | null }>();
  return {
    lastSuccessAt: row?.last_success_at ?? null,
    retry: parseFailed(row?.failed_messages).filter((m) => !m.closed_at).map((m) => m.key),
  };
}

/** Records one account's pull result. A success clears the stored error. `failed` = the mails this pull could not save; null
 *  when the pull did not finish or the job does not send the list, and the stored list then stays. */
export async function reportMailSync(
  db: D1Database,
  report: { account: string; ok: boolean; error: string | null; failed: unknown[] | null },
  now: Date,
): Promise<void> {
  const key = accountKey(report.account);
  if (!key) return;
  const iso = now.toISOString();
  const error = report.ok ? null : (report.error ?? "unknown error").slice(0, 300);
  // company-scope: sync state is per Google account, not per company; the caller is the secret-guarded sync job, not a session.
  await db
    .prepare(
      `INSERT INTO mail_sync_state (account, last_attempt_at, last_success_at, last_error, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (account) DO UPDATE SET
         last_attempt_at = excluded.last_attempt_at,
         last_success_at = COALESCE(excluded.last_success_at, mail_sync_state.last_success_at),
         last_error = excluded.last_error`,
    )
    .bind(key, iso, report.ok ? iso : null, error, iso)
    .run();
  if (!report.ok || !report.failed) return;
  // company-scope: sync state is per Google account, not per company; the caller is the secret-guarded sync job, not a session.
  const row = await db.prepare(`SELECT failed_messages FROM mail_sync_state WHERE account = ? LIMIT 1`).bind(key)
    .first<{ failed_messages: string | null }>();
  const stored = row?.failed_messages ?? null;
  const next = mergeFailedMail(stored, report.failed, iso);
  if (next === (stored ?? "[]")) return;
  // company-scope: sync state is per Google account, not per company; the caller is the secret-guarded sync job, not a session.
  await db.prepare(`UPDATE mail_sync_state SET failed_messages = ? WHERE account = ?`).bind(next, key).run();
}

/** Accounts with no finished pull for MAIL_SYNC_STALE_MINUTES that nobody has been told about yet. */
export function staleMailAccounts(rows: StateRow[], now: Date): StateRow[] {
  const cutoff = now.getTime() - MAIL_SYNC_STALE_MINUTES * 60_000;
  return rows.filter((r) => {
    const last = Date.parse(r.last_success_at ?? "");
    if (!Number.isFinite(last) || last >= cutoff) return false;
    const alerted = Date.parse(r.alerted_at ?? "");
    return !Number.isFinite(alerted) || alerted < last;
  });
}

export const MAIL_SYNC_LATE_MINUTES = 30;
const STILL_PULLED_WITHIN_MS = 60 * 60_000;

/** Since when new mail has not come in, over the accounts the job still pulls, and whether its notice went out. */
export function inboundStoppedSince(
  rows: Array<StateRow & { last_attempt_at: string | null }>,
  now: Date,
): { since: string; told: boolean } | null {
  const newest = Math.max(...rows.map((r) => Date.parse(r.last_attempt_at ?? "") || 0), 0);
  const cutoff = now.getTime() - MAIL_SYNC_LATE_MINUTES * 60_000;
  let worst: { since: string; last: number; told: boolean } | null = null;
  for (const r of rows) {
    const last = Date.parse(r.last_success_at ?? "");
    if (!Number.isFinite(last) || last >= cutoff) continue;
    if ((Date.parse(r.last_attempt_at ?? "") || 0) < newest - STILL_PULLED_WITHIN_MS) continue;
    if (!worst || last < worst.last) worst = { since: r.last_success_at as string, last, told: Date.parse(r.alerted_at ?? "") >= last };
  }
  return worst ? { since: worst.since, told: worst.told } : null;
}

/** The stored pull state read for the Mail Center notice. */
export async function readInboundStopped(db: D1Database, now: Date): Promise<{ since: string; told: boolean } | null> {
  // company-scope: sync state is per Google account, not per company; every Mail Center reader is told the same.
  const res = await db
    .prepare(`SELECT account, last_attempt_at, last_success_at, last_error, alerted_at FROM mail_sync_state`)
    .all<StateRow & { last_attempt_at: string | null }>();
  return inboundStoppedSince(res.results, now);
}

/** Tells the Mail Center admins, once per outage, that a mailbox has stopped syncing. Never throws. */
export async function alertStaleMailSync(env: Env, now: Date): Promise<{ alerted: number }> {
  try {
    // company-scope: sync state is per Google account, not per company; this runs from the worker cron.
    const res = await env.DB.prepare(
      `SELECT account, last_success_at, last_error, alerted_at FROM mail_sync_state`,
    ).all<StateRow>();
    const stale = staleMailAccounts(res.results, now);
    if (stale.length === 0) return { alerted: 0 };
    const { userIds } = await usersOnDeskFor(env, MAIL_MANAGE_PERM, { companyId: null });
    for (const row of stale) {
      const minutes = Math.round((now.getTime() - Date.parse(row.last_success_at ?? "")) / 60_000);
      await postPersonalNotice(env, {
        userIds,
        category: "WARNING",
        title: `Mail sync stopped for ${row.account}`,
        body:
          `No new mail has been pulled from ${row.account} for ${minutes} minutes. ` +
          (row.last_error ? `Last error: ${row.last_error}. ` : "No failure was reported, so the sync job itself may not be running. ") +
          `Mail sent to this mailbox is not reaching the Mail Center until it recovers; nothing is lost, it is pulled when the sync works again.`,
        source: SOURCE,
      });
      // company-scope: sync state is per Google account, not per company; this runs from the worker cron.
      await env.DB.prepare(`UPDATE mail_sync_state SET alerted_at = ? WHERE account = ?`)
        .bind(now.toISOString(), row.account)
        .run();
    }
    return { alerted: stale.length };
  } catch (err) {
    console.error("[mail-sync-state] stale check failed:", err instanceof Error ? err.message : err);
    return { alerted: 0 };
  }
}
