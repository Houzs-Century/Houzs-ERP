
import { fmtDate, fmtSen } from '../scm/shared/format';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Env } from '../types';
import { getSupabaseService, isSupabaseConfigured } from '../db/supabase';
import { requirePermission } from '../middleware/auth';
import { loadPaymentOptions, snapPaymentOption } from '../scm/lib/payment-vocab';
import { mapConnectMethod, rmToSen, isSupportedCurrency, classifySoMatch, connectOnlineType, type SoMatchRow } from '../scm/lib/connect-payment-map';
import { findKeyedPayment } from '../scm/lib/connect-payment-keyed';
import { recordSoPaymentRow } from '../scm/lib/so-payment-row';
import { checkPaymentSlipDate } from '../scm/shared/payment-slip-date';
import { todayMyt } from '../scm/lib/my-time';
import { buildSlipKey } from '../scm/lib/r2';
import { namesOf } from '../scm/routes/accounting-connect-payments';
import { slipBindings } from '../scm/lib/slip';
import { ALLOWED_SLIP_MIMES } from '../scm/shared/schemas/slip.schema';

const app = new Hono<{ Bindings: Env }>();

app.use('*', requirePermission('*'));

const MAX_SLIP_BYTES = 20 * 1024 * 1024;
const ABANDONED_AFTER_MS = 10 * 60_000;

const pushSchema = z.object({
  connect_payment_id: z.string().trim().min(1).max(200),
  erp_company_id:     z.number().int().positive(),
  customer_phone:     z.string().trim().max(60).optional().nullable(),
  customer_name:      z.string().trim().max(200).optional().nullable(),
  order_ref:          z.string().trim().min(1).max(64),
  amount:             z.number().positive(),
  currency:           z.string().trim().max(10).optional().nullable(),
  method:             z.string().trim().min(1).max(40),
  bank:               z.string().trim().max(120).optional().nullable(),
  online_type:        z.string().trim().max(120).optional().nullable(),
  installment_months: z.number().int().min(0).max(60).optional().nullable(),
  approval_code:      z.string().trim().max(120).optional().nullable(),
  reference:          z.string().trim().max(200).optional().nullable(),
  paid_at:            z.string().trim().min(1).max(32),
  slip_base64:        z.string().min(1),
  slip_mime:          z.enum(ALLOWED_SLIP_MIMES),
});
type Push = z.infer<typeof pushSchema>;

type PushRow = {
  status: 'processing' | 'recorded' | 'needs_manual' | 'failed';
  so_doc_no: string | null;
  erp_payment_id: string | null;
  error: string | null;
};

