/**
 * The POS PIN brute-force guard (security audit ERP-01, 2026-12-15).
 *
 * Every attempt RESERVES a slot on each of its keys before the PIN is checked:
 * one `INSERT … ON CONFLICT DO UPDATE … RETURNING` per key, so concurrent
 * attempts are serialised on the row and a burst cannot slip past the count.
 * An attempt is allowed only when every key is still within its cap. Past the
 * cap the key's window doubles with each further attempt (exponential backoff,
 * capped at POS_PIN_MAX_LOCK_SECONDS). A correct PIN clears the staff key and
 * refunds its slot on the others. Any database error refuses the attempt.
 *
 * Rows live in scm.pos_pin_attempts (migration 0099), keyed by a prefixed key.
 */
export const POS_PIN_WINDOW_SECONDS = 15 * 60;
export const POS_PIN_MAX_LOCK_SECONDS = 24 * 60 * 60;

export const POS_PIN_CAPS = { staff: 5, device: 20, ip: 30, company: 100 } as const;
export type PosPinKeyKind = keyof typeof POS_PIN_CAPS;
export type PosPinKey = { kind: PosPinKeyKind; key: string };

export const POS_PIN_RESERVE_SQL = `INSERT INTO scm.pos_pin_attempts AS a (staff_id, fail_count, window_start)
VALUES (?1, 1, now())
ON CONFLICT (staff_id) DO UPDATE SET
  fail_count = CASE
    WHEN now() >= a.window_start + make_interval(secs => LEAST(?2::float8 * power(2, GREATEST(a.fail_count - ?3::int, 0)), ?4::float8))
    THEN 1 ELSE a.fail_count + 1 END,
  window_start = CASE
    WHEN now() >= a.window_start + make_interval(secs => LEAST(?2::float8 * power(2, GREATEST(a.fail_count - ?3::int, 0)), ?4::float8))
    THEN now() ELSE a.window_start END
RETURNING fail_count, EXTRACT(EPOCH FROM window_start)::float8 AS start_epoch, EXTRACT(EPOCH FROM now())::float8 AS now_epoch`;

export const POS_PIN_CLEAR_SQL = `DELETE FROM scm.pos_pin_attempts WHERE staff_id = ?`;
export const POS_PIN_REFUND_SQL = `UPDATE scm.pos_pin_attempts SET fail_count = GREATEST(fail_count - 1, 0) WHERE staff_id = ?`;

export type ReserveRow = { fail_count: number | string; start_epoch: number | string; now_epoch: number | string };

/** How long a key's window lasts once it holds `count` attempts. */
export function lockSeconds(count: number, cap: number): number {
  return Math.min(POS_PIN_WINDOW_SECONDS * 2 ** Math.max(count - cap, 0), POS_PIN_MAX_LOCK_SECONDS);
}

export function posPinKeys(input: { staffId: string; terminalId: number; companyId: number; ip: string | null }): PosPinKey[] {
  const keys: PosPinKey[] = [
    { kind: "staff", key: `staff:${input.staffId}` },
    { kind: "device", key: `dev:${input.terminalId}` },
    { kind: "company", key: `co:${input.companyId}` },
  ];
  if (input.ip) keys.push({ kind: "ip", key: `ip:${input.ip}` });
  return keys;
}

/** Allowed only when every reserved key is within its cap; otherwise the longest wait. */
export function reserveVerdict(rows: ReadonlyArray<{ kind: PosPinKeyKind; row: ReserveRow | null }>): { allowed: boolean; retryAfter: number } {
  let retryAfter = 0;
  let allowed = rows.length > 0;
  for (const { kind, row } of rows) {
    if (!row) return { allowed: false, retryAfter: POS_PIN_WINDOW_SECONDS };
    const count = Number(row.fail_count);
    const cap = POS_PIN_CAPS[kind];
    if (!Number.isFinite(count)) return { allowed: false, retryAfter: POS_PIN_WINDOW_SECONDS };
    if (count > cap) {
      allowed = false;
      const end = Number(row.start_epoch) + lockSeconds(count, cap);
      retryAfter = Math.max(retryAfter, Math.ceil(end - Number(row.now_epoch)), 1);
    }
  }
  return { allowed, retryAfter };
}

type Db = { prepare(sql: string): { bind(...args: unknown[]): { first<T>(): Promise<T | null>; run(): Promise<unknown> } } };

/** Reserve one attempt on every key. Throws on any database error: the caller refuses (fail-closed). */
export async function reservePosPinAttempt(db: Db, keys: ReadonlyArray<PosPinKey>): Promise<{ allowed: boolean; retryAfter: number }> {
  const rows: Array<{ kind: PosPinKeyKind; row: ReserveRow | null }> = [];
  for (const k of keys) {
    const row = await db
      .prepare(POS_PIN_RESERVE_SQL)
      .bind(k.key, POS_PIN_WINDOW_SECONDS, POS_PIN_CAPS[k.kind], POS_PIN_MAX_LOCK_SECONDS)
      .first<ReserveRow>();
    rows.push({ kind: k.kind, row });
  }
  return reserveVerdict(rows);
}

/** A correct PIN: clear the staff key, refund the slot on the others. */
export async function settlePosPinSuccess(db: Db, keys: ReadonlyArray<PosPinKey>): Promise<void> {
  for (const k of keys) {
    await db.prepare(k.kind === "staff" ? POS_PIN_CLEAR_SQL : POS_PIN_REFUND_SQL).bind(k.key).run();
  }
}
