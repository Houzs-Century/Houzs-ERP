// ----------------------------------------------------------------------------
// /delivery-problems — Operation's list of the driver's Problem reports, the
// Count as delivered / Reschedule actions, the company's Problem list and the
// delivery-to-invoice switch (owner 2026-12-08). Rules:
// lib/delivery-problems.ts; actions: lib/delivery-problem-actions.ts.
//
//   GET  /config            switch, today's state, Problem list (any SCM user:
//                           the driver's phone reads it)
//   PUT  /reasons           edit the Problem list (scm.config.write cohort)
//   PUT  /flow              switch on / off with a start day (Finance: the
//                           deposit-invoice switch's permission)
//   GET  /?state=open|done  the list; open also carries the deliveries with no
//                           photo and the ones nobody pressed Delivered on
//   POST /:id/count-delivered, /:id/rescheduled   (scm.do.problems)
// ----------------------------------------------------------------------------

import { Hono, type Context } from 'hono';
import type { Env, Variables } from '../env';
import { supabaseAuth } from '../middleware/auth';
import { requireActiveCompanyId } from '../lib/companyScope';
import { salesRepScopeIds } from '../lib/so-self-scope';
import { loadUnpressedDeliveries, type UnpressedDelivery } from '../lib/unpressed-deliveries';
import { hasHouzsPerm, canWriteScmConfig } from '../lib/houzs-perms';
import { hasPositionCapability } from '../../services/positionCapabilities';
import { todayMyt, mytDateOf } from '../lib/my-time';
import {
  loadProblemFlow, problemState, OPEN_PROBLEMS_FILTER, PROBLEMS_CAPABILITY, type ProblemIssueRow,
} from '../lib/delivery-problems';
import { planReasonSave, saveProblemReasons, problemReasonLabel } from '../lib/delivery-problem-reasons';
import { planFlowSettingsChange, saveDeliveryInvoiceFlow } from '../lib/delivery-invoice-settings';
import { countProblemDelivered, markProblemRescheduled } from '../lib/delivery-problem-actions';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

const who = (c: Ctx): string => String((c.get('houzsUser') as { name?: string } | undefined)?.name ?? (c.get('user') as { id?: string } | undefined)?.id ?? '');
const houzsId = (c: Ctx): number | null => Number(c.get('houzsUser')?.id) || null;
const maySettle = (c: Ctx): boolean => hasPositionCapability(c.get('houzsUser'), PROBLEMS_CAPABILITY);

async function readBody(c: Ctx): Promise<Record<string, unknown>> {
  try {
    const b = await c.req.json();
    return b && typeof b === 'object' ? (b as Record<string, unknown>) : {};
  } catch { return {}; }
}
const noteOf = (b: Record<string, unknown>): string | null =>
  (typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 500) : null);

export const deliveryProblems = new Hono<{ Bindings: Env; Variables: Variables }>();
deliveryProblems.use('*', supabaseAuth);

async function configBody(c: Ctx, companyId: number) {
  const loaded = await loadProblemFlow(c.get('supabase'), companyId, todayMyt());
  if (!loaded.ok) return null;
  const f = loaded.flow;
  return {
    flow: { enabled: f.settings.enabled, fromDate: f.settings.fromDate, activeToday: f.active },
    reasons: f.reasons,
    customReasons: f.customReasons,
    canSettle: maySettle(c),
    canEditReasons: canWriteScmConfig(c),
    canSwitch: hasHouzsPerm(c, 'scm.payment_voucher.post'),
  };
}

deliveryProblems.get('/config', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const body = await configBody(c, co.companyId);
  if (!body) return c.json({ error: 'load_failed', reason: 'The delivery problem settings could not be read.' }, 500);
  return c.json(body);
});

deliveryProblems.put('/reasons', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!canWriteScmConfig(c)) return c.json({ error: 'forbidden', reason: 'Only Operation and Purchasing can change the Problem list.' }, 403);
  const sb = c.get('supabase');
  const loaded = await loadProblemFlow(sb, co.companyId, todayMyt());
  if (!loaded.ok) return c.json({ error: 'load_failed', reason: loaded.reason }, 500);
  const plan = planReasonSave(loaded.flow.reasons, (await readBody(c)).reasons);
  if (!plan.ok) return c.json({ error: 'invalid_reasons', reason: plan.reason }, 400);
  const saved = await saveProblemReasons(sb, co.companyId, plan.rows, who(c));
  if (!saved.ok) return c.json({ error: 'save_failed', reason: saved.reason }, 500);
  return c.json(await configBody(c, co.companyId));
});

