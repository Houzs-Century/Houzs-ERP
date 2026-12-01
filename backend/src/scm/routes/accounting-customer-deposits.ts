// ----------------------------------------------------------------------------
// Customer deposits and the order payments that took them (owner 2026-12-01:
// 我这边verify从定金转, then 用订金户口). The rule is acc/customer-deposits; these
// are the doors, registered in routes/accounting.ts (supabaseAuth, the route
// matrix), gated like the other marks Payments not matched yet makes:
//
//   GET  /accounting/customer-deposits         every deposit on the deposit
//        account, what it holds and the payments that used it
//   POST /accounting/customer-deposits/use     { jeNo, payments: [{ source, id }] }
//        — all of them take the deposit, or none with the reason
//   POST /accounting/customer-deposits/undo    { jeNo } — every payment back
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { listCustomerDeposits, undoCustomerDeposit, useCustomerDeposit } from '../../acc/customer-deposits';
import { rebankTxFor } from '../../acc/rebank-transaction';
import type { CardPaymentRef } from '../../acc/bank-card-settle';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

/** One deposit takes at most this many payments in one press — each is several writes. */
export const MAX_DEPOSIT_PAYMENTS = 20;

const gate = (c: Ctx): { ok: true; companyId: number } | { ok: false; response: Response } => {
  if (!hasHouzsPerm(c, 'scm.payment_voucher.post')) {
    return { ok: false, response: c.json({ error: "You don't have permission to use customer deposits." }, 403) };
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

export const customerDepositsList = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const got = await listCustomerDeposits(c.get('supabase'), at.companyId);
  if (!got.ok) return c.json({ error: 'load_failed', reason: got.reason }, 500);
  return c.json({ account: got.account, deposits: got.deposits });
};

export const customerDepositUse = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const body = await bodyOf(c);
  const bad = (message: string) => c.json({ error: 'bad_request', message }, 400);
  if (body.jeNo === '' || body.jeNo.length > 64) return bad('Choose the deposit.');
  const list = body.payments;
  if (!Array.isArray(list) || list.length === 0) return bad('Tick the payments this deposit paid.');
  if (list.length > MAX_DEPOSIT_PAYMENTS) return bad(`At most ${MAX_DEPOSIT_PAYMENTS} payments at a time.`);
  const payments: CardPaymentRef[] = [];
  for (const p of list) {
    const source = (p as { source?: unknown } | null)?.source;
    const id = String((p as { id?: unknown } | null)?.id ?? '').trim();
    if ((source !== 'SOPAY' && source !== 'SIPAY') || id === '' || id.length > 64) return bad('Each payment needs its source (SOPAY or SIPAY) and its id.');
    payments.push({ source, id });
  }
  const got = await useCustomerDeposit(c.get('supabase'), at.companyId, { jeNo: body.jeNo, payments, actor: userName(c), tx: rebankTxFor(c.env) });
  if (!got.ok) return c.json({ error: got.status, message: got.message }, got.httpStatus);
  return c.json({ ok: true, used: got.used, deposit: got.deposit });
};

export const customerDepositUndo = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const body = await bodyOf(c);
  if (body.jeNo === '' || body.jeNo.length > 64) return c.json({ error: 'bad_request', message: 'Choose the deposit.' }, 400);
  const got = await undoCustomerDeposit(c.get('supabase'), at.companyId, { jeNo: body.jeNo, tx: rebankTxFor(c.env) });
  if (!got.ok) return c.json({ error: got.status, message: got.message }, got.httpStatus);
  return c.json({ ok: true, undone: got.undone });
};
