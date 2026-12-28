import type { Env } from "../types";

type Db = Env["DB"];

export type AttemptVerdict = { allowed: true } | { allowed: false; retryAfterSec: number };

/** Caps for the secret-guess counters (security audit ERP-07/ERP-08, 2026-12-15). */
export const AUTH_ATTEMPT_LIMITS = {
  loginEmail: { max: 30, windowSec: 60 * 60 },
  totpUser: { max: 10, windowSec: 60 * 60 },
  currentPassword: { max: 10, windowSec: 60 * 60 },
  posPinStaff: { max: 10, windowSec: 15 * 60 },
  posPinStaffDay: { max: 100, windowSec: 24 * 60 * 60 },
  posPinStaffAtAddress: { max: 20, windowSec: 24 * 60 * 60 },
  posPinAddress: { max: 60, windowSec: 3600 },
} as const;

export const loginEmailKey = (email: string): string => `login-email:${email}`;
export const currentPasswordKey = (userId: number): string => `current-password:${userId}`;
export const loginDeviceKey = (deviceId: string): string => `login-device:${deviceId}`;
export const totpUserKey = (userId: number): string => `totp-user:${userId}`;

/**
 * Take one attempt for `key` before the secret is checked. One upsert counts
 * and compares in the same statement, so a parallel burst cannot pass the cap,
 * and every caller treats a thrown error as a refusal (fail-closed). The count
 * is not tied to the caller's address, so rotating IPs does not reset it.
 */
export async function reserveAuthAttempt(
  db: Db,
  key: string,
  limit: { max: number; windowSec: number },
  nowSec: number,
): Promise<AttemptVerdict> {
  const staleBefore = nowSec - limit.windowSec;
  const row = await db
    .prepare(
      `INSERT INTO auth_attempts (key, count, window_start) VALUES (?, 1, ?)
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN auth_attempts.window_start <= ? THEN 1 ELSE auth_attempts.count + 1 END,
         window_start = CASE WHEN auth_attempts.window_start <= ? THEN ? ELSE auth_attempts.window_start END
       RETURNING count, window_start`,
    )
    .bind(key, nowSec, staleBefore, staleBefore, nowSec)
    .first<{ count: number | string; window_start: number | string }>();
  if (!row) throw new Error("auth attempt counter returned no row");
  if (Number(row.count) <= limit.max) return { allowed: true };
  return { allowed: false, retryAfterSec: Math.max(1, Number(row.window_start) + limit.windowSec - nowSec) };
}

/** Give back one attempt after the right secret, for a cap that counts wrong guesses only. */
export async function releaseAuthAttempt(db: Db, key: string): Promise<void> {
  try {
    await db.prepare(`UPDATE auth_attempts SET count = count - 1 WHERE key = ? AND count > 0`).bind(key).run();
  } catch (e) {
    console.warn("[auth-attempts] release failed", e);
  }
}

/** Forget the counter for `key` after the right secret was given. */
export async function clearAuthAttempts(db: Db, key: string): Promise<void> {
  try {
    await db.prepare(`DELETE FROM auth_attempts WHERE key = ?`).bind(key).run();
  } catch (e) {
    console.warn("[auth-attempts] clear failed", e);
  }
}

/** The two counters of one member's shop tablet PIN: the short lock, and the day's wrong guesses. */
export const posPinAttemptKeys = (staffId: string) => ({
  staffKey: `pos-pin:${staffId.toLowerCase()}`,
  dayKey: `pos-pin-day:${staffId.toLowerCase()}`,
});

/** One member's wrong guesses from one address, so one address alone cannot use up the member's day. */
export const posPinAtAddressKey = (staffId: string, address: string): string =>
  `pos-pin-at:${staffId.toLowerCase()}:${address}`;

/** A new or removed PIN starts with no wrong guesses. */
export async function clearPosPinAttempts(db: Db, staffId: string): Promise<void> {
  const { staffKey, dayKey } = posPinAttemptKeys(staffId);
  await clearAuthAttempts(db, staffKey);
  await clearAuthAttempts(db, dayKey);
  try {
    await db.prepare(`DELETE FROM auth_attempts WHERE key LIKE ?`).bind(`${posPinAtAddressKey(staffId, "")}%`).run();
  } catch (e) {
    console.warn("[auth-attempts] clear failed", e);
  }
}

/** Drop counters whose window ended a day ago. */
export async function pruneAuthAttempts(db: Db, nowSec: number): Promise<void> {
  await db.prepare(`DELETE FROM auth_attempts WHERE window_start < ?`).bind(nowSec - 86_400).run();
}