deliveryProblems.put('/flow', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!hasHouzsPerm(c, 'scm.payment_voucher.post')) {
    return c.json({ error: 'forbidden', reason: 'Only Finance can switch the delivery to invoice flow.' }, 403);
  }
  const sb = c.get('supabase');
  const loaded = await loadProblemFlow(sb, co.companyId, todayMyt());
  if (!loaded.ok) return c.json({ error: 'load_failed', reason: loaded.reason }, 500);
  const plan = planFlowSettingsChange(loaded.flow.settings, await readBody(c), todayMyt());
  if (!plan.ok) return c.json({ error: 'invalid_flow', reason: plan.reason }, 400);
  const saved = await saveDeliveryInvoiceFlow(sb, co.companyId, plan.settings, who(c));
  if (!saved.ok) return c.json({ error: 'save_failed', reason: saved.reason }, 500);
  return c.json(await configBody(c, co.companyId));
});

type DoRow = { id: string; status: string | null; debtor_name: string | null; so_doc_no: string | null };

deliveryProblems.get('/', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const done = c.req.query('state') === 'done';
  const sb = c.get('supabase');
  let q = sb.from('delivery_issues').select('*').eq('company_id', co.companyId).not('delivery_order_id', 'is', null);
  q = done
    ? q.or('resolution.not.is.null,and(holds_invoice.eq.false,assr_case_id.not.is.null)')
    : q.is('resolution', null).or(OPEN_PROBLEMS_FILTER);
  const { data, error } = await q.order('reported_at', { ascending: false }).limit(done ? 100 : 300);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  const rows = (data ?? []) as ProblemIssueRow[];

  const loaded = await loadProblemFlow(sb, co.companyId, todayMyt());
  if (!loaded.ok) return c.json({ error: 'load_failed', reason: loaded.reason }, 500);
  const reasons = loaded.flow.reasons;

  const doIds = [...new Set(rows.map((r) => r.delivery_order_id).filter((x): x is string => !!x))];
  const dos = new Map<string, DoRow>();
  if (doIds.length) {
    const { data: d, error: e } = await sb.from('delivery_orders')
      .select('id, status, debtor_name, so_doc_no').eq('company_id', co.companyId).in('id', doIds);
    if (e) return c.json({ error: 'load_failed', reason: e.message }, 500);
    for (const r of (d ?? []) as DoRow[]) dos.set(r.id, r);
  }
  const soNos = [...new Set(rows.map((r) => r.so_doc_no).filter((x): x is string => !!x))];
  const invoices = new Map<string, string[]>();
  if (soNos.length) {
    const { data: s, error: e } = await sb.from('sales_invoices')
      .select('invoice_number, so_doc_no, status').eq('company_id', co.companyId).in('so_doc_no', soNos);
    if (e) return c.json({ error: 'load_failed', reason: e.message }, 500);
    for (const r of (s ?? []) as Array<{ invoice_number: string | null; so_doc_no: string | null; status: string | null }>) {
      const st = String(r.status ?? '').toUpperCase();
      if (!r.so_doc_no || !r.invoice_number || st === 'CANCELLED' || st === 'DRAFT') continue;
      invoices.set(r.so_doc_no, [...(invoices.get(r.so_doc_no) ?? []), r.invoice_number]);
    }
  }
  const names = new Map<number, string>();
  const userIds = [...new Set(rows.flatMap((r) => [r.reported_by, r.resolved_by]).filter((x): x is number => x != null))];
  if (userIds.length) {
    // company-scope: user names by primary key for the reports just read.
    const res = await c.env.DB.prepare(`SELECT id, name FROM users WHERE id IN (${userIds.map(() => '?').join(',')})`)
      .bind(...userIds).all<{ id: number; name: string | null }>();
    for (const u of res.results ?? []) if (u.name) names.set(Number(u.id), u.name);
  }
  const stages = new Map<number, string>();
  const caseIds = [...new Set(rows.map((r) => r.assr_case_id).filter((x): x is number => x != null))];
  if (caseIds.length) {
    // company-scope: the cases these company-scoped reports link to, by id.
    const res = await c.env.DB.prepare(`SELECT id, stage FROM assr_cases WHERE id IN (${caseIds.map(() => '?').join(',')})`)
      .bind(...caseIds).all<{ id: number; stage: string | null }>();
    for (const r of res.results ?? []) if (r.stage) stages.set(Number(r.id), r.stage);
  }

  let noPhoto: Array<{ doId: string; doNumber: string | null; soDocNo: string | null; customer: string | null; deliveredDay: string | null }> = [];
  const from = loaded.flow.settings.enabled ? loaded.flow.settings.fromDate : null;
  if (!done && from) {
    const { data: np, error: e } = await sb.from('delivery_orders')
      .select('id, do_number, so_doc_no, debtor_name, customer_delivered_date, delivered_at')
      .eq('company_id', co.companyId).in('status', ['SIGNED', 'DELIVERED']).is('pod_r2_key', null)
      .gte('delivered_at', `${from}T00:00:00+08:00`)
      .order('delivered_at', { ascending: false }).limit(100);
    if (e) return c.json({ error: 'load_failed', reason: e.message }, 500);
    const npRows = (np ?? []) as Array<{ id: string; do_number: string | null; so_doc_no: string | null; debtor_name: string | null; customer_delivered_date: string | null; delivered_at: string | null }>;
    const settledByOperation = new Set<string>();
    if (npRows.length) {
      const { data: st, error: stErr } = await sb.from('delivery_issues')
        .select('delivery_order_id').eq('company_id', co.companyId).eq('holds_invoice', true)
        .in('resolution', ['counted', 'case_closed']).in('delivery_order_id', npRows.map((d) => d.id));
      if (stErr) return c.json({ error: 'load_failed', reason: stErr.message }, 500);
      for (const r of (st ?? []) as Array<{ delivery_order_id: string | null }>) if (r.delivery_order_id) settledByOperation.add(r.delivery_order_id);
    }
    noPhoto = npRows.filter((d) => !settledByOperation.has(d.id))
      .map((d) => ({
        doId: d.id, doNumber: d.do_number, soDocNo: d.so_doc_no, customer: d.debtor_name,
        deliveredDay: d.customer_delivered_date ?? (d.delivered_at ? mytDateOf(d.delivered_at) : null),
      }));
  }

  let unpressed: UnpressedDelivery[] = [];
  if (!done && from) {
    const un = await loadUnpressedDeliveries(c.env.DB, sb, { companyId: co.companyId, from, today: todayMyt(), salespersonIds: await salesRepScopeIds(c) });
    if (!un.ok) return c.json({ error: 'load_failed', reason: un.reason }, 500);
    unpressed = un.rows;
  }

  return c.json({
    problems: rows.map((r) => {
      const d = r.delivery_order_id ? dos.get(r.delivery_order_id) : undefined;
      return {
        id: r.id,
        state: problemState(r, r.assr_case_id != null ? stages.get(r.assr_case_id) ?? null : null),
        holdsInvoice: r.holds_invoice === true,
        notDelivered: r.not_delivered === true,
        reattemptDate: r.reattempt_date ?? null,
        doId: r.delivery_order_id,
        doNumber: r.do_number,
        doStatus: d?.status ?? null,
        soDocNo: r.so_doc_no,
        customer: d?.debtor_name ?? null,
        kinds: r.kinds,
        labels: (r.kinds ?? []).map((k) => problemReasonLabel(k, reasons)),
        note: r.note,
        photoCount: Array.isArray(r.photo_keys) ? r.photo_keys.length : 0,
        reportedAt: r.reported_at,
        reportedBy: r.reported_by != null ? names.get(r.reported_by) ?? null : null,
        caseId: r.assr_case_id,
        caseNo: r.assr_no,
        caseStage: r.assr_case_id != null ? stages.get(r.assr_case_id) ?? null : null,
        resolution: r.resolution,
        resolvedAt: r.resolved_at,
        resolvedBy: r.resolved_by != null ? names.get(r.resolved_by) ?? null : null,
        resolutionNote: r.resolution_note,
        invoiceNumbers: r.so_doc_no ? invoices.get(r.so_doc_no) ?? [] : [],
      };
    }),
    noPhoto,
    unpressed,
    flow: { enabled: loaded.flow.settings.enabled, fromDate: loaded.flow.settings.fromDate, activeToday: loaded.flow.active },
    canSettle: maySettle(c),
  });
});

