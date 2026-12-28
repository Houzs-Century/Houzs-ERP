import type { Context } from "hono";
import { and, count, desc, gt, isNotNull, lt, max, sql } from "drizzle-orm";
import type { Env } from "../types";
import { getDb } from "../db/client";
import { auth_failed_logins } from "../db/schema";
import { clientIp } from "../middleware/rateLimit";

/** Every failed branch of /api/auth/login and /api/auth/totp/login. */
export type FailedLoginReason =
  | "rate_limited"
  | "unknown_email"
  | "no_password"
  | "wrong_password"
  | "disabled"
  | "totp_rate_limited"
  | "totp_expired"
  | "totp_unavailable"
  | "totp_failed";

/**
 * Save one failed sign-in AFTER the response, never on its path: the caller's
 * status, body and timing stay exactly what they were, and a failed write is
 * only logged. Whichever of email / user id is missing is filled in by the
 * insert itself, so the request pays no extra lookup.
 * Never pass the attempted password or code here.
 */
export function recordFailedLogin(
  c: Context<{ Bindings: Env }>,
  email: string | null,
  userId: number | null,
  reason: FailedLoginReason,
): void {
  const write = insertFailedLogin(c.env, email, userId, clientIp(c), reason).catch((e) => {
    console.error("[failed-logins] record failed", e);
  });
  try {
    c.executionCtx.waitUntil(write);
  } catch {
    void write;
  }
}

/**
 * A rate-limited refusal, saved once per limiter window instead of once per
 * refused try: a guessing burst then costs a KV read per attempt, not a DB
 * write. `windowKey` is the limiter's own key; `windowSec` its window.
 */
export function recordRateLimitedOnce(
  c: Context<{ Bindings: Env }>,
  email: string | null,
  reason: "rate_limited" | "totp_rate_limited",
  windowKey: string,
  windowSec: number,
): void {
  const kv = c.env.SESSION_CACHE;
  const ip = clientIp(c);
  const write = (async () => {
    const mark = `failed-login-rl:${reason}:${windowKey}`;
    if (kv) {
      if (await kv.get(mark)) return;
      await kv.put(mark, "1", { expirationTtl: windowSec });
    }
    await insertFailedLogin(c.env, email, null, ip, reason);
  })().catch((e: unknown) => {
    console.error("[failed-logins] record failed", e);
  });
  try {
    c.executionCtx.waitUntil(write);
  } catch {
    void write;
  }
}

async function insertFailedLogin(
  env: Env,
  email: string | null,
  userId: number | null,
  ip: string,
  reason: FailedLoginReason,
): Promise<void> {
  await getDb(env)
    .insert(auth_failed_logins)
    .values({
      email: email ?? sql`(SELECT email FROM users WHERE id = ${userId})`,
      user_id: userId ?? sql`(SELECT id FROM users WHERE email = ${email})`,
      ip,
      reason,
    });
}

export const FAILED_LOGIN_RETENTION_DAYS = 90;

/** Daily retention sweep: deletes failed-login rows older than 90 days. */
export async function pruneFailedLogins(env: Env): Promise<number> {
  const cutoff = new Date(Date.now() - FAILED_LOGIN_RETENTION_DAYS * 86_400_000);
  const res = await getDb(env)
    .delete(auth_failed_logins)
    .where(lt(auth_failed_logins.created_at, cutoff));
  return res.count;
}

export type LoginsVerdict = "ok" | "warning" | "critical";

export const EMAIL_WARNING_24H = 10;
export const EMAIL_CRITICAL_24H = 30;
export const TOTAL_WARNING_24H = 100;

/** One email at >= 30 failures in 24 h is critical; >= 10, or > 100 in total, is a warning. */
export function loginsVerdict(total24h: number, topEmailFailures24h: number[]): LoginsVerdict {
  const worst = Math.max(0, ...topEmailFailures24h);
  if (worst >= EMAIL_CRITICAL_24H) return "critical";
  if (worst >= EMAIL_WARNING_24H || total24h > TOTAL_WARNING_24H) return "warning";
  return "ok";
}

const isRateLimited = sql`${auth_failed_logins.reason} IN ('rate_limited', 'totp_rate_limited')`;
const in24h = sql`${auth_failed_logins.created_at} > now() - interval '24 hours'`;

/** The Failed sign-ins panel's figures: 24 h and 7 d totals, top emails and addresses, verdict. */
export async function failedLoginsSummary(env: Env) {
  const t = auth_failed_logins;
  const db = getDb(env);
  const [totals, topEmails, topIps] = await Promise.all([
    db
      .select({
        failed_24h: sql<number>`count(*) FILTER (WHERE ${in24h})`.mapWith(Number),
        failed_7d: count(),
        rate_limited_24h: sql<number>`count(*) FILTER (WHERE ${in24h} AND ${isRateLimited})`.mapWith(Number),
        rate_limited_7d: sql<number>`count(*) FILTER (WHERE ${isRateLimited})`.mapWith(Number),
      })
      .from(t)
      .where(gt(t.created_at, sql`now() - interval '7 days'`)),
    db
      .select({
        email: t.email,
        user_id: max(t.user_id),
        failures: count(),
        last_attempt_at: max(t.created_at),
      })
      .from(t)
      .where(and(in24h, isNotNull(t.email)))
      .groupBy(t.email)
      .orderBy(desc(count()), desc(max(t.created_at)))
      .limit(10),
    db
      .select({ ip: t.ip, failures: count(), last_attempt_at: max(t.created_at) })
      .from(t)
      .where(and(in24h, isNotNull(t.ip)))
      .groupBy(t.ip)
      .orderBy(desc(count()), desc(max(t.created_at)))
      .limit(10),
  ]);
  const tot = totals[0] ?? { failed_24h: 0, failed_7d: 0, rate_limited_24h: 0, rate_limited_7d: 0 };
  return {
    verdict: loginsVerdict(tot.failed_24h, topEmails.map((r) => r.failures)),
    ...tot,
    top_emails_24h: topEmails,
    top_ips_24h: topIps,
  };
}
