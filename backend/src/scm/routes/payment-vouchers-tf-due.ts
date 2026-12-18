// ----------------------------------------------------------------------------
// The trade finance due date on a payment (owner 2026-12-17: 如果我用 Trade
// Finance 还 Supplier 的情况下，我需要做 Payment 的时候可以放 Due Date，然后它也会
// reflect 在我的 Daily Bank 那边). Typed on the new voucher (create), or set,
// changed or cleared here at any stage but cancelled: it moves no money and no
// account, so approval does not lock it, and the payments already made with
// trade finance can take theirs. Daily Bank lists each repayment still owed
// (lib/tf-due-reads.ts) and the people who make vouchers are reminded on the day
// (lib/tf-due-reminder.ts). Every change is on the voucher's trail.
//
// Beside the date, the interest and fee repaid with the principal, typed from
// the bank's notice (owner 2026-12-18: 会有手续费和利息; his pick 照银行单打).
// Only a voucher with a due date carries them; clearing the date clears both.
// ----------------------------------------------------------------------------

import { requireActiveCompanyId, scopeToCompanyId } from '../lib/companyScope';
import { assertAuditWritable, auditUnavailableBody, compactChanges, fieldChange, recordEntityAudit } from '../lib/entity-audit';
import { hasHouzsPerm } from '../lib/houzs-perms';
import { HEADER } from './payment-vouchers-list';

export type TfDueParse = { ok: true; date: string | null } | { ok: false; error: string; message: string };

const isCalendarDay = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

/** The trade finance due date a voucher may carry: empty clears it; a refund never has one; never before the voucher's own date. */
export function parseTfDueDate(raw: unknown, purpose: string | null, voucherDate: string | null): TfDueParse {
  const s = typeof raw === 'string' ? raw.trim() : raw == null ? '' : String(raw);
  if (s === '') return { ok: true, date: null };
  if (!isCalendarDay(s)) return { ok: false, error: 'tf_due_invalid', message: 'Type the trade finance due date as a date, e.g. 2027-01-13.' };
  if (String(purpose ?? '').toUpperCase() === 'CUSTOMER_REFUND') {
    return { ok: false, error: 'tf_due_refund', message: 'A customer refund is not paid with trade finance, so it has no trade finance due date.' };
  }
  if (voucherDate && s < voucherDate.slice(0, 10)) {
    return { ok: false, error: 'tf_due_before_voucher', message: `The trade finance due date ${s} is before the voucher date ${voucherDate.slice(0, 10)}. The bank is repaid after the payment.` };
  }
  return { ok: true, date: s };
}

export type TfExtraParse = { ok: true; interestSen: number | null; feeSen: number | null } | { ok: false; error: string; message: string };

const extraSen = (raw: unknown): number | null | 'bad' => {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : 'bad';
};

/**
 * The interest and fee repaid with a trade finance payment's principal, in MYR sen as
 * on the bank's notice: empty = not typed; a whole number of sen, zero or more; only
 * beside a due date (`dueDate` is the date the voucher will carry).
 */
export function parseTfExtras(interestRaw: unknown, feeRaw: unknown, dueDate: string | null): TfExtraParse {
  const interestSen = extraSen(interestRaw);
  const feeSen = extraSen(feeRaw);
  if (interestSen === 'bad' || feeSen === 'bad') {
    return { ok: false, error: 'tf_extra_invalid', message: 'Type the trade finance interest and fee as amounts of zero or more, e.g. 652.85.' };
  }
  if (dueDate === null && (interestSen !== null || feeSen !== null)) {
    return { ok: false, error: 'tf_extra_without_due', message: 'Type the trade finance due date first: interest and fee are repaid with the principal on that day.' };
  }
  return { ok: true, interestSen, feeSen };
}

const senOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

