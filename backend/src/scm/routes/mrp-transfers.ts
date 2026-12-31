// ----------------------------------------------------------------------------
// /mrp/transfer-suggestions — MRP suggests a stock transfer instead of a PO
// (owner 2026-12-03; company 1 = Houzs only, 2990 sees nothing).
//
//   GET  /            the suggestions for every short row, stored while nothing
//                     they are built from changes (lib/mrp-transfer-store.ts; planner:
//                     lib/mrp-transfer-plan.ts, inputs: lib/mrp-transfer-load.ts)
//   POST /approve     re-checks every picked move against a fresh read and, when
//                     all still hold, creates one POSTED stock transfer per route
//                     through the manual create path (createStockTransfer), each
//                     line carrying its exact batch (strict OUT).
//
// Binding: the moved units are NOT pinned to the orders here. Posting a transfer
// already reruns the stock allocator (writeTransferMovements ->
// recomputeAllocationAfterSave), which binds them the normal way; a second
// binding mechanism would need a decision from the owner.
// ----------------------------------------------------------------------------

import { Hono } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import { scmAreaGuard } from '../middleware/area-guard';
import { activeCompanyId } from '../lib/companyScope';
import { loadLeadBuffers } from '../../services/agents/procurement-learning';
import { parseIncludeUndated } from './mrp';
import { createStockTransfer } from './stock-transfers';
import { APPROVAL_LOCK_TTL_SECONDS, rpcApprovalLock, withApprovalLock } from '../lib/mrp-transfer-lock';
import {
  loadTransferContext, transferSuggestionsEnabled, type TransferContext,
} from '../lib/mrp-transfer-load';
import {
  cloneLots, linesFromTakes, lotsForRow, planSkuTransfers, planSofaTransfers, planSofaSet, shortageOf, takeFromLots, variantMatches,
  type LotTake, type TransferLine,
} from '../lib/mrp-transfer-plan';
import { coverShortLines } from '../shared/mrp-transfer-cover';
import { todayMyt } from '../lib/my-time';
import { readTransferPlan, storeTransferPlan, transferPlanFingerprint } from '../lib/mrp-transfer-store';
import { heldForByBatch, loadTransferRacks, stockRowsOf, type TransferRacks } from '../lib/mrp-transfer-stock';
import type { Env, Variables } from '../env';

export const mrpTransfers = new Hono<{ Bindings: Env; Variables: Variables }>();
mrpTransfers.use('*', supabaseAuth);

/** The response the page renders. Pure over a loaded context and the racks
 *  (null = no rack info). Each source names WHICH stock it holds (PO / no-PO
 *  document, rack, units, the orders a bound batch is held for); the stock
 *  rows are filled only where something is free to move. */
export function suggestionsResponse(ctx: TransferContext, racks: TransferRacks | null) {
  const lots = cloneLots(ctx.lots);
  const sku = planSkuTransfers(ctx.skuShortages, lots);
  const sofa = planSofaTransfers(ctx.sofaSets, lots);
  const heldFor = heldForByBatch(ctx.mrp);
  type Plan = ReturnType<typeof planSkuTransfers>[number];
  const sourceOut = (p: Plan, s: Plan['sources'][number]) => {
    const here = lotsForRow(ctx.lots, p.shortage).filter((l) => l.warehouseId === s.warehouseId);
    return {
      warehouseId: s.warehouseId,
      warehouseCode: ctx.warehouses.get(s.warehouseId)?.code ?? null,
      warehouseName: ctx.warehouses.get(s.warehouseId)?.name ?? null,
      kind: s.kind, onHand: s.onHand, neededThere: s.neededThere, free: s.free, dead: s.dead, buffer: s.buffer, suggestedQty: s.suggestedQty,
      heldFor: [...new Set(stockRowsOf(here, null, heldFor, () => 0).flatMap((r) => r.heldFor))].sort(),
      stock: s.free > 0 ? stockRowsOf(here, racks, heldFor, (l) => p.freeBefore.get(l.lotId) ?? 0) : [],
    };
  };
  const skuOut = sku.map((p) => {
    const to = ctx.warehouses.get(p.shortage.warehouseId);
    const info = ctx.rowInfo.get(p.shortage.id);
    return {
      id: p.shortage.id, kind: 'sku' as const,
      toWarehouseId: p.shortage.warehouseId, toWarehouseCode: to?.code ?? null, toWarehouseName: to?.name ?? null,
      itemCode: p.shortage.itemCode, variantKey: p.shortage.variantKey,
      description: info?.description ?? null, variantLabel: info?.variantLabel ?? null,
      shortage: p.shortageQty, suggestedQty: p.suggestedQty,
      lines: p.shortage.lines,
      sources: p.sources.map((src) => sourceOut(p, src)).sort((a, b) => b.suggestedQty - a.suggestedQty || b.free - a.free),
    };
  });
  const heldElsewhere = (set: (typeof sofa)[number]['set']): boolean => set.modules.some((m) =>
    ctx.lots.some((l) => l.warehouseId !== set.warehouseId && l.itemCode === m.itemCode && variantMatches(m.variantKey, l.variantKey, true)));
  const sofaOut = sofa.filter((r) => r.ok || heldElsewhere(r.set)).map((r) => {
    const to = ctx.warehouses.get(r.set.warehouseId);
    const info = ctx.rowInfo.get(r.set.id);
    const units = r.set.modules.reduce((s, m) => s + m.shortageQty, 0);
    return {
      id: r.set.id, kind: 'sofa' as const,
      toWarehouseId: r.set.warehouseId, toWarehouseCode: to?.code ?? null, toWarehouseName: to?.name ?? null,
      soDocNo: r.set.soDocNo, description: info?.description ?? null, variantLabel: info?.variantLabel ?? null,
      anchorBatch: r.set.anchorBatch, shortage: units,
      ok: r.ok, reason: r.ok ? null : r.reason, batchNo: r.ok ? r.batchNo : null,
      modules: r.set.modules.map((m) => ({
        ...m,
        moves: r.ok
          ? linesFromTakes(r.set.warehouseId, r.takesByModule.get(m.soItemId) ?? []).map((l) => ({
            fromWarehouseId: l.fromWarehouseId,
            fromWarehouseCode: ctx.warehouses.get(l.fromWarehouseId)?.code ?? null,
            fromKind: ctx.warehouses.get(l.fromWarehouseId)?.kind ?? null,
            qty: l.qty,
          }))
          : [],
      })),
    };
  });
  return { enabled: true, skus: skuOut, sofaSets: sofaOut };
}

