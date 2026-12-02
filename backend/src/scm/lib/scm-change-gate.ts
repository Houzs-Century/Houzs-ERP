import { sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import type { Env } from '../../types';

/** A scheduled refresh runs at least this often even when nothing changed. */
export const CHANGE_GATE_MAX_SKIP_SECONDS = 60 * 60;

/**
 * Inserts + updates + deletes on every `scm` table since the statistics reset,
 * as one number. Any committed write moves it. The tables the refresh jobs write
 * themselves are left out, so a refresh does not trigger the next one.
 * Null when it cannot be read: the caller then always refreshes.
 */
export async function readScmChangeCounter(env: Env): Promise<string | null> {
  try {
    const row = await getDb(env).get<{ changes: string | null }>(sql`
      SELECT sum(n_tup_ins + n_tup_upd + n_tup_del)::text AS changes
      FROM pg_stat_user_tables
      WHERE schemaname = 'scm'
        AND relname NOT IN ('mrp_snapshots', 'mrp_list_snapshots', 'stock_allocation_recompute_queue')`);
    return row.changes;
  } catch (e) {
    console.warn('[scm-change-gate] counter read failed; refreshing anyway:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** True when `fingerprint` equals the one stored at the last full refresh (and that is under the max skip age). */
export async function inputsUnchanged(kv: KVNamespace | undefined, key: string, fingerprint: string | null): Promise<boolean> {
  if (!kv || fingerprint === null) return false;
  try { return (await kv.get(key)) === fingerprint; } catch { return false; }
}

/** Store the fingerprint read BEFORE a refresh that fully succeeded, so a write during the refresh still triggers the next one. */
export async function rememberInputs(kv: KVNamespace | undefined, key: string, fingerprint: string | null): Promise<void> {
  if (!kv || fingerprint === null) return;
  try { await kv.put(key, fingerprint, { expirationTtl: CHANGE_GATE_MAX_SKIP_SECONDS }); } catch { }
}