/* eslint-disable @typescript-eslint/no-explicit-any -- Hono context and PostgREST client, untyped in this router family */
/** PATCH /payment-vouchers/:id/tf-due { tfDueDate: 'YYYY-MM-DD' | null, tfInterestSen?: number | null, tfFeeSen?: number | null }: an amount left out keeps its value. */
export const setPaymentVoucherTfDueHandler = async (c: any) => {
  if (!hasHouzsPerm(c, 'scm.payment_voucher.write')) {
    return c.json({ error: "You don't have permission to do that." }, 403);
  }
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  let body: Record<string, unknown>;
  try { body = (await c.req.json()) as Record<string, unknown>; } catch { return c.json({ error: 'invalid_json' }, 400); }
  if (!('tfDueDate' in body)) return c.json({ error: 'tf_due_required', message: 'Send tfDueDate: a date, or null to clear it.' }, 400);
  const sb = c.get('supabase');
  const id = c.req.param('id');

  const { data: cur, error: curErr } = await scopeToCompanyId(
    sb.from('payment_vouchers').select(HEADER).eq('id', id), co.companyId,
  ).maybeSingle();
  if (curErr) return c.json({ error: 'load_failed', reason: curErr.message }, 500);
  if (!cur) return c.json({ error: 'not_found' }, 404);
  const before = cur as Record<string, unknown>;
  if (before.status === 'CANCELLED') {
    return c.json({ error: 'cancelled', message: 'This voucher is cancelled: it paid nothing, so there is no trade finance to repay.' }, 409);
  }
  const parsed = parseTfDueDate(body.tfDueDate, (before.purpose as string | null) ?? null, (before.voucher_date as string | null) ?? null);
  if (!parsed.ok) return c.json({ error: parsed.error, message: parsed.message }, 400);
  const was = { date: (before.tf_due_date as string | null) ?? null, interestSen: senOrNull(before.tf_interest_sen), feeSen: senOrNull(before.tf_fee_sen) };
  const extras = parseTfExtras(
    'tfInterestSen' in body ? body.tfInterestSen : parsed.date === null ? null : was.interestSen,
    'tfFeeSen' in body ? body.tfFeeSen : parsed.date === null ? null : was.feeSen,
    parsed.date,
  );
  if (!extras.ok) return c.json({ error: extras.error, message: extras.message }, 400);
  const next = { date: parsed.date, interestSen: extras.interestSen, feeSen: extras.feeSen };
  if (was.date === next.date && was.interestSen === next.interestSen && was.feeSen === next.feeSen) return c.json({ paymentVoucher: cur });

  const pf = await assertAuditWritable(sb, { entityType: 'PAYMENT_VOUCHER', entityId: id, action: 'UPDATE', companyId: co.companyId });
  if (!pf.ok) return c.json(auditUnavailableBody(), 409);

  const { data: saved, error: saveErr } = await scopeToCompanyId(sb.from('payment_vouchers')
    .update({ tf_due_date: next.date, tf_interest_sen: next.interestSen, tf_fee_sen: next.feeSen, updated_at: new Date().toISOString() })
    .eq('id', id).neq('status', 'CANCELLED'), co.companyId).select(HEADER).maybeSingle();
  if (saveErr) return c.json({ error: 'save_failed', reason: saveErr.message }, 500);
  if (!saved) return c.json({ error: 'voucher_moved', message: 'This voucher changed a moment ago. Open it again.' }, 409);

  await recordEntityAudit(sb, {
    entityType: 'PAYMENT_VOUCHER', entityId: id, entityDocNo: (before.pv_number as string | null) ?? null,
    action: 'UPDATE', actor: c.get('houzsUser'), companyId: co.companyId,
    statusSnapshot: (before.status as string | null) ?? null,
    fieldChanges: compactChanges([
      fieldChange('tfDueDate', was.date, next.date),
      fieldChange('tfInterestSen', was.interestSen, next.interestSen),
      fieldChange('tfFeeSen', was.feeSen, next.feeSen),
    ]),
  });
  return c.json({ paymentVoucher: saved });
};