mrpTransfers.get('/', async (c) => {
  const companyId = activeCompanyId(c);
  if (!transferSuggestionsEnabled(companyId)) return c.json({ enabled: false, skus: [], sofaSets: [] });
  let includeUndated: boolean;
  try { includeUndated = parseIncludeUndated(c.req.query('includeUndated')); }
  catch (e) { return c.json({ error: 'bad_request', reason: e instanceof Error ? e.message : String(e) }, 400); }
  try {
    const sb = c.get('supabase');
    const leadBuffers = await loadLeadBuffers(c.env.DB);
    const fingerprint = includeUndated ? null : await transferPlanFingerprint(c.env, sb, todayMyt(), leadBuffers);
    const stored = await readTransferPlan(c.env.POD_BUCKET, companyId!, fingerprint, Date.now());
    if (stored) return c.json(stored);
    const startedAt = new Date().toISOString();
    const ctx = await loadTransferContext(sb, companyId!, leadBuffers, includeUndated);
    const racks = await loadTransferRacks(sb, ctx.lots.filter((l) => l.free > 0));
    const plan = { ...suggestionsResponse(ctx, racks), computedAt: ctx.mrp.asOf };
    await storeTransferPlan(c.env.POD_BUCKET, companyId!, fingerprint, startedAt, plan);
    return c.json(plan);
  } catch (e) {
    return c.json({ error: 'load_failed', reason: e instanceof Error ? e.message : String(e) }, 500);
  }
});

export type ApproveRequest = {
  moves: Array<{ suggestionId: string; fromWarehouseId: string; qty: number }>;
  sofaSets: Array<{ suggestionId: string; batchNo: string }>;
  notes: string | null;
  transferDate: string | null;
};

type RouteLine = TransferLine & { strictBatch: boolean };
type RouteTransfer = { fromWarehouseId: string; toWarehouseId: string; lines: RouteLine[]; soDocNos: Set<string> };

export function parseApprove(raw: unknown): ApproveRequest | string {
  if (!raw || typeof raw !== 'object') return 'The request is empty.';
  const b = raw as Record<string, unknown>;
  const moves = Array.isArray(b.moves) ? b.moves : [];
  const sofaSets = Array.isArray(b.sofaSets) ? b.sofaSets : [];
  const out: ApproveRequest = { moves: [], sofaSets: [], notes: null, transferDate: null };
  for (const m of moves as Array<Record<string, unknown>>) {
    const qty = Math.floor(Number(m.qty));
    if (typeof m.suggestionId !== 'string' || typeof m.fromWarehouseId !== 'string' || !Number.isFinite(qty) || qty <= 0) {
      return 'Every move needs a suggestion, a source location and a quantity above 0.';
    }
    out.moves.push({ suggestionId: m.suggestionId, fromWarehouseId: m.fromWarehouseId, qty });
  }
  for (const s of sofaSets as Array<Record<string, unknown>>) {
    if (typeof s.suggestionId !== 'string' || typeof s.batchNo !== 'string' || !s.batchNo) return 'Every sofa set needs its batch.';
    out.sofaSets.push({ suggestionId: s.suggestionId, batchNo: s.batchNo });
  }
  if (out.moves.length === 0 && out.sofaSets.length === 0) return 'Pick at least one move.';
  if (typeof b.notes === 'string' && b.notes.trim()) out.notes = b.notes.trim().slice(0, 200);
  if (typeof b.transferDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.transferDate)) out.transferDate = b.transferDate;
  return out;
}