const NO_SETTLE = { error: 'forbidden', reason: 'Settling a delivery problem needs the Delivery problems permission for your position.' };

deliveryProblems.post('/:id/count-delivered', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!maySettle(c)) return c.json(NO_SETTLE, 403);
  const r = await countProblemDelivered(c.env, c.get('supabase'), {
    companyId: co.companyId, id: c.req.param('id'), byUserId: houzsId(c), houzsUser: c.get('houzsUser'),
    note: noteOf(await readBody(c)), sessionOrigin: c.get('sessionOrigin'),
  });
  if (!r.ok) return c.json({ error: r.error, reason: r.reason }, r.status);
  return c.json({
    ok: true,
    invoiceNumber: r.invoice?.ok && r.invoice.status === 'invoiced' ? r.invoice.invoiceNumber : null,
    invoiceStatus: r.invoice ? r.invoice.status : null,
  });
});

deliveryProblems.post('/:id/rescheduled', async (c) => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  if (!maySettle(c)) return c.json(NO_SETTLE, 403);
  const r = await markProblemRescheduled(c.get('supabase'), {
    companyId: co.companyId, id: c.req.param('id'), byUserId: houzsId(c), note: noteOf(await readBody(c)),
  });
  if (!r.ok) return c.json({ error: r.error, reason: r.reason }, r.status);
  return c.json({ ok: true });
});
