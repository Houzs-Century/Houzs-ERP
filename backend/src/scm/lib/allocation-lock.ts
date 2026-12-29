import type { SupabaseClient } from '@supabase/supabase-js';

const LOCK_TABLE = 'stock_allocation_recompute_lock';
const LOCK_ROW = 'GLOBAL';
/** Cloudflare can stop a run halfway, and then nothing releases its lock. This is how long the next run waits for it. */
export const ALLOCATION_LOCK_MS = 60_000;
/** A run renews its lock once it is this old, so the lock lives as long as the run does. */
const RENEW_AFTER_MS = 20_000;

type LockDb = Pick<SupabaseClient, 'from'>;

/** Another run took the lock, because this one was too slow to renew it. */
export class AllocationLockLost extends Error {}

/** The one lock that lets a single stock allocation run at a time, over all companies. */
export type AllocationLock = {
  /** Call between steps, and before a write. Throws `AllocationLockLost` when another run has the lock, so this one stops writing. */
  keep: () => Promise<void>;
  /** Never throws: a lock that cannot be released runs out by itself. */
  release: () => Promise<void>;
};

const lockedUntil = () => new Date(Date.now() + ALLOCATION_LOCK_MS).toISOString();

/** Takes the lock when it is free or has run out. Null when another run has it; throws when the lock cannot be read. */
export async function claimAllocationLock(sb: LockDb): Promise<AllocationLock | null> {
  const token = crypto.randomUUID();
  let heldSince = Date.now();
  const { data: claimed, error } = await sb.from(LOCK_TABLE)
    .update({ locked_by: token, locked_until: lockedUntil() })
    .eq('lock_key', LOCK_ROW)
    .or(`locked_by.is.null,locked_until.lt.${new Date(heldSince).toISOString()}`)
    .select('lock_key')
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!claimed) return null;

  return {
    keep: async () => {
      const now = Date.now();
      if (now - heldSince < RENEW_AFTER_MS) return;
      const { data: renewed, error: renewError } = await sb.from(LOCK_TABLE)
        .update({ locked_until: lockedUntil() })
        .eq('lock_key', LOCK_ROW)
        .eq('locked_by', token)
        .select('lock_key')
        .maybeSingle();
      if (renewError) throw new Error(`allocation lock renewal failed: ${renewError.message}`);
      if (!renewed) throw new AllocationLockLost('allocation lock lost to another recompute');
      heldSince = now;
    },
    release: async () => {
      try {
        const { error: releaseError } = await sb.from(LOCK_TABLE)
          .update({ locked_by: null, locked_until: null })
          .eq('lock_key', LOCK_ROW)
          .eq('locked_by', token);
        if (releaseError) console.warn('[so-allocation] durable lock release failed:', releaseError.message); // eslint-disable-line no-console -- the lock runs out by itself
      } catch (e) {
        console.warn('[so-allocation] durable lock release failed:', e); // eslint-disable-line no-console -- the lock runs out by itself
      }
    },
  };
}
