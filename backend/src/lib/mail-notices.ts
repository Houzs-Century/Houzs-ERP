import type { Env } from "../types";
import { mailHeldByLimit } from "../services/email";
import { readInboundStopped } from "./mail-sync-state";

const HELD_WINDOW_MS = 24 * 60 * 60_000;

/** What Mail Center says on top of the page. */
export type MailNotices = { waitingForLimit: number; inboundStopped: { since: string; told: boolean } | null };

export async function mailNotices(env: Env, outboxCompany: { sql: string; binds: unknown[] }, now: Date): Promise<MailNotices> {
  const notices: MailNotices = { waitingForLimit: 0, inboundStopped: null };
  try {
    if (await mailHeldByLimit(env, HELD_WINDOW_MS, now.getTime())) {
      const row = await env.DB.prepare(
        `SELECT COUNT(*) AS n FROM email_outbox
          WHERE status = 'pending' AND (last_error LIKE '%daily_quota_exceeded%' OR last_error LIKE '%monthly_quota_exceeded%')${outboxCompany.sql}`,
      )
        .bind(...outboxCompany.binds)
        .first<{ n: number | string }>();
      notices.waitingForLimit = Number(row?.n ?? 0);
    }
  } catch (e) {
    console.error("[mail-center] limit notice:", e);
  }
  try {
    notices.inboundStopped = await readInboundStopped(env.DB, now);
  } catch (e) {
    console.error("[mail-center] inbound notice:", e);
  }
  return notices;
}
