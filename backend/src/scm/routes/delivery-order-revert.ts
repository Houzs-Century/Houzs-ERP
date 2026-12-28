// POST /delivery-orders-mfg/:id/revert — the Ops-lead EXCEPTION power (2026-08-26,
// owner: 「Executive 及以上可把单据状态撤回/强制重置（扫错码、误触 Dispatch）」).
//
// The warehouse confirms a load by scanning (→ LOADED, which is the stock-OUT
// since 2026-08-22), and the fleet sends it (→ DISPATCHED). Both are mistakes a
// human makes on a busy dock: the wrong delivery order scanned, or Dispatch hit
// by accident. This endpoint is the safety net — an Ops Executive (or above,
// whoever the editable matrix grants `scm.do.revert`) pulls the order back and,
// when that crosses the stock-out boundary, the inventory returns.
//
// WHY A DEDICATED ROUTE, not the status PATCH. `PATCH /:id/status` REFUSES a
// shipped→pre-ship move (LOADED→DRAFT) precisely because a plain status write
// does not reverse the inventory OUT, so it would leave the DO reading un-shipped
// with its stock still deducted (delivery-orders-mfg.ts / do-shipped-states.ts).
// The revert is the ONE path allowed to cross that line, and it earns it by
// reversing the stock in the same call — the same cleanup the CANCELLED branch
// runs (reverseInventoryForDo + rack return + SO delivered-sync + allocation
// re-walk), minus the AutoCount cancel, because a revert is not a cancel: the
// document stays alive and re-workable.
//
// WHAT IS REVERTABLE, and why so narrow. LOADED (wrong scan) and DISPATCHED
// (accidental send) — the two the owner named — plus a wrong Delivered (below).
// IN_TRANSIT moves back through the status PATCH, INVOICED is written by
// nothing, and DRAFT / CANCELLED have nothing to undo. Backward only. And a DO with a live Sales Invoice or
// Delivery Return is refused (`doHasDownstream`): un-shipping under a document
// that references the shipment would desync it — void that first.
//
// STOCK MOVES ONLY WHEN CROSSING TO DRAFT. LOADED and DISPATCHED are both
// stock-out; DRAFT is the only pre-ship target. So DISPATCHED→LOADED (un-send)
// moves no stock, while anything→DRAFT (un-load / full reset) restores it.
//
// UNDO DELIVERED (2026-11-09, sister Hookka #1092). A driver's wrong
// "Delivered" (SIGNED / DELIVERED) goes back to DISPATCHED — one step, and only
// that one; undoing the dispatch or the load is the existing revert after it.
// No stock moves (both sides are stock-out) and nothing reaches AutoCount (a
// sign-off never did — doSignOffReachesAutoCount.test.ts). Refused while a live
// Sales Invoice or Delivery Return stands on the DO (a payment or credit note
// can only reach a delivery through its invoice), or while an issue the crew
// reported on the arrived goods is not handled yet (lib/delivery-problems.ts
// `undeliverReports`). A driver's Problem never refuses it: the goods did not
// arrive, and a decision that counted it delivered is taken back with it. The
// delivered / signed stamps are cleared; the POD signature, photos and GPS move
// into a prior-attempt row (lib/do-pod-attempts.ts, owner 2026-11-10) so the
// driver's real POD later cannot overwrite them, and the sales order steps back
// from DELIVERED when no other delivery of it is delivered (so-undeliver-sync.ts).
import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { reverseInventoryForDo, returnDoRacksOnCancel } from './delivery-orders-mfg';
import { retireDoStockCycle } from '../lib/do-stock-cycle';
import { syncSoDeliveredFromDo } from '../lib/so-delivery-sync';
import { doHasDownstream } from '../lib/downstream-lock';
import { recordEntityAudit, compactChanges, fieldChange } from '../lib/entity-audit';
import { hasPositionCapability } from '../../services/positionCapabilities';
import { requireActiveCompanyId, scopeToCompanyId, NOT_THIS_COMPANY } from '../lib/companyScope';
import { stepSoBackFromDelivered, type SoUndeliverOutcome } from '../lib/so-undeliver-sync';
import { soNumbersOfParcel } from '../lib/tms-postage-picked-up';
import { POD_SET_COLUMNS, CLEARED_POD_SET, archivePodAttempt, dropPodAttempt, type PodSet } from '../lib/do-pod-attempts';
import { reopenCountedProblems, undeliverReports, type ProblemIssueRow } from '../lib/delivery-problems';

const REVERTABLE_FROM = new Set(['LOADED', 'DISPATCHED']);
const RANK: Record<string, number> = { DRAFT: 0, LOADED: 1, DISPATCHED: 2 };
const UNDELIVER_FROM = new Set(['SIGNED', 'DELIVERED']);

