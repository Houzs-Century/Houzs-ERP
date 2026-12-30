/* company-scope-file: the write here targets
   scm.stock_allocation_recompute_queue by `job_key`. That table carries NO
   company_id — mig 0083 stamped 116 tables and left it alone, deliberately —
   because it is global infrastructure: one recompute at a time across the whole
   system. `job_key` is the queue's own identity, not a business key two
   companies could each hold. See stock-allocation-job.ts for the full note.

   WHY THIS IS ITS OWN FILE. It used to live in stock-allocation-job.ts, which
   imports `recomputeSoStockAllocation`. Since 2026-08-17 the recompute enqueues
   its OWN retry row when a sweep does not finish, and importing the enqueue
   back out of stock-allocation-job.ts would close an import cycle
   (job -> allocation -> job). One leaf module both sides import instead. There
   is exactly one enqueue in this codebase and this is it; stock-allocation-job
   re-exports it so existing callers are unchanged. */

import type { SupabaseClient } from '@supabase/supabase-js';

const JOB_KEY = 'GLOBAL';
const SWEEP_TIME_MS = 60_000;
type QueueWriter = Pick<SupabaseClient, 'from'>;

/**
 * Persist the invalidation. When the caller runs inside `runScmPgCommand` this
 * commits in the SAME transaction as the source write and is a real durability
 * guarantee; called from anywhere else it is a REPAIR REQUEST — a row the
 * five-minute cron will pick up — and nothing more. Read the SCOPE header in
 * stock-allocation-job.ts before assuming which one you have.
 *
 * `attempts` / `deferrals` / `state` are DELIBERATELY not in the payload. This
 * is an upsert on the singleton row, so listing them would reset the failure
 * counter on every new mutation and a permanently broken job could never reach
 * its terminal state. On first INSERT the column defaults apply; on conflict
 * only the columns named here are overwritten.
 *
 * The row is due at once, also when an older request was backing off.
 */
export async function enqueueStockAllocationRecompute(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- moved verbatim from stock-allocation-job.ts, where this same parameter sat under that file's ceiling; typing it needs schema.pg.ts to cover the SCM tables (drizzle-kit pull), which is the upstream fix named in ci.yml's lint job
  sb: any,
  reason: string,
): Promise<void> {
  await writeRequest(sb, reason, null);
}

/**
 * Queues the retry of a sweep that starts now, in case it is stopped halfway. The job leaves the row alone while the sweep can
 * still be running. Returns the token for `clearStockAllocationRecompute`.
 */
export const queueRetryOfStartingSweep = (sb: QueueWriter): Promise<string> =>
  writeRequest(sb, 'sweep-started', new Date(Date.now() + SWEEP_TIME_MS).toISOString());

async function writeRequest(sb: QueueWriter, reason: string, dueAt: string | null): Promise<string> {
  const token = crypto.randomUUID();
  const { error } = await sb.from('stock_allocation_recompute_queue').upsert({
    job_key: JOB_KEY,
    request_token: token,
    requested_at: new Date().toISOString(),
    reason,
    next_attempt_at: dueAt,
  }, { onConflict: 'job_key' });
  if (error) throw new Error(`Stock-allocation enqueue failed: ${error.message}`);
  return token;
}

/**
 * Removes the row `token` was queued with, after a sweep that finished. False when a newer request replaced it, or when it
 * is parked for IT: it stays then.
 */
export async function clearStockAllocationRecompute(sb: QueueWriter, token: string): Promise<boolean> {
  const { data, error } = await sb.from('stock_allocation_recompute_queue')
    .delete()
    .eq('job_key', JOB_KEY)
    .eq('request_token', token)
    .neq('state', 'DEAD')
    .select('job_key')
    .maybeSingle();
  if (error) throw new Error(`Stock-allocation queue clear failed: ${error.message}`);
  return data !== null;
}

export const STOCK_ALLOCATION_JOB_KEY = JOB_KEY;