/** PURE. Re-check every picked move against a fresh context and turn the
 *  ones that hold into transfer lines grouped by route. Any problem refuses
 *  the whole approval (nothing is written). */
export function planApproval(ctx: TransferContext, req: ApproveRequest): { ok: true; routes: RouteTransfer[] } | { ok: false; problems: string[] } {
  const lots = cloneLots(ctx.lots);
  const problems: string[] = [];
  const routes = new Map<string, RouteTransfer>();
  const add = (toWarehouseId: string, takes: readonly LotTake[], soDocNos: readonly string[], hardBound: boolean): void => {
    for (const l of linesFromTakes(toWarehouseId, takes)) {
      const k = `${l.fromWarehouseId}|${l.toWarehouseId}`;
      const r = routes.get(k) ?? { fromWarehouseId: l.fromWarehouseId, toWarehouseId, lines: [], soDocNos: new Set<string>() };
      const same = r.lines.find((x) => x.itemCode === l.itemCode && x.variantKey === l.variantKey && x.batchNo === l.batchNo);
      if (same) same.qty += l.qty; else r.lines.push({ ...l, strictBatch: hardBound || l.batchNo !== null });
      for (const d of soDocNos) r.soDocNos.add(d);
      routes.set(k, r);
    }
  };
  const name = (id: string): string => ctx.warehouses.get(id)?.code ?? ctx.warehouses.get(id)?.name ?? 'a location';

  const bySku = new Map(ctx.skuShortages.map((s) => [s.id, s]));
  const wantByRow = new Map<string, number>();
  for (const m of req.moves) wantByRow.set(m.suggestionId, (wantByRow.get(m.suggestionId) ?? 0) + m.qty);
  for (const [id, want] of wantByRow) {
    const row = bySku.get(id);
    if (!row) { problems.push(`${id.split('|')[2] ?? id} is no longer short there. Refresh the plan.`); continue; }
    const short = shortageOf(row.lines);
    if (want > short) problems.push(`${row.itemCode} at ${name(row.warehouseId)} is short ${short} now, not ${want}.`);
  }
  for (const m of req.moves) {
    const row = bySku.get(m.suggestionId);
    if (!row) continue;
    if (m.fromWarehouseId === row.warehouseId) { problems.push(`${row.itemCode}: a location cannot send to itself.`); continue; }
    const from = ctx.warehouses.get(m.fromWarehouseId);
    if (!from?.kind) { problems.push(`${row.itemCode}: ${name(m.fromWarehouseId)} is not a location stock can be moved from.`); continue; }
    const cand = lotsForRow(lots, row).filter((l) => l.warehouseId === m.fromWarehouseId);
    const takes = takeFromLots(cand, m.qty);
    const got = takes.reduce((s, t) => s + t.qty, 0);
    if (got < m.qty) { problems.push(`${row.itemCode}: ${name(m.fromWarehouseId)} has ${got} free to move now, not ${m.qty}.`); continue; }
    const covered = coverShortLines(row.lines, m.qty);
    add(row.warehouseId, takes, row.lines.filter((l) => covered.has(l.soItemId)).map((l) => l.soDocNo), row.hardBound);
  }

  const bySet = new Map(ctx.sofaSets.map((s) => [s.id, s]));
  for (const s of req.sofaSets) {
    const set = bySet.get(s.suggestionId);
    if (!set) { problems.push(`Sofa set ${s.suggestionId.split('|')[2] ?? ''} is no longer short. Refresh the plan.`); continue; }
    const plan = planSofaSet(set, lots, s.batchNo);
    if (!plan.ok) { problems.push(`Sofa ${set.soDocNo}: ${plan.reason}.`); continue; }
    if (plan.batchNo !== s.batchNo) { problems.push(`Sofa ${set.soDocNo}: batch ${s.batchNo} no longer completes the set.`); continue; }
    add(set.warehouseId, plan.takes, [set.soDocNo], true);
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, routes: [...routes.values()] };
}