export const revertDeliveryOrderHandler = async (
  c: Context<{ Bindings: Env; Variables: Variables }>,
) => {
  const sb = c.get('supabase');
  const id = c.req.param('id');
  if (!id) return c.json({ error: 'not_found' }, 404);
  const caller = c.get('houzsUser');
  const performedBy = (c.get('user') as { id?: string } | undefined)?.id ?? String(caller?.id ?? 'system');

  if (!hasPositionCapability(caller, 'scm.do.revert')) {
    return c.json(
      {
        error: 'capability_required',
        reason:
          'Reverting a delivery order is an exception action for your Operations lead. Ask them to revert it.',
      },
      403,
    );
  }

  let body: { toStatus?: string; reason?: string };
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    return c.json({ error: 'invalid_json' }, 400);
  }
  const toStatus = String(body.toStatus ?? '').trim().toUpperCase();
  const reason = String(body.reason ?? '').trim();
  if (toStatus !== 'LOADED' && toStatus !== 'DRAFT' && toStatus !== 'DISPATCHED') {
    return c.json(
      { error: 'invalid_target', reason: 'A revert may only move a delivery order back to DISPATCHED, LOADED or DRAFT.' },
      400,
    );
  }
  if (!reason) {
    return c.json({ error: 'reason_required', reason: 'A reason is required to revert a delivery order.' }, 400);
  }

  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const { data: doRow, error: doErr } = await scopeToCompanyId(
    sb.from('delivery_orders')
      .select(`id, do_number, status, company_id, so_doc_no, delivery_type, delivered_at, signed_at, customer_delivered_date, ${POD_SET_COLUMNS}`)
      .eq('id', id),
    co.companyId,
  ).maybeSingle();
  if (doErr) return c.json({ error: 'load_failed', reason: doErr.message }, 500);
  if (!doRow) return c.json(NOT_THIS_COMPANY, 404);
  const row = doRow as {
    do_number?: string | null; status?: string | null; company_id?: number | null; so_doc_no?: string | null; delivery_type?: string | null;
    delivered_at?: string | null; signed_at?: string | null; customer_delivered_date?: string | null;
  } & PodSet;
  const from = String(row.status ?? '').toUpperCase();
  const doNo = row.do_number ?? id;
  const companyId = row.company_id ?? co.companyId;

  const undeliver = UNDELIVER_FROM.has(from);
  if (undeliver) {
    if (toStatus !== 'DISPATCHED') {
      return c.json(
        { error: 'not_backward', reason: 'A delivered order goes back one step, to Loaded (DISPATCHED). Undo the dispatch or the load after that.' },
        409,
      );
    }
  } else if (!REVERTABLE_FROM.has(from)) {
    return c.json(
      { error: 'not_revertable', reason: `A ${from} delivery order cannot be reverted — only a LOADED, DISPATCHED or DELIVERED one can.` },
      409,
    );
  } else if (toStatus === 'DISPATCHED' || (RANK[toStatus] ?? 0) >= (RANK[from] ?? 0)) {
    return c.json({ error: 'not_backward', reason: `A revert only moves backward; ${from} cannot revert to ${toStatus}.` }, 409);
  }

  const childLock = await doHasDownstream(sb, id);
  if (childLock) return c.json(childLock, 409);
  let counted: ProblemIssueRow[] = [];
  if (undeliver) {
    const reports = await undeliverReports(c.env, sb, { companyId: co.companyId, doId: id });
    if (!reports.ok) return c.json({ error: 'check_failed', reason: `Could not check delivery issues: ${reports.reason}` }, 503);
    if (reports.refusal) return c.json({ error: 'delivery_issue_reported', reason: reports.refusal }, 409);
    counted = reports.counted;
  }

  const now = new Date().toISOString();
  const patch: Record<string, unknown> = { status: toStatus, updated_at: now };
  if (from === 'DISPATCHED') patch.dispatched_at = null;
  let attemptId: string | null = null;
  if (undeliver) {
    patch.delivered_at = null;
    patch.signed_at = null;
    patch.customer_delivered_date = null;
    Object.assign(patch, CLEARED_POD_SET);
    const archived = await archivePodAttempt(sb, {
      doId: id, companyId, from, reason, now, caller, row,
    });
    if (!archived.ok) return c.json({ error: 'archive_failed', reason: `Could not keep the earlier POD: ${archived.reason}` }, 500);
    attemptId = archived.id;
  }
  const { data: updated, error: updErr } = await scopeToCompanyId(
    sb.from('delivery_orders').update(patch).eq('id', id),
    co.companyId,
  )
    .eq('status', from)
    .select('id, status')
    .maybeSingle();
  if ((updErr || !updated) && attemptId) await dropPodAttempt(sb, attemptId, companyId);
  if (updErr) return c.json({ error: 'update_failed', reason: updErr.message }, 500);
  if (!updated) {
    return c.json(
      { error: 'status_changed', reason: 'The delivery order changed status before the revert applied. Reload and try again.' },
      409,
    );
  }

  const warnings: string[] = [];
  const reversesStock = toStatus === 'DRAFT';
  if (reversesStock) {
    let reversed = false;
    try {
      const w = await reverseInventoryForDo(sb, id, performedBy);
      warnings.push(...w);
      reversed = w.length === 0;
    } catch (e) {
      warnings.push(`DO reversal threw: ${e instanceof Error ? e.message : 'unknown'}`);
    }
    if (reversed) {
      const retireErr = await retireDoStockCycle(sb, id);
      if (retireErr) warnings.push(`Stock was returned, but shipping this delivery order again will not take it out again: ${retireErr}`);
    }
    try {
      await returnDoRacksOnCancel(sb, id, doNo, performedBy, companyId, 'revert');
    } catch (e) {
      /* eslint-disable-next-line no-console */
      console.error('[do-revert] rack return failed:', e);
    }
    try {
      await syncSoDeliveredFromDo(sb, [row.so_doc_no], performedBy);
    } catch (e) {
      /* eslint-disable-next-line no-console */
      console.error('[do-revert] so-sync failed:', e);
    }
    try {
      const { recomputeAllocationAfterSave } = await import('../lib/stock-allocation-job');
      await recomputeAllocationAfterSave(sb, 'do-revert');
    } catch (e) {
      /* eslint-disable-next-line no-console */
      console.error('[do-revert] so-allocation failed:', e);
    }
  }

  let salesOrder: SoUndeliverOutcome | undefined;
  if (undeliver) {
    const parcel = row.delivery_type === 'POSTAGE';
    const headerSo = row.so_doc_no ?? null;
    let soDocNos: Array<string | null> = [headerSo];
    try {
      if (parcel) soDocNos = await soNumbersOfParcel({ sb, companyId }, { id, so_doc_no: headerSo });
    } catch (e) {
      warnings.push(`The sales orders of ${doNo} could not be read; check that each one is back from Delivered.`);
      console.error('[do-revert] sales orders of the parcel not read:', e);
    }
    for (const soDocNo of soDocNos) {
      let outcome: SoUndeliverOutcome;
      try {
        outcome = await stepSoBackFromDelivered(sb, { soDocNo, companyId, actorId: performedBy, doNumber: doNo, parcel });
      } catch (e) {
        outcome = 'read_failed';
        console.error('[do-revert] so step-back failed:', e);
      }
      if (outcome === 'read_failed' || outcome === 'conflict') {
        warnings.push(`The sales order ${soDocNo ?? ''} could not be moved back from Delivered (${outcome}); check it.`);
      }
      if (salesOrder === undefined || soDocNo === headerSo) salesOrder = outcome;
    }
  }

  let decisionsTaken = '';
  if (counted.length > 0) {
    const reopened = await reopenCountedProblems(sb, { companyId: co.companyId, counted });
    if (reopened.ok) decisionsTaken = ` The driver's Problem waits for Operation again; taken back with it: ${reopened.taken}.`;
    else warnings.push(`The driver's Problem on ${doNo} still reads as counted delivered (${reopened.reason}). Tell IT before it is delivered again.`);
  }

  const podPhotos = Array.isArray(row.pod_photo_keys) ? row.pod_photo_keys.length : row.pod_r2_key ? 1 : 0;
  const podKept = undeliver
    ? ` Earlier POD kept as a prior attempt: ${row.signature_data ? 'signature, ' : 'no signature, '}${podPhotos} photo(s).`
    : '';
  await recordEntityAudit(sb, {
    entityType: 'DELIVERY_ORDER',
    entityId: id,
    entityDocNo: doNo,
    action: 'REVERSE',
    actor: caller,
    companyId,
    statusSnapshot: toStatus,
    note: `Reverted ${from} → ${toStatus}${reversesStock ? ' (stock restored)' : ''}: ${reason}${podKept}${decisionsTaken}`,
    fieldChanges: compactChanges([
      fieldChange('status', from, toStatus),
      ...(undeliver
        ? [
            fieldChange('delivered_at', row.delivered_at ?? null, null),
            fieldChange('signed_at', row.signed_at ?? null, null),
            fieldChange('customer_delivered_date', row.customer_delivered_date ?? null, null),
          ]
        : []),
    ]),
  });

  return c.json({
    deliveryOrder: updated,
    from,
    to: toStatus,
    inventoryReversed: reversesStock,
    salesOrder,
    warnings: warnings.length ? warnings : undefined,
  });
};

export default revertDeliveryOrderHandler;
