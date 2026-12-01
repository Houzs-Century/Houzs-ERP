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
//   PUT  /accounting/roles/CUSTOMER_DEPOSITS   { accountCode } — which account
//        holds them (owner 2026-12-01: 这个户口我能改吗？400是supplier code): a
//        liability the documents do not keep, changed only while the old one
//        holds nothing, so no deposit is left behind on it
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { depositAccountHolds, listCustomerDeposits, undoCustomerDeposit, useCustomerDeposit } from '../../acc/customer-deposits';
import { CONTROL_ROLES, resolveRoles } from '../../acc/rules';
import { isControlSpecial } from './accounting-chart';
import { fmtSen } from '../shared/format';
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

export const customerDepositAccountPut = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const { companyId } = at;
  let body: unknown;
  try { body = await c.req.json(); } catch { body = null; }
  const code = String((body as { accountCode?: unknown } | null)?.accountCode ?? '').trim();
  if (code === '' || code.length > 32) return c.json({ error: 'account_required', message: 'Choose the account.' }, 400);
  const sb = c.get('supabase');
  const roles = await resolveRoles(sb, companyId);
  const current = roles.CUSTOMER_DEPOSITS;
  if (code === current) return c.json({ ok: true, accountCode: code });
  const refuse = (error: string, message: string, status: 404 | 409 = 409) => c.json({ error, message }, status);

  const [acctRes, childRes] = await Promise.all([
    sb.from('accounts').select('account_code, account_name, account_type, is_active, acc_money, special_type')
      .eq('company_id', companyId).eq('account_code', code).maybeSingle(),
    sb.from('accounts').select('account_code').eq('company_id', companyId).eq('parent_code', code).limit(1),
  ]);
  if (acctRes.error) return c.json({ error: 'load_failed', reason: acctRes.error.message }, 500);
  if (childRes.error) return c.json({ error: 'load_failed', reason: childRes.error.message }, 500);
  const a = acctRes.data as { account_name: string; account_type: string; is_active: boolean; acc_money: boolean | null; special_type: string | null } | null;
  if (!a) return refuse('no_such_account', `${code} is not in this company's chart.`, 404);
  const named = `${code} ${a.account_name}`;
  if (!a.is_active) return refuse('account_inactive', `${named} is inactive.`);
  if (String(a.account_type) !== 'LIABILITY' || a.acc_money === true) {
    return refuse('not_a_liability', `${named} is not a liability — a customer's money before the order is owed back until the order takes it.`);
  }
  if (CONTROL_ROLES.some((role) => roles[role] === code) || isControlSpecial(a.special_type)) {
    return refuse('control_account', `${named} is a control account — its documents keep it, not deposits.`);
  }
  if (Array.isArray(childRes.data) && childRes.data.length > 0) return refuse('parent_account', `${named} has accounts under it — choose one of those.`);

  const held = await depositAccountHolds(sb, companyId, current);
  if (!held.ok) return c.json({ error: 'load_failed', reason: held.reason }, 500);
  if (held.sen !== 0) {
    return refuse('deposits_held', `${current} still holds ${fmtSen(held.sen)} of deposits — use them or move them before changing the account.`);
  }
  const { error } = await sb.from('acc_account_roles')
    .upsert({ company_id: companyId, role: 'CUSTOMER_DEPOSITS', account_code: code }, { onConflict: 'company_id,role' });
  if (error) return c.json({ error: 'save_failed', reason: error.message }, 500);
  return c.json({ ok: true, accountCode: code });
};
