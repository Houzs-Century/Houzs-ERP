import type { Env } from '../../types';
import { LIST_MRP_MAX_AGE_MS } from './list-mrp-source';
import { MRP_GATE_TABLES } from './mrp-snapshot';
import { postageIsOn } from './postage-switch';
import { readChangeCounter } from './scm-change-gate';

export const transferPlanR2Key = (companyId: number): string => `mrp-transfer-plan/${companyId}.json`;

/** Every scm table the suggestions are built from: the MRP run's, and the lot, rack, return and supplier reads around it. */
export const TRANSFER_PLAN_TABLES: readonly string[] = [
  ...MRP_GATE_TABLES,
  'supplier_material_bindings', 'delivery_returns', 'delivery_return_items', 'inventory_movements', 'inventory_lot_consumptions',
  'stock_adjustments', 'stock_adjustment_lines', 'warehouse_rack_items',
];

type StoredPlan = { fingerprint: string; startedAt: string; plan: Record<string, unknown> };

/** Everything the suggestions depend on, read before they are worked out; null when the change counter or
    the postage switch is unreadable. Staging reads production's files where it has none of its own (middleware/stagingFiles.ts),
    so the environment is part of it. */
export async function transferPlanFingerprint(env: Env, sb: Parameters<typeof postageIsOn>[0], today: string, leadBuffers: unknown): Promise<string | null> {
  const [counter, postageOn] = await Promise.all([readChangeCounter(env, 'scm', TRANSFER_PLAN_TABLES), postageIsOn(sb).catch((e: Error) => e)]);
  if (postageOn instanceof Error) {
    // eslint-disable-next-line no-console -- the request runs live; the log says why
    console.warn('[mrp-transfer-plan] postage switch unreadable, working it out afresh:', postageOn.message);
    return null;
  }
  return counter === null ? null : [env.SENTRY_ENVIRONMENT ?? '', today, counter, JSON.stringify(leadBuffers), postageOn].join('|');
}

/** The company's stored suggestions while nothing they depend on has changed, else null. Never throws. */
export async function readTransferPlan(bucket: R2Bucket | null, companyId: number, fingerprint: string | null, nowMs: number): Promise<Record<string, unknown> | null> {
  if (!bucket || fingerprint === null) return null;
  try {
    const stored = await (await bucket.get(transferPlanR2Key(companyId)))?.json<StoredPlan>();
    if (!stored || stored.fingerprint !== fingerprint) return null;
    return nowMs - Date.parse(stored.startedAt) <= LIST_MRP_MAX_AGE_MS ? stored.plan : null;
  } catch (e) {
    // eslint-disable-next-line no-console -- the request falls back to a live run; the log says why
    console.error(`[mrp-transfer-plan] read company=${companyId}`, e);
    return null;
  }
}

export async function storeTransferPlan(bucket: R2Bucket | null, companyId: number, fingerprint: string | null, startedAt: string, plan: Record<string, unknown>): Promise<void> {
  if (!bucket || fingerprint === null) return;
  try {
    await bucket.put(transferPlanR2Key(companyId), JSON.stringify({ fingerprint, startedAt, plan } satisfies StoredPlan));
  } catch (e) {
    // eslint-disable-next-line no-console -- the next reader runs live; the log says why
    console.error(`[mrp-transfer-plan] store company=${companyId}`, e);
  }
}