/** The transfer's note: the operator's prefix (default "MRP shortage <to>")
 *  and the orders it is for. */
export function transferNote(prefix: string | null, toCode: string | null, soDocNos: Iterable<string>): string {
  const docs = [...new Set(soDocNos)].sort();
  const head = prefix ?? `MRP shortage ${toCode ?? ''}`.trim();
  return docs.length > 0 ? `${head} - ${docs.join(', ')}` : head;
}

mrpTransfers.post('/approve', scmAreaGuard('scm.warehouse.transfers'), async (c) => {
  const companyId = activeCompanyId(c);
  if (!transferSuggestionsEnabled(companyId) || companyId == null) {
    return c.json({ error: 'not_available', message: 'Transfer suggestions are not available for this company.' }, 404);
  }
  let raw: unknown;
  try { raw = await c.req.json(); } catch { return c.json({ error: 'invalid_json' }, 400); }
  const req = parseApprove(raw);
  if (typeof req === 'string') return c.json({ error: 'bad_request', message: req }, 400);

  const sb = c.get('supabase');
  const lock = rpcApprovalLock(sb, companyId, crypto.randomUUID(), APPROVAL_LOCK_TTL_SECONDS);
  let run: Awaited<ReturnType<typeof withApprovalLock<ApproveOutcome>>>;
  try {
    run = await withApprovalLock(lock, async () => approveLocked({
      load: async () => loadTransferContext(sb, companyId, await loadLeadBuffers(c.env.DB), true),
      create: (body) => createStockTransfer(c, body),
    }, req));
  } catch (e) {
    return c.json({ error: 'approve_failed', message: `Nothing was checked: ${e instanceof Error ? e.message : String(e)}` }, 500);
  }
  if (!run.locked) {
    return c.json({ error: 'approval_in_progress', message: 'Another MRP transfer approval for this company is running. Nothing was created; try again in a moment.' }, 409);
  }
  return c.json(run.value.body, run.value.status);
});

type ApproveOutcome = { status: 201 | 207 | 409 | 422 | 500; body: Record<string, unknown> };
type CreatedTransfer = { id: string; transferNo: string; fromWarehouseId: string; toWarehouseId: string; units: number };

/** The approval proper, run while the company's lock is held: re-read the
 *  plan, re-check every move, then create one POSTED transfer per route. A
 *  route that fails is reported by name next to the ones that were created. */
export async function approveLocked(
  deps: {
    load: () => Promise<TransferContext>;
    create: (body: Parameters<typeof createStockTransfer>[1]) => ReturnType<typeof createStockTransfer>;
  },
  req: ApproveRequest,
): Promise<ApproveOutcome> {
  let ctx: TransferContext;
  try {
    ctx = await deps.load();
  } catch (e) {
    return { status: 500, body: { error: 'load_failed', message: `Could not re-check the plan: ${e instanceof Error ? e.message : String(e)}` } };
  }
  const plan = planApproval(ctx, req);
  if (!plan.ok) return { status: 409, body: { error: 'plan_changed', message: `Nothing was created. ${plan.problems.join(' ')}`, problems: plan.problems } };

  const created: CreatedTransfer[] = [];
  const failed: Array<{ fromWarehouseId: string; toWarehouseId: string; error: string }> = [];
  for (const r of plan.routes) {
    const to = ctx.warehouses.get(r.toWarehouseId);
    const res = await deps.create({
      fromWarehouseId: r.fromWarehouseId,
      toWarehouseId: r.toWarehouseId,
      notes: transferNote(req.notes, to?.code ?? to?.name ?? null, r.soDocNos),
      ...(req.transferDate ? { transferDate: req.transferDate } : {}),
      items: r.lines.map((l) => ({ itemCode: l.itemCode, variantKey: l.variantKey, qty: l.qty, batchNo: l.batchNo, strictBatch: l.strictBatch })),
    });
    if (res.status === 201) {
      created.push({ id: String(res.body.id), transferNo: String(res.body.transferNo), fromWarehouseId: r.fromWarehouseId, toWarehouseId: r.toWarehouseId, units: r.lines.reduce((s, l) => s + l.qty, 0) });
    } else {
      const b = res.body as { error?: string; message?: string; movementErrors?: string[] };
      failed.push({ fromWarehouseId: r.fromWarehouseId, toWarehouseId: r.toWarehouseId, error: b.movementErrors?.join('; ') ?? b.message ?? b.error ?? 'failed' });
    }
  }
  const status = failed.length === 0 ? 201 : created.length === 0 ? 422 : 207;
  return { status, body: { created, failed, partial: status === 207 } };
}