function decodeSlip(b64: string): Uint8Array | null {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  let binary: string;
  try { binary = atob(clean.trim()); } catch { return null; }
  if (binary.length > MAX_SLIP_BYTES) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

app.post('/', async (c) => {
  if (!isSupabaseConfigured(c.env)) {
    return c.json({ ok: false, error: 'not_configured', reason: 'Supabase is not configured' }, 503);
  }

  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: 'invalid_json' }, 400); }
  const parsed = pushSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ ok: false, error: 'invalid_body', issues: parsed.error.issues }, 400);
  }
  const p: Push = parsed.data;

  const methodCode = mapConnectMethod(p.method);
  if (!methodCode) {
    return c.json({ ok: false, error: 'unknown_method', reason: `method must be Card, Online or Cash (got "${p.method}")` }, 400);
  }
  if (!isSupportedCurrency(p.currency)) {
    return c.json({ ok: false, error: 'unsupported_currency', reason: `only MYR is booked (got "${p.currency}")` }, 400);
  }
  const amountSen = rmToSen(p.amount);
  if (amountSen == null || amountSen <= 0) {
    return c.json({ ok: false, error: 'bad_amount', reason: 'amount must be a positive RM value' }, 400);
  }
  const slipBytes = decodeSlip(p.slip_base64);
  if (!slipBytes) {
    return c.json({ ok: false, error: 'bad_slip', reason: 'slip_base64 is not valid base64, or the slip exceeds 20MB' }, 400);
  }

  const sb = getSupabaseService(c.env);

  const replay = (row: PushRow) => {
    if (row.status === 'recorded') {
      return c.json({ ok: true, status: 'recorded', erp_payment_ref: row.erp_payment_id, so_no: row.so_doc_no, idempotent: true }, 200);
    }
    if (row.status === 'needs_manual') {
      return c.json({ ok: true, status: 'needs_manual', erp_payment_ref: null, so_no: null, reason: row.error ?? 'queued for manual linking', idempotent: true }, 202);
    }
    return c.json({ ok: false, status: 'processing', error: 'processing', reason: 'a push with this connect_payment_id is being processed' }, 409);
  };

  const { data: existing, error: exErr } = await sb
    .from('connect_payment_pushes')
    .select('status, so_doc_no, erp_payment_id, error, updated_at')
    .eq('connect_payment_id', p.connect_payment_id)
    .maybeSingle();
  if (exErr) return c.json({ ok: false, error: 'lookup_failed', reason: exErr.message }, 502);

  const abandonedBefore = new Date(Date.now() - ABANDONED_AFTER_MS).toISOString();
  const abandoned = existing?.status === 'processing' && Date.parse(existing.updated_at) < Date.parse(abandonedBefore);
  if (existing && existing.status !== 'failed' && !abandoned) {
    return replay(existing as PushRow);
  }

  const { slip_base64: _omitBytes, ...payloadMeta } = p;
  if (!existing) {
    const { error: insErr } = await sb.from('connect_payment_pushes').insert({
      connect_payment_id: p.connect_payment_id,
      company_id:         p.erp_company_id,
      status:             'processing',
      order_ref:          p.order_ref,
      customer_phone:     p.customer_phone ?? null,
      customer_name:      p.customer_name ?? null,
      amount_sen:         amountSen,
      currency:           p.currency ?? null,
      method:             p.method,
      bank:               p.bank ?? null,
      online_type:        p.online_type ?? null,
      installment_months: p.installment_months ?? null,
      approval_code:      p.approval_code ?? null,
      reference:          p.reference ?? null,
      paid_at:            p.paid_at,
      payload:            payloadMeta,
    });
    if (insErr) {
      const { data: raced, error: racedErr } = await sb
        .from('connect_payment_pushes')
        .select('status, so_doc_no, erp_payment_id, error')
        .eq('connect_payment_id', p.connect_payment_id)
        .maybeSingle();
      if (racedErr) return c.json({ ok: false, error: 'lookup_failed', reason: racedErr.message }, 502);
      if (raced && (raced as PushRow).status !== 'failed') return replay(raced as PushRow);
      return c.json({ ok: false, error: 'insert_failed', reason: insErr.message }, 502);
    }
  } else {
    const claim = sb.from('connect_payment_pushes')
      .update({ status: 'processing', error: null, updated_at: new Date().toISOString() })
      .eq('connect_payment_id', p.connect_payment_id).eq('status', existing.status);
    const { data: claimed, error: claimErr } = await (abandoned ? claim.lt('updated_at', abandonedBefore) : claim).select('connect_payment_id');
    if (claimErr) return c.json({ ok: false, error: 'claim_failed', reason: claimErr.message }, 502);
    if (claimed.length === 0) return replay({ status: 'processing', so_doc_no: null, erp_payment_id: null, error: null });
  }

  const settle = async (
    status: 'recorded' | 'needs_manual' | 'failed',
    extra: { soNo?: string | null; erpPaymentId?: string | null; slipKey?: string | null; reason?: string | null },
  ) => {
    const { error: upErr } = await sb.from('connect_payment_pushes').update({
      status,
      ...(extra.soNo !== undefined ? { so_doc_no: extra.soNo } : {}),
      ...(extra.erpPaymentId !== undefined ? { erp_payment_id: extra.erpPaymentId } : {}),
      ...(extra.slipKey !== undefined ? { slip_key: extra.slipKey } : {}),
      ...(extra.reason !== undefined ? { error: extra.reason } : {}),
      updated_at: new Date().toISOString(),
    }).eq('connect_payment_id', p.connect_payment_id);
    if (upErr) {
      // eslint-disable-next-line no-console
      console.error('[connect-payments] push-ledger update failed:', p.connect_payment_id, status, upErr.message);
    }
    if (status === 'recorded') {
      return c.json({ ok: true, status, erp_payment_ref: extra.erpPaymentId ?? null, so_no: extra.soNo ?? null, ...(extra.reason ? { reason: extra.reason } : {}) }, 200);
    }
    if (status === 'needs_manual') {
      return c.json({ ok: true, status, erp_payment_ref: null, so_no: null, reason: extra.reason ?? null }, 202);
    }
    return c.json({ ok: false, status, error: 'record_failed', reason: extra.reason ?? null }, 502);
  };

  let bindings;
  try { bindings = slipBindings(c.env); }
  catch { return settle('failed', { reason: 'R2 SLIPS binding not configured' }); }
  const slipKey = buildSlipKey(crypto.randomUUID(), p.slip_mime);
  try {
    await bindings.bucket.put(slipKey, slipBytes, { httpMetadata: { contentType: p.slip_mime } });
  } catch (e) {
    return settle('failed', { reason: `slip store failed: ${(e as Error).message}` });
  }

  const sel = 'doc_no, linked_ac_docno';
  const [byDocRes, byLinkedRes] = await Promise.all([
    sb.from('mfg_sales_orders').select(sel).eq('company_id', p.erp_company_id).eq('doc_no', p.order_ref).limit(5),
    sb.from('mfg_sales_orders').select(sel).eq('company_id', p.erp_company_id).eq('linked_ac_docno', p.order_ref).limit(5),
  ]);
  if (byDocRes.error) return settle('failed', { slipKey, reason: `SO lookup failed: ${byDocRes.error.message}` });
  if (byLinkedRes.error) return settle('failed', { slipKey, reason: `SO lookup failed: ${byLinkedRes.error.message}` });
  const seen = new Set<string>();
  const hits: SoMatchRow[] = [];
  for (const r of [...byDocRes.data, ...byLinkedRes.data] as SoMatchRow[]) {
    if (!seen.has(r.doc_no)) { seen.add(r.doc_no); hits.push(r); }
  }
  const match = classifySoMatch(hits, p.order_ref);
  if (!match.ok) return settle('needs_manual', { slipKey, reason: match.reason });

  const keyedRead = await findKeyedPayment(sb, {
    connectPaymentId: p.connect_payment_id, companyId: p.erp_company_id, docNo: match.docNo, amountSen,
    paidAt: p.paid_at, codes: [p.reference, p.approval_code],
  });
  if (!keyedRead.ok) return settle('failed', { slipKey, reason: `payment lookup failed: ${keyedRead.error}` });
  const keyed = keyedRead.verdict;
  if (keyed.kind === 'same') {
    return settle('recorded', { soNo: match.docNo, erpPaymentId: keyed.id, slipKey, reason: 'This payment is already on the order, so it was not added again.' });
  }
  if (keyed.kind === 'maybe') {
    const { so_doc_no: onOrder, amount_sen: sen, paid_at: on } = keyed.row;
    return settle('needs_manual', {
      soNo: match.docNo, slipKey,
      reason: `${onOrder} already has a payment of ${fmtSen(sen)} dated ${fmtDate(on)} that looks like this one. If this is another payment, key it in by hand.`,
    });
  }

  let merchantProvider: string | null = null;
  let onlineType: string | null = null;
  let paidAs: string | null = null;
  if (methodCode === 'merchant' || methodCode === 'transfer') {
    const { options, error: vocabErr } = await loadPaymentOptions(sb, p.erp_company_id);
    if (vocabErr) return settle('failed', { slipKey, reason: `payment vocabulary read failed: ${vocabErr.message}` });
    if (methodCode === 'merchant') {
      merchantProvider = snapPaymentOption(options.payment_merchant, p.bank);
      if (!merchantProvider) {
        return settle('needs_manual', { soNo: match.docNo, slipKey, reason: `The bank ${p.bank ? `"${p.bank}" ` : ''}is not in this company's list of card banks.` });
      }
    } else {
      const online = connectOnlineType((v) => snapPaymentOption(options.online_type, v), p.online_type);
      onlineType = online.value;
      paidAs = online.paidAs;
      if (!onlineType) {
        return settle('needs_manual', { soNo: match.docNo, slipKey, reason: `The online payment type ${p.online_type ? `"${p.online_type}" ` : ''}is not in this company's list.` });
      }
    }
  }

  const dateVerdict = checkPaymentSlipDate(p.paid_at, todayMyt());
  if (!dateVerdict.ok) return settle('needs_manual', { soNo: match.docNo, slipKey, reason: dateVerdict.reason });

  const { payment, errorMessage } = await recordSoPaymentRow(sb, {
    connect:           c.env,
    docNo:             match.docNo,
    paidAt:            p.paid_at,
    method:            methodCode,
    merchantProvider,
    installmentMonths: methodCode === 'merchant' ? (p.installment_months ?? null) : null,
    onlineType,
    approvalCode:      p.approval_code ?? null,
    amountSen,
    slipKey,
    collectedBy:       null,
    note:              `Recorded from Houzs Connect (connect_payment_id=${p.connect_payment_id}${p.reference ? `; ref ${p.reference}` : ''}${paidAs ? `; paid by ${paidAs}` : ''})`,
    createdBy:         null,
    actorName:         'Houzs Connect',
    auditSource:       'connect',
    auditNote:         `Payment pushed from Houzs Connect; order_ref ${p.order_ref}`,
  });
  if (errorMessage) return settle('failed', { slipKey, reason: errorMessage });

  const erpPaymentId = String((payment as { id?: unknown } | null)?.id ?? '') || null;
  return settle('recorded', { soNo: match.docNo, erpPaymentId, slipKey });
});

