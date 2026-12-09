// ----------------------------------------------------------------------------
// delivery-problem-actions — what Operation's three choices DO, and what a
// completed service case does to the Problem it was opened for. Rules and
// words: delivery-problems.ts. The invoice itself: delivery-invoice-run.ts.
// ----------------------------------------------------------------------------

import type { Env } from '../env';
import { getSupabaseService } from '../../db/supabase';
import { doHasArrived } from '../shared/do-shipped-states';
import { SCM_SYSTEM_STAFF_ID } from './staffCompanyScope';
import { runDeliveryInvoiceBestEffort, type DeliveryInvoiceRunResult } from './delivery-invoice-run';
import { reportDayOf, settleProblem, settleProblemsForCompletedCase, type ProblemIssueRow } from './delivery-problems';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout scm/lib */
type Db = any;

type Refusal = { ok: false; status: 404 | 409 | 500; error: string; reason: string };

/**
 * Mark a delivery DELIVERED as the office would, through the one status
 * writer every other path uses (stock, order status, the same refusals), then
 * date it the day the driver was there. A delivery already delivered keeps
 * its status and only gets the day if it has none.
 */
export async function markDoDeliveredAsOffice(
  env: Env,
  sb: Db,
  p: { doId: string; companyId: number; deliveredDay: string; houzsUser: unknown },
): Promise<{ ok: true } | Refusal> {
  const { data: cur, error } = await sb.from('delivery_orders')
    .select('status, customer_delivered_date').eq('id', p.doId).eq('company_id', p.companyId).maybeSingle();
  if (error) return { ok: false, status: 500, error: 'load_failed', reason: error.message };
  if (!cur) return { ok: false, status: 404, error: 'not_found', reason: 'This delivery order could not be found.' };
  const status = String((cur as { status?: string | null }).status ?? '').toUpperCase();
  if (status === 'CANCELLED') {
    return { ok: false, status: 409, error: 'do_cancelled', reason: 'This delivery order was cancelled. Mark the report rescheduled instead.' };
  }
  const arrivedAlready = doHasArrived(status);
  if (!arrivedAlready) {
    const { patchDeliveryOrderStatusHandler } = await import('../routes/delivery-orders-mfg');
    const vars = new Map<string, unknown>([
      ['supabase', sb],
      ['user', { id: SCM_SYSTEM_STAFF_ID }],
      ['houzsUser', p.houzsUser],
      ['scmWriteBypassed', false],
      ['companyId', p.companyId],
    ]);
    let captured: { body: any; status: number } | null = null;
    const synthetic = {
      env,
      req: {
        param: (k: string) => (k === 'id' ? p.doId : undefined),
        json: async () => ({ status: 'DELIVERED', expectFrom: status }),
      },
      get: (k: string) => vars.get(k),
      set: (k: string, v: unknown) => { vars.set(k, v); },
      json: (b: unknown, s?: number) => {
        captured = { body: b, status: s ?? 200 };
        return new Response(null, { status: s ?? 200 });
      },
    };
    await patchDeliveryOrderStatusHandler(synthetic);
    const res = captured as { body: any; status: number } | null;
    if (!res) return { ok: false, status: 500, error: 'no_response', reason: 'The delivery could not be marked delivered.' };
    if (res.status >= 400) {
      return {
        ok: false, status: res.status === 404 ? 404 : res.status >= 500 ? 500 : 409,
        error: String(res.body?.error ?? 'refused'),
        reason: String(res.body?.reason ?? res.body?.message ?? 'The delivery could not be marked delivered.'),
      };
    }
  }
  const keptDay = String((cur as { customer_delivered_date?: string | null }).customer_delivered_date ?? '');
  if (arrivedAlready && keptDay) return { ok: true };
  const { error: dayErr } = await sb.from('delivery_orders')
    .update({ customer_delivered_date: p.deliveredDay })
    .eq('id', p.doId).eq('company_id', p.companyId);
  if (dayErr) return { ok: false, status: 500, error: 'save_failed', reason: dayErr.message };
  return { ok: true };
}

async function loadIssue(sb: Db, companyId: number, id: string): Promise<{ ok: true; row: ProblemIssueRow } | Refusal> {
  const { data, error } = await sb.from('delivery_issues').select('*').eq('id', id).eq('company_id', companyId).maybeSingle();
  if (error) return { ok: false, status: 500, error: 'load_failed', reason: error.message };
  if (!data) return { ok: false, status: 404, error: 'not_found', reason: 'This report could not be found.' };
  const row = data as ProblemIssueRow;
  if (row.resolution != null) return { ok: false, status: 409, error: 'already_settled', reason: 'Someone already settled this report. Refresh the list.' };
  return { ok: true, row };
}

