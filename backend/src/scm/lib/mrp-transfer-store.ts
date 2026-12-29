/* eslint-disable @typescript-eslint/no-explicit-any -- the untyped supabase-js client this SCM tree passes around (see companyScope.ts header). */
import { LIST_MRP_MAX_AGE_MS } from './list-mrp-source';
import { readMrpComputedAt } from './mrp-snapshot';

export const transferPlanR2Key = (companyId: number): string => `mrp-transfer-plan/${companyId}.json`;
export const transferPlanDroppedR2Key = (companyId: number): string => `mrp-transfer-plan/${companyId}.dropped`;

/**
 * PURE. A stored plan is served only when it is no older than the MRP table it is shown beside
 * (`mrpComputedAt`), started after the last approval (`droppedAt`), and is within the lists' age limit.
 */
export function transferPlanUsable(startedAt: string | null, mrpComputedAt: string | null, droppedAt: string | null, nowMs: number): boolean {
  const started = Date.parse(startedAt ?? '');
  const mrpAt = Date.parse(mrpComputedAt ?? '');
  if (!Number.isFinite(started) || !Number.isFinite(mrpAt) || started < mrpAt) return false;
  if (nowMs - started > LIST_MRP_MAX_AGE_MS) return false;
  if (droppedAt === null) return true;
  const dropped = Date.parse(droppedAt);
  return Number.isFinite(dropped) && started > dropped;
}

/** The company's stored suggestions, or null when they must be worked out again. Never throws. */
export async function readTransferPlan(sb: any, bucket: R2Bucket | null, companyId: number, now: () => number): Promise<Record<string, unknown> | null> {
  if (!bucket) return null;
  try {
    const [mrpComputedAt, plan, dropped] = await Promise.all([
      readMrpComputedAt(sb, companyId),
      bucket.get(transferPlanR2Key(companyId)),
      bucket.head(transferPlanDroppedR2Key(companyId)),
    ]);
    if (!plan) return null;
    const droppedAt = dropped ? dropped.customMetadata?.droppedAt ?? '' : null;
    if (!transferPlanUsable(plan.customMetadata?.startedAt ?? null, mrpComputedAt, droppedAt, now())) return null;
    return await plan.json<Record<string, unknown>>();
  } catch (e) {
    // eslint-disable-next-line no-console -- the request falls back to a live run; the log says why
    console.error(`[mrp-transfer-plan] read company=${companyId}`, e);
    return null;
  }
}

/** `startedAt` is from before the plan's first read, so a write that lands during the run makes it unusable. */
export async function storeTransferPlan(bucket: R2Bucket | null, companyId: number, plan: Record<string, unknown>, startedAt: string): Promise<void> {
  if (!bucket) return;
  try {
    await bucket.put(transferPlanR2Key(companyId), JSON.stringify(plan), { customMetadata: { startedAt } });
  } catch (e) {
    // eslint-disable-next-line no-console -- the next reader runs live; the log says why
    console.error(`[mrp-transfer-plan] store company=${companyId}`, e);
  }
}

/** After an approval, whatever its outcome: no plan started before now is served again. */
export async function dropTransferPlan(bucket: R2Bucket | null, companyId: number, now: () => number): Promise<void> {
  if (!bucket) return;
  try {
    await bucket.put(transferPlanDroppedR2Key(companyId), '', { customMetadata: { droppedAt: new Date(now()).toISOString() } });
  } catch (e) {
    // eslint-disable-next-line no-console -- approving still re-checks on a fresh read; the log says why the list may be old
    console.error(`[mrp-transfer-plan] drop company=${companyId}`, e);
  }
}
