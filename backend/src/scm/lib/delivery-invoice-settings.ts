// The per-company switch for the delivery-to-invoice flow
// (scm.acc_company_settings.delivery_invoice_flow_enabled / _from). Off until
// the owner picks the day (「到时候我确定几时启动才启动」). The start day can
// never be set in the past: deliveries before it, and orders already
// delivered without an invoice, are left alone (「以前还没开 sales invoice 的，
// 先不理吧」).

import type { DeliveryInvoiceFlowSettings } from './delivery-invoice-flow';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout scm/lib */
type Db = any;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayOf = (v: unknown): string | null => (typeof v === 'string' && DAY_RE.test(v.slice(0, 10)) ? v.slice(0, 10) : null);

export async function loadDeliveryInvoiceFlow(sb: Db, companyId: number):
  Promise<{ ok: true; settings: DeliveryInvoiceFlowSettings } | { ok: false; reason: string }> {
  const { data, error } = await sb.from('acc_company_settings')
    .select('delivery_invoice_flow_enabled, delivery_invoice_flow_from')
    .eq('company_id', companyId)
    .maybeSingle();
  if (error) return { ok: false, reason: error.message };
  const row = data as { delivery_invoice_flow_enabled?: boolean | null; delivery_invoice_flow_from?: string | null } | null;
  return { ok: true, settings: { enabled: row?.delivery_invoice_flow_enabled === true, fromDate: dayOf(row?.delivery_invoice_flow_from) } };
}

/** The companies whose switch is on and whose start day has come by `today`,
 *  for the daily runs. */
export async function companiesWithFlowOn(sb: Db, today: string): Promise<Array<{ companyId: number; fromDate: string }>> {
  const { data, error } = await sb.from('acc_company_settings')
    .select('company_id, delivery_invoice_flow_enabled, delivery_invoice_flow_from')
    .eq('delivery_invoice_flow_enabled', true);
  if (error) throw new Error(error.message);
  const out: Array<{ companyId: number; fromDate: string }> = [];
  for (const row of (data ?? []) as Array<{ company_id: number; delivery_invoice_flow_from?: string | null }>) {
    const from = dayOf(row.delivery_invoice_flow_from);
    if (from !== null && from <= today) out.push({ companyId: Number(row.company_id), fromDate: from });
  }
  return out;
}

/** Check a requested change. Switching on needs a start day that is today or
 *  later; a start day already reached cannot be moved (deliveries since then
 *  already follow it). Switching off is always allowed and keeps the day. */
export function planFlowSettingsChange(
  current: DeliveryInvoiceFlowSettings,
  body: unknown,
  today: string,
): { ok: true; settings: DeliveryInvoiceFlowSettings } | { ok: false; reason: string } {
  const b = (body && typeof body === 'object' ? body : {}) as { enabled?: unknown; fromDate?: unknown };
  if (typeof b.enabled !== 'boolean') return { ok: false, reason: 'Say whether the flow is on or off.' };
  if (!b.enabled) return { ok: true, settings: { enabled: false, fromDate: current.fromDate } };
  const fromDate = dayOf(b.fromDate);
  if (!fromDate) return { ok: false, reason: 'Pick the day the flow starts.' };
  const started = current.enabled && current.fromDate !== null && current.fromDate <= today;
  if (started && fromDate !== current.fromDate) {
    return { ok: false, reason: `The flow has run since ${current.fromDate}; that day cannot be moved. Switch it off first.` };
  }
  if (!started && fromDate < today) return { ok: false, reason: 'The start day cannot be in the past.' };
  return { ok: true, settings: { enabled: true, fromDate } };
}

export async function saveDeliveryInvoiceFlow(sb: Db, companyId: number, settings: DeliveryInvoiceFlowSettings, actor: string | null):
  Promise<{ ok: true } | { ok: false; reason: string }> {
  const { error } = await sb.from('acc_company_settings').upsert({
    company_id: companyId,
    delivery_invoice_flow_enabled: settings.enabled,
    delivery_invoice_flow_from: settings.fromDate,
    updated_at: new Date().toISOString(),
    updated_by: actor,
  }, { onConflict: 'company_id' });
  if (error) return { ok: false, reason: error.message };
  return { ok: true };
}
