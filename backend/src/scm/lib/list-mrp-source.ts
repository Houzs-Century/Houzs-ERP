// ----------------------------------------------------------------------------
// list-mrp-source — where the BULK list enrichments get their MRP run from.
//
// The PO / GRN / PI list enrichments and the SO list enrichment used to run the
// company-wide live MRP on every open (prod, 7 days to 2026-11-10: SO list
// 5,416 calls p95 3.1 s, PO list 932 calls). Owner 2026-11-10: the lists read
// the stored list snapshot (scm.mrp_list_snapshots, refreshed by
// the cron and after supply-moving writes), show "MRP as of hh:mm", and offer a
// Refresh. YH 14 Dec 2026: the SO DETAIL coverage (coverageMrp) reads the same
// snapshot too, and runs live only when this order was saved after it.
// Undo: SO_COVERAGE_FROM_SNAPSHOT = false (owner 2026-11-10 kept it LIVE).
//
//   snapshot fresh (<= listMrpMaxAgeMs) -> serve it, no computation
//   snapshot missing / older         -> live run, said so on screen
//   ?refresh=1, snapshot >= 60 s old -> one live run, stored as the new snapshot
//   ?refresh=1, snapshot <  60 s old -> the snapshot (someone just refreshed)
//
// The live run is the per-isolate shared one (live-mrp-memo), so the chunks of
// one list page and concurrent clicks join a single computation; storing it
// makes the next reader in ANY isolate get it without computing. Company scope:
// the snapshot is read and written by activeCompanyId only.
// ----------------------------------------------------------------------------

/* eslint-disable @typescript-eslint/no-explicit-any -- the untyped supabase-js client and Hono context this SCM tree passes around (see companyScope.ts header). */
import type { MrpResult } from '../routes/mrp';
import { activeCompanyId } from './companyScope';
import { OFFICE_HOURS_REFRESH_MIN, planningRefreshStepMin } from './cron-cadence';
import { liveMrpStartedAfter, sharedLiveMrp } from './live-mrp-memo';
import { MRP_REFRESH_COMPANY_IDS, readListMrpComputedAt, readListMrpSnapshot, storeListMrpSnapshot } from './mrp-snapshot';

const REFRESH_GRACE_MIN = 15;
export const LIST_MRP_MAX_AGE_MS = (OFFICE_HOURS_REFRESH_MIN + REFRESH_GRACE_MIN) * 60_000;
/** How old a snapshot may get: until its next scheduled refresh plus the grace, so 45 min in office hours and 75 at night and on Sunday. */
export const listMrpMaxAgeMs = (computedAtMs: number): number => (planningRefreshStepMin(computedAtMs) + REFRESH_GRACE_MIN) * 60_000;
export const SO_COVERAGE_FROM_SNAPSHOT: boolean = true;
export const LIST_MRP_REFRESH_MIN_MS = 60_000;

/** Why a list read computed live instead of reading the snapshot. */
export type ListMrpFallback = 'missing' | 'stale' | 'refresh';

/** What every list-enrichment response carries next to `enrichment`. */
export type ListMrpMeta = {
  asOf: string | null;
  source: 'snapshot' | 'live';
  fallback: ListMrpFallback | null;
  failed: boolean;
};

export type ListMrp = { result: MrpResult | null; meta: ListMrpMeta };

export type ListMrpDecision = { use: 'snapshot' } | { use: 'live'; reason: ListMrpFallback };

type ListMrpSnapshot = { result: MrpResult; computedAt: string };

const snapshotBodies = new Map<number, ListMrpSnapshot>();
const bodyReadsInFlight = new Map<number, Promise<ListMrpSnapshot | null>>();

/** Test hook: drop every snapshot body this isolate holds. */
export function forgetListMrpSnapshotBodies(): void {
  snapshotBodies.clear();
  bodyReadsInFlight.clear();
}

async function readListMrpSnapshotWithHeldBody(sb: any, bucket: R2Bucket | null, companyId: number | null): Promise<ListMrpSnapshot | null> {
  if (companyId == null) return null;
  const computedAt = await readListMrpComputedAt(sb, companyId);
  if (computedAt == null) return null;
  const held = snapshotBodies.get(companyId);
  if (held && held.computedAt === computedAt) return held;
  let read = bodyReadsInFlight.get(companyId);
  if (!read) {
    read = readListMrpSnapshot(sb, bucket, companyId, computedAt).finally(() => bodyReadsInFlight.delete(companyId));
    bodyReadsInFlight.set(companyId, read);
  }
  const snap = await read;
  if (snap) snapshotBodies.set(companyId, snap);
  return snap;
}

