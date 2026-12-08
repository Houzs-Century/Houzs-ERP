import { sql } from 'drizzle-orm';
import { getDb } from '../../db/client';
import type { Env } from '../../types';

/** A scheduled refresh runs at least this often even when nothing changed. */
export const CHANGE_GATE_MAX_SKIP_SECONDS = 60 * 60;

/**
 * scm tables whose writes never change an MRP or Procurement Overview result: the
 * tables those jobs write themselves, plus logs, queues and caches written around
 * the clock. GPS fixes and the WhatsApp log were written in every hour of 5 Dec 2026,
 * so with them counted the gate never skipped a run (Supabase egress, 6 Dec 2026).
 */
export const CHANGE_GATE_IGNORED_TABLES = [
  'mrp_snapshots', 'mrp_list_snapshots', 'stock_allocation_recompute_queue',
  'lorry_positions', 'wa_message_log', 'geocode_cache', 'venture_portal_outbox', 'pending_slip_uploads',
  'mrp_line_supplier_picks', 'consignment_supplier_billings',
] as const;

async function readScmChangeCounter(env: Env): Promise<string | null> {
  try {
    const row = await getDb(env).get<{ changes: string | null }>(sql`
      SELECT sum(n_tup_ins + n_tup_upd + n_tup_del)::text AS changes
      FROM pg_stat_user_tables
      WHERE schemaname = 'scm'
        AND relname NOT IN (${sql.join(CHANGE_GATE_IGNORED_TABLES.map((t) => sql`${t}`), sql`, `)})`);
    return row.changes;
  } catch (e) {
    console.warn('[scm-change-gate] counter read failed; refreshing anyway:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** Inserts + updates + deletes on one scm table so far, or null when unreadable (the caller then reads afresh). */
export async function readScmTableChangeCounter(env: Env, table: string): Promise<string | null> {
  try {
    const row = await getDb(env).get<{ changes: string | null }>(sql`
      SELECT (n_tup_ins + n_tup_upd + n_tup_del)::text AS changes
      FROM pg_stat_user_tables
      WHERE schemaname = 'scm' AND relname = ${table}`);
    return row.changes ?? null;
  } catch (e) {
    console.warn(`[scm-change-gate] ${table} counter read failed; reading afresh:`, e instanceof Error ? e.message : e);
    return null;
  }
}

async function inputsUnchanged(kv: KVNamespace | undefined, key: string, fingerprint: string | null): Promise<boolean> {
  if (!kv || fingerprint === null) return false;
  try { return (await kv.get(key)) === fingerprint; } catch { return false; }
}

async function rememberInputs(kv: KVNamespace | undefined, key: string, fingerprint: string | null): Promise<void> {
  if (!kv || fingerprint === null) return;
  try { await kv.put(key, fingerprint, { expirationTtl: CHANGE_GATE_MAX_SKIP_SECONDS }); } catch { }
}

/**
 * Run a scheduled refresh, telling it whether its inputs are unchanged since its
 * last full run (same `extra` and same scm change counter, under the max skip age).
 * The counter is inserts + updates + deletes on every scm table except the ones
 * the refresh jobs write themselves, so a refresh does not trigger the next one.
 * `refresh` returns true when every part succeeded; only then is the fingerprint,
 * read BEFORE the refresh, stored, so a write during the refresh still triggers
 * the next one. No counter or no KV: `unchanged` is always false.
 */
export async function refreshUnlessUnchanged(
  env: Env,
  key: string,
  extra: string,
  refresh: (unchanged: boolean) => Promise<boolean>,
): Promise<void> {
  const kv = env.SESSION_CACHE;
  const counter = await readScmChangeCounter(env);
  const fingerprint = counter === null ? null : `${counter}|${extra}`;
  const unchanged = await inputsUnchanged(kv, key, fingerprint);
  if (await refresh(unchanged) && !unchanged) await rememberInputs(kv, key, fingerprint);
}