/** Count as delivered. A held Problem: the delivery is marked delivered on
 *  the day the driver was there, and the order's invoice follows. A report
 *  made after delivery: marked handled. */
export async function countProblemDelivered(
  env: Env,
  sb: Db,
  p: { companyId: number; id: string; byUserId: number | null; houzsUser: unknown; note: string | null },
): Promise<{ ok: true; row: ProblemIssueRow; invoice: DeliveryInvoiceRunResult | null } | Refusal> {
  const loaded = await loadIssue(sb, p.companyId, p.id);
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  if (row.holds_invoice && row.delivery_order_id) {
    const marked = await markDoDeliveredAsOffice(env, sb, {
      doId: row.delivery_order_id, companyId: p.companyId, deliveredDay: reportDayOf(row), houzsUser: p.houzsUser,
    });
    if (!marked.ok) return marked;
  }
  const settled = await settleProblem(sb, {
    companyId: p.companyId, id: p.id, resolution: 'counted', by: p.byUserId, note: p.note, at: new Date().toISOString(),
  });
  if (!settled.ok) return settled;
  const invoice = row.holds_invoice
    ? await runDeliveryInvoiceBestEffort(sb, { docNo: row.so_doc_no, companyId: p.companyId, actorId: null })
    : null;
  return { ok: true, row: settled.row, invoice };
}

/** Reschedule, recorded once the delivery order is cancelled (the cancel
 *  itself is the DO's own route: reason, stock back, the same refusals). */
export async function markProblemRescheduled(
  sb: Db,
  p: { companyId: number; id: string; byUserId: number | null; note: string | null },
): Promise<{ ok: true; row: ProblemIssueRow } | Refusal> {
  const loaded = await loadIssue(sb, p.companyId, p.id);
  if (!loaded.ok) return loaded;
  const row = loaded.row;
  if (!row.holds_invoice) {
    return { ok: false, status: 409, error: 'not_held', reason: 'This report was made after delivery; open a service case for it instead.' };
  }
  if (row.delivery_order_id) {
    const { data, error } = await sb.from('delivery_orders')
      .select('status').eq('id', row.delivery_order_id).eq('company_id', p.companyId).maybeSingle();
    if (error) return { ok: false, status: 500, error: 'load_failed', reason: error.message };
    if (String((data as { status?: string | null } | null)?.status ?? '').toUpperCase() !== 'CANCELLED') {
      return { ok: false, status: 409, error: 'do_not_cancelled', reason: 'Cancel the delivery order first, then mark the report rescheduled.' };
    }
  }
  return settleProblem(sb, {
    companyId: p.companyId, id: p.id, resolution: 'rescheduled', by: p.byUserId, note: p.note, at: new Date().toISOString(),
  });
}

/**
 * A service case was completed: each held Problem linked to it counts as
 * delivered (on the day the driver was there) and the order's invoice
 * follows, dated the completion day. Never throws: closing the case must not
 * fail because of a delivery.
 */
export async function onServiceCaseCompleted(env: Env, caseId: number): Promise<void> {
  try {
    const sb = getSupabaseService(env);
    const settled = await settleProblemsForCompletedCase(sb, caseId, new Date().toISOString());
    for (const row of settled) {
      if (row.company_id == null) continue;
      if (row.delivery_order_id) {
        const marked = await markDoDeliveredAsOffice(env, sb, {
          doId: row.delivery_order_id, companyId: row.company_id, deliveredDay: reportDayOf(row), houzsUser: undefined,
        });
        if (!marked.ok) {
          // eslint-disable-next-line no-console -- best-effort hook: the log is the trail
          console.error(`[delivery-problem] case ${caseId}: ${row.do_number ?? row.delivery_order_id} not marked delivered: ${marked.reason}`);
          continue;
        }
      }
      await runDeliveryInvoiceBestEffort(sb, { docNo: row.so_doc_no, companyId: row.company_id, actorId: null });
    }
  } catch (e) {
    // eslint-disable-next-line no-console -- best-effort hook: the log is the trail
    console.error(`[delivery-problem] case ${caseId} completion hook failed:`, (e as Error).message);
  }
}
