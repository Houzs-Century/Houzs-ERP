// ----------------------------------------------------------------------------
// Cash vouchers and the cash payments each banked (owner 2026-11-30: 要，做这个
// 功能). The rule is acc/cash-voucher-links; these are the doors, registered in
// routes/accounting.ts (supabaseAuth, the route matrix), gated like the other
// marks Payments not matched yet makes:
//
//   GET  /accounting/cash-vouchers          every voucher that moved cash into a
//        bank, what it banked and the payments linked to it
//   POST /accounting/cash-vouchers/link     { jeNo, payments: [{ source, id }] } —
//        all linked, or none with the reason
//   POST /accounting/cash-vouchers/unlink   { jeNo } — every payment let go
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { linkCashVoucher, listCashVouchers, unlinkCashVoucher } from '../../acc/cash-voucher-links';
import type { CardPaymentRef } from '../../acc/bank-card-settle';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

/** One voucher links at most this many payments in one press. */
export const MAX_VOUCHER_PAYMENTS = 200;

const gate = (c: Ctx): { ok: true; companyId: number } | { ok: false; response: Response } => {
  if (!hasHouzsPerm(c, 'scm.payment_voucher.post')) {
    return { ok: false, response: c.json({ error: "You don't have permission to link cash vouchers." }, 403) };
  }
  const co = requireActiveCompanyId(c);
  if (!co.ok) return { ok: false, response: c.json(co.refusal, 409) };
  return { ok: true, companyId: co.companyId };
};

async function bodyOf(c: Ctx): Promise<{ jeNo: string; payments: unknown }> {
  let body: unknown;
  try { body = await c.req.json(); } catch { body = null; }
  const b = (body ?? {}) as { jeNo?: unknown; payments?: unknown };
  return { jeNo: String(b.jeNo ?? '').trim(), payments: b.payments };
}

const userName = (c: Ctx): string | null => (c.get('houzsUser') as { name?: string } | undefined)?.name ?? null;

export const cashVouchersList = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const got = await listCashVouchers(c.get('supabase'), at.companyId);
  if (!got.ok) return c.json({ error: 'load_failed', reason: got.reason }, 500);
  return c.json({ vouchers: got.vouchers });
};

export const cashVoucherLink = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const body = await bodyOf(c);
  const bad = (message: string) => c.json({ error: 'bad_request', message }, 400);
  if (body.jeNo === '' || body.jeNo.length > 64) return bad('Choose the voucher.');
  const list = body.payments;
  if (!Array.isArray(list) || list.length === 0) return bad('Tick the cash payments this voucher banked.');
  if (list.length > MAX_VOUCHER_PAYMENTS) return bad(`At most ${MAX_VOUCHER_PAYMENTS} payments at a time.`);
  const payments: CardPaymentRef[] = [];
  for (const p of list) {
    const source = (p as { source?: unknown } | null)?.source;
    const id = String((p as { id?: unknown } | null)?.id ?? '').trim();
    if ((source !== 'SOPAY' && source !== 'SIPAY') || id === '' || id.length > 64) return bad('Each payment needs its source (SOPAY or SIPAY) and its id.');
    payments.push({ source, id });
  }
  const got = await linkCashVoucher(c.get('supabase'), at.companyId, { jeNo: body.jeNo, payments, actor: userName(c) });
  if (!got.ok) return c.json({ error: got.status, message: got.message }, got.httpStatus);
  return c.json({ ok: true, linked: got.linked, voucher: got.voucher });
};

export const cashVoucherUnlink = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const body = await bodyOf(c);
  if (body.jeNo === '' || body.jeNo.length > 64) return c.json({ error: 'bad_request', message: 'Choose the voucher.' }, 400);
  const got = await unlinkCashVoucher(c.get('supabase'), at.companyId, body.jeNo);
  if (!got.ok) return c.json({ error: got.status, message: got.message }, got.httpStatus);
  return c.json({ ok: true, undone: got.undone });
};
