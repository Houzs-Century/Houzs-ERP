/**
 * The guess-counter behind the POS PIN door, POS 2FA, POS verify-pin and the
 * admin step-up check (security audit ERP-01 / ERP-02, 2026-12-15).
 *
 * Every guess RESERVES a slot first, through scm.reserve_attempt (migration
 * 20261215T2000_scm_attempt_guard.sql), which takes the row lock and decides in
 * one call: a locked key is refused and not counted again; the guess that passes
 * the cap locks the key, and each later lock doubles up to the policy's maximum.
 * A right guess refunds the slot (or clears the key). Any database error throws:
 * callers refuse the guess (fail-closed).
 */
export type AttemptPolicy = { cap: number; windowSeconds: number; lockBaseSeconds: number; lockMaxSeconds: number };

const MIN = 60;
const DAY = 24 * 60 * MIN;

export const ATTEMPT_POLICIES = {
  staff: { cap: 5, windowSeconds: 15 * MIN, lockBaseSeconds: 15 * MIN, lockMaxSeconds: DAY },
  device: { cap: 20, windowSeconds: 15 * MIN, lockBaseSeconds: 15 * MIN, lockMaxSeconds: 60 * MIN },
  company: { cap: 100, windowSeconds: 15 * MIN, lockBaseSeconds: MIN, lockMaxSeconds: MIN },
  totp: { cap: 5, windowSeconds: 15 * MIN, lockBaseSeconds: 15 * MIN, lockMaxSeconds: DAY },
  stepUp: { cap: 5, windowSeconds: 15 * MIN, lockBaseSeconds: 15 * MIN, lockMaxSeconds: DAY },
} as const satisfies Record<string, AttemptPolicy>;

export type AttemptKind = keyof typeof ATTEMPT_POLICIES;
export type AttemptKey = { kind: AttemptKind; key: string };

export const RESERVE_ATTEMPT_SQL =
  `SELECT allowed, retry_after, newly_locked FROM scm.reserve_attempt(?1, ?2::int, ?3::int, ?4::int, ?5::int)`;
export const CLEAR_ATTEMPTS_SQL = `DELETE FROM scm.attempt_guard WHERE key = ?`;
export const REFUND_ATTEMPT_SQL = `UPDATE scm.attempt_guard SET fail_count = GREATEST(fail_count - 1, 0) WHERE key = ?`;

export type ReserveRow = { allowed: boolean | number | string; retry_after: number | string; newly_locked: boolean | number | string };
export type Verdict = { allowed: boolean; retryAfter: number; newlyLocked: AttemptKind[] };

type Db = { prepare(sql: string): { bind(...args: unknown[]): { first<T>(): Promise<T | null>; run(): Promise<unknown> } } };

const truthy = (v: unknown) => v === true || v === 1 || v === "t" || v === "true" || v === "1";

/** The lock the n-th strike earns under a policy (n from 0). */
export function lockSecondsFor(policy: AttemptPolicy, strikes: number): number {
  return Math.min(policy.lockBaseSeconds * 2 ** Math.max(strikes, 0), policy.lockMaxSeconds);
}

/** Widest first (re-review S1): a locked device or company is refused before any member's own count moves. */
export function posPinKeys(input: { staffId: string; terminalId: number; companyId: number }): AttemptKey[] {
  return [
    { kind: "device", key: `dev:${input.terminalId}` },
    { kind: "company", key: `co:${input.companyId}` },
    { kind: "staff", key: `staff:${input.staffId}` },
  ];
}

export const staffKey = (staffId: string): AttemptKey => ({ kind: "staff", key: `staff:${staffId}` });
export const totpKey = (userId: number): AttemptKey => ({ kind: "totp", key: `totp:${userId}` });
export const stepUpKey = (userId: number): AttemptKey => ({ kind: "stepUp", key: `stepup:${userId}` });

/** Reserve one guess on each key in order, stopping at the first refusal; the keys already charged are refunded, so a locked key never charges the others. */
export async function reserveAttempts(db: Db, keys: ReadonlyArray<AttemptKey>): Promise<Verdict> {
  const newlyLocked: AttemptKind[] = [];
  const charged: AttemptKey[] = [];
  if (keys.length === 0) return { allowed: false, retryAfter: ATTEMPT_POLICIES.staff.windowSeconds, newlyLocked };
  for (const k of keys) {
    const p = ATTEMPT_POLICIES[k.kind];
    const row = await db
      .prepare(RESERVE_ATTEMPT_SQL)
      .bind(k.key, p.cap, p.windowSeconds, p.lockBaseSeconds, p.lockMaxSeconds)
      .first<ReserveRow>();
    if (!row) throw new Error("reserve_attempt returned no row");
    if (truthy(row.newly_locked)) newlyLocked.push(k.kind);
    if (!truthy(row.allowed)) {
      for (const done of charged) await db.prepare(REFUND_ATTEMPT_SQL).bind(done.key).run();
      const wait = Number(row.retry_after);
      return { allowed: false, retryAfter: Number.isFinite(wait) && wait > 0 ? wait : p.windowSeconds, newlyLocked };
    }
    charged.push(k);
  }
  return { allowed: true, retryAfter: 0, newlyLocked };
}

/** A right guess: clear the PIN and 2FA keys, refund the slot on the others (so the step-up count holds failures only). */
export async function settleAttempts(db: Db, keys: ReadonlyArray<AttemptKey>): Promise<void> {
  for (const k of keys) {
    const personal = k.kind === "staff" || k.kind === "totp";
    await db.prepare(personal ? CLEAR_ATTEMPTS_SQL : REFUND_ATTEMPT_SQL).bind(k.key).run();
  }
}

/** Lift every lock on these keys (admin unlock). */
export async function clearAttempts(db: Db, keys: ReadonlyArray<AttemptKey>): Promise<void> {
  for (const k of keys) await db.prepare(CLEAR_ATTEMPTS_SQL).bind(k.key).run();
}

/** Guard rows untouched for 7 days hold no lock and no live window: the daily cron deletes them (re-review S4). */
export const PRUNE_ATTEMPTS_SQL = `DELETE FROM scm.attempt_guard
 WHERE updated_at < now() - interval '7 days' AND (locked_until IS NULL OR locked_until < now())`;

export async function pruneAttemptGuard(db: Db): Promise<void> {
  await db.prepare(PRUNE_ATTEMPTS_SQL).bind().run();
}