const marksSchema = z.object({ ids: z.array(z.string().trim().min(1).max(200)).min(1).max(100) });

app.post('/marks', async (c) => {
  if (!isSupabaseConfigured(c.env)) return c.json({ ok: false, error: 'not_configured' }, 503);
  let body: unknown;
  try { body = await c.req.json(); } catch { return c.json({ ok: false, error: 'invalid_json' }, 400); }
  const parsed = marksSchema.safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: 'invalid_body' }, 400);
  // company-scope: Houzs Connect asks about payments it sent itself, by its own ids, for every company.
  const { data, error } = await getSupabaseService(c.env).from('connect_payment_pushes')
    .select('connect_payment_id, entered_at, entered_by')
    .eq('status', 'needs_manual').in('connect_payment_id', parsed.data.ids);
  if (error) return c.json({ ok: false, error: 'lookup_failed', reason: error.message }, 502);
  const rows = data as Array<{ connect_payment_id: string; entered_at: string | null; entered_by: number | null }>;
  let names: Map<number, string>;
  try { names = await namesOf(c.env, rows.map((r) => r.entered_by)); } catch (e) {
    return c.json({ ok: false, error: 'lookup_failed', reason: e instanceof Error ? e.message : String(e) }, 502);
  }
  return c.json({
    ok: true,
    items: rows.map((r) => ({
      id: r.connect_payment_id, entered: r.entered_at !== null, at: r.entered_at,
      by: r.entered_at === null ? null : names.get(Number(r.entered_by)) ?? null,
    })),
  });
});

export default app;