/** PURE. Snapshot or live, from the snapshot's age and whether Refresh was asked. */
export function decideListMrp(computedAt: string | null, refresh: boolean, nowMs: number): ListMrpDecision {
  const t = computedAt ? Date.parse(computedAt) : NaN;
  if (!Number.isFinite(t)) return { use: 'live', reason: 'missing' };
  const age = nowMs - t;
  if (age > listMrpMaxAgeMs(t)) return { use: 'live', reason: 'stale' };
  if (refresh && age >= LIST_MRP_REFRESH_MIN_MS) return { use: 'live', reason: 'refresh' };
  return { use: 'snapshot' };
}

/** `?refresh=1` on a list-enrichment request. */
export function wantsListMrpRefresh(c: any): boolean {
  return c.req.query('refresh') === '1';
}

/**
 * The MRP run a bulk list enrichment uses. Never rejects: a failed live run
 * comes back as `{ result: null, meta.failed: true }` so each caller keeps its
 * own fail-soft path.
 */
export async function resolveListMrp(
  sb: any,
  c: any,
  refresh: boolean,
  now: () => number = Date.now,
): Promise<ListMrp> {
  const companyId: number | null = activeCompanyId(c) ?? null;
  const bucket: R2Bucket | null = c.env.POD_BUCKET ?? null;
  let snap: ListMrpSnapshot | null = null;
  try { snap = await (refresh ? readListMrpSnapshot(sb, bucket, companyId, null) : readListMrpSnapshotWithHeldBody(sb, bucket, companyId)); } catch { snap = null; }

  const decision = decideListMrp(snap?.computedAt ?? null, refresh, now());
  if (decision.use === 'snapshot' && snap) {
    return { result: snap.result, meta: { asOf: snap.computedAt, source: 'snapshot', fallback: null, failed: false } };
  }
  const reason: ListMrpFallback = decision.use === 'live' ? decision.reason : 'missing';

  const run = sharedLiveMrp(sb, c.env.DB, companyId, null, now);
  let result: MrpResult;
  try {
    result = await run.result;
  } catch {
    return { result: null, meta: { asOf: null, source: 'live', fallback: reason, failed: true } };
  }
  const asOf = new Date(run.startedAt).toISOString();

  if (companyId != null && MRP_REFRESH_COMPANY_IDS.includes(companyId)
      && (!snap || Date.parse(snap.computedAt) < run.startedAt)) {
    const store = storeListMrpSnapshot(sb, bucket, companyId, result, asOf).then(() => {
      snapshotBodies.set(companyId, { result, computedAt: asOf });
    }).catch((e: unknown) => {
      // eslint-disable-next-line no-console -- a failed store must show in Worker logs; the list still answers from the live run
      console.error(`[mrp-list-snapshot] store company=${companyId}`, e);
    });
    try { c.executionCtx.waitUntil(store); } catch { }
  }
  return { result, meta: { asOf, source: 'live', fallback: reason, failed: false } };
}

/** The MRP run one document's coverage uses (SO detail; PO, GRN and PI detail): the fresh list snapshot unless this document was saved after it. */
export async function coverageMrp(sb: any, c: any, savedAt: string | null, now: () => number): Promise<MrpResult> {
  const companyId: number | null = activeCompanyId(c) ?? null;
  if (SO_COVERAGE_FROM_SNAPSHOT) {
    let snap: ListMrpSnapshot | null = null;
    try { snap = await readListMrpSnapshotWithHeldBody(sb, c.env.POD_BUCKET ?? null, companyId); } catch { snap = null; }
    if (snap && decideListMrp(snap.computedAt, false, now()).use === 'snapshot'
        && !liveMrpStartedAfter(Date.parse(snap.computedAt), savedAt)) return snap.result;
  }
  return sharedLiveMrp(sb, c.env.DB, companyId, savedAt, now).result;
}

/** The run as the promise shape the resolvers already await (rejects when it failed). */
export function listMrpResult(p: Promise<Pick<ListMrp, 'result'>>): Promise<MrpResult> {
  return p.then((m) => {
    if (!m.result) throw new Error('mrp_unavailable');
    return m.result;
  });
}
