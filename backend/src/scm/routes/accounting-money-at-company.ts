// ----------------------------------------------------------------------------
// Money another company holds — a 2990 customer's transfer into Houzs's bank, a
// swipe on Houzs's terminal (owner 2026-11-30: 我到时要自动tally, then 好，照这样
// 做). The rules are acc/money-at-company; these are the doors, registered in
// routes/accounting.ts, gated like Payments not matched yet, whose page marks
// and lists them:
//
//   GET  /accounting/money-at-company        every marked payment, and where
//        each link account stands
//   POST /accounting/money-at-company        { otherCompanyId, payments:
//        [{ source, id }] } — mark them; the ones the rules refuse come back
//        with their reason
//   POST /accounting/money-at-company/undo   { payments: [...] } — put back
//   POST /accounting/money-at-company/charges { payments: [...] } — look for
//        the swipe of each marked card payment whose charges are not known
//        yet, on the other company's reports, and book what it kept
// ----------------------------------------------------------------------------

import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { requireActiveCompanyId } from '../lib/companyScope';
import { findMoneyAtCharges, listMoneyAt, markMoneyAt, undoMoneyAt, type MoneyAtRef } from '../../acc/money-at-company';
import { rebankTxFor } from '../../acc/rebank-transaction';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

/** A press marks or puts back at most this many at once: each one is several writes. */
export const MAX_MONEY_AT_PER_PRESS = 25;

const gate = (c: Ctx): { ok: true; companyId: number } | { ok: false; response: Response } => {
  if (!hasHouzsPerm(c, 'scm.payment_voucher.post')) {
    return { ok: false, response: c.json({ error: "You don't have permission to say where a payment's money is." }, 403) };
  }
  const co = requireActiveCompanyId(c);
  if (!co.ok) return { ok: false, response: c.json(co.refusal, 409) };
  return { ok: true, companyId: co.companyId };
};

async function bodyOf(c: Ctx): Promise<{ ok: true; refs: MoneyAtRef[]; otherCompanyId: number | null } | { ok: false; response: Response }> {
  let body: unknown;
  try { body = await c.req.json(); } catch { body = null; }
  const b = (body ?? {}) as { payments?: unknown; otherCompanyId?: unknown };
  const bad = (message: string) => ({ ok: false as const, response: c.json({ error: 'bad_payments', message }, 400) });
  if (!Array.isArray(b.payments) || b.payments.length === 0) return bad('Choose at least one payment.');
  if (b.payments.length > MAX_MONEY_AT_PER_PRESS) return bad(`At most ${MAX_MONEY_AT_PER_PRESS} payments at a time.`);
  const refs: MoneyAtRef[] = [];
  for (const p of b.payments) {
    const source = (p as { source?: unknown } | null)?.source;
    const id = String((p as { id?: unknown } | null)?.id ?? '').trim();
    if ((source !== 'SOPAY' && source !== 'SIPAY') || id === '' || id.length > 64) return bad('Each payment needs its source (SOPAY or SIPAY) and its id.');
    refs.push({ source, id });
  }
  const other = Number(b.otherCompanyId);
  return { ok: true, refs, otherCompanyId: Number.isInteger(other) && other > 0 ? other : null };
}

const userName = (c: Ctx): string | null => (c.get('houzsUser') as { name?: string } | undefined)?.name ?? null;

export const moneyAtList = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const got = await listMoneyAt(c.get('supabase'), at.companyId);
  if (!got.ok) return c.json({ error: 'load_failed', reason: got.reason }, 500);
  return c.json({ self: got.self, rows: got.rows, holders: got.holders });
};

export const moneyAtMark = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const body = await bodyOf(c);
  if (!body.ok) return body.response;
  if (body.otherCompanyId === null) return c.json({ error: 'bad_company', message: 'Say which company holds the money.' }, 400);
  const got = await markMoneyAt(c.get('supabase'), at.companyId, {
    refs: body.refs, otherCompanyId: body.otherCompanyId, actor: userName(c), tx: rebankTxFor(c.env),
  });
  if (!got.ok) return c.json({ error: got.status === 409 ? 'no_link' : 'save_failed', message: got.reason }, got.status === 409 ? 409 : 500);
  return c.json({ ok: true, holder: got.holder, accountCode: got.accountCode, marked: got.marked, refused: got.refused });
};

export const moneyAtUndo = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const body = await bodyOf(c);
  if (!body.ok) return body.response;
  const got = await undoMoneyAt(c.get('supabase'), at.companyId, body.refs, rebankTxFor(c.env));
  if (!got.ok) return c.json({ error: 'save_failed', reason: got.reason }, 500);
  return c.json({ ok: true, undone: got.undone, refused: got.refused });
};

export const moneyAtCharges = async (c: Ctx): Promise<Response> => {
  const at = gate(c);
  if (!at.ok) return at.response;
  const body = await bodyOf(c);
  if (!body.ok) return body.response;
  const got = await findMoneyAtCharges(c.get('supabase'), at.companyId, body.refs);
  if (!got.ok) return c.json({ error: 'save_failed', reason: got.reason }, 500);
  return c.json({ ok: true, found: got.found, missing: got.missing });
};
