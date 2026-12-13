/** One approval at a time per company: the re-check and the transfers it
 *  creates run while the company's lock row is held. */
export type ApprovalLock = { acquire: () => Promise<boolean>; release: () => Promise<void> };

export const APPROVAL_LOCK_TTL_SECONDS = 300;

type RpcClient = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }> };

/** The lock row in scm.mrp_transfer_approval_locks, taken and freed by RPC
 *  (migration 20261203T1300). A row older than the TTL is a crashed approval
 *  and may be taken over. */
export function rpcApprovalLock(sb: RpcClient, companyId: number, token: string, ttlSeconds: number): ApprovalLock {
  return {
    acquire: async () => {
      const { data, error } = await sb.rpc('fn_mrp_transfer_lock', { p_company_id: companyId, p_token: token, p_ttl_seconds: ttlSeconds });
      if (error) throw new Error(`approval lock failed: ${error.message}`);
      return data === true;
    },
    release: async () => {
      const { error } = await sb.rpc('fn_mrp_transfer_unlock', { p_company_id: companyId, p_token: token });
      if (error) throw new Error(`approval unlock failed: ${error.message}`);
    },
  };
}

/** Run `fn` only while holding the lock; the lock is freed even when `fn` throws. */
export async function withApprovalLock<T>(lock: ApprovalLock, fn: () => Promise<T>): Promise<{ locked: false } | { locked: true; value: T }> {
  if (!(await lock.acquire())) return { locked: false };
  try {
    return { locked: true, value: await fn() };
  } finally {
    await lock.release().catch((e: unknown) => {
      /* eslint-disable-next-line no-console -- the transfers are already written; a lock left behind only expires after the TTL */
      console.warn('[mrp-transfers] lock release failed:', e instanceof Error ? e.message : String(e));
    });
  }
}
