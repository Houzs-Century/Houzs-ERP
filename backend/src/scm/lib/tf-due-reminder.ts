import { tfDuesToRepayNow, type OpenTfDue } from '../../acc/tf-due';
import { usersHoldingPermission } from '../../services/permissionHolders';
import { postPersonalNotice } from '../../services/personalNotice';
import type { Env } from '../../types';
import { fmtDate, fmtSen } from '../shared/format';
import { loadOpenTfDues, type TfDueClient } from './tf-due-reads';

/** The bell's link tag for this reminder: `tf_due:<companyId>` opens a new payment voucher in that company (frontend systemNoticeLink). */
export const TF_DUE_SOURCE = 'tf_due';

/** Who is reminded: whoever may make a payment voucher in the company, by role (the wildcard roles are left out, as for every automatic notice). */
export const TF_DUE_REMIND_KEY = 'scm.payment_voucher.create';

const LISTED = 12;

const typedSen = (sen: number | null): string => (sen === null ? 'not typed' : fmtSen(sen));

/** One repayment's amount: what the bank takes, then its three parts (owner 2026-12-18: 会有手续费和利息). */
export const tfRepayParts = (d: OpenTfDue): string =>
  `${fmtSen(d.repaySen)} (principal ${fmtSen(d.amountSen)}, interest ${typedSen(d.interestSen)}, fee ${typedSen(d.feeSen)})`;

/** What the reminder says: one note per company listing the repayments due today and those overdue, each with principal, interest and fee. */
export function tfDueNotice(companyId: number, dues: OpenTfDue[]): { title: string; body: string; source: string } {
  const dueToday = dues.filter((d) => d.state === 'today').length;
  const overdue = dues.filter((d) => d.state === 'overdue').length;
  const total = dues.reduce((n, d) => n + d.repaySen, 0);
  const counts = [dueToday > 0 ? `${dueToday} due today` : '', overdue > 0 ? `${overdue} overdue` : ''].filter((p) => p !== '');
  const lines = dues.slice(0, LISTED).map((d) =>
    `${d.state === 'overdue' ? `Overdue since ${fmtDate(d.dueDate)}` : 'Due today'} · ${d.payee || 'Supplier'} · ${d.pvNumber} · ${tfRepayParts(d)}`);
  if (dues.length > LISTED) lines.push(`...and ${dues.length - LISTED} more`);
  return {
    title: `Trade finance to repay: ${counts.join(', ')} · ${fmtSen(total)}`,
    body: `${lines.join('\n')}\nMake the repayment payment voucher: the principal debits the trade finance account, the interest and fee their own lines. Each line leaves Daily Bank once its voucher is made.`,
    source: `${TF_DUE_SOURCE}:${companyId}`,
  };
}

export type TfDueReminderOutcome = { companyId: number; due: number; recipients: number; error: string | null };

/**
 * The daily reminder (owner 2026-12-17: 日期到的时候会跳提醒，要去做 PV): for each
 * company, the trade finance repayments due today or overdue and still owed go to
 * the bell of whoever may make a payment voucher, as one note. Nothing due, no note.
 * The bell keeps one unread copy: the same note is not posted again while nobody
 * has opened it (services/personalNotice.ts), and it comes back each day the
 * repayment is still owed once it has been read. Never throws for one company.
 */
export async function runTfDueReminders(env: Env, sb: TfDueClient, companyIds: number[], today: string): Promise<TfDueReminderOutcome[]> {
  const outcomes: TfDueReminderOutcome[] = [];
  for (const companyId of companyIds) {
    const open = await loadOpenTfDues(sb, companyId, today);
    if (!open.ok) { outcomes.push({ companyId, due: 0, recipients: 0, error: open.reason }); continue; }
    const now = tfDuesToRepayNow(open.dues);
    if (now.length === 0) { outcomes.push({ companyId, due: 0, recipients: 0, error: null }); continue; }
    let userIds: number[];
    try {
      userIds = await usersHoldingPermission(env, TF_DUE_REMIND_KEY, { companyId });
    } catch (e) {
      outcomes.push({ companyId, due: now.length, recipients: 0, error: `who makes vouchers: ${e instanceof Error ? e.message : String(e)}` });
      continue;
    }
    if (userIds.length === 0) {
      outcomes.push({ companyId, due: now.length, recipients: 0, error: `nobody in company ${companyId} holds ${TF_DUE_REMIND_KEY} by role` });
      continue;
    }
    await postPersonalNotice(env, { userIds, category: 'GENERAL', expiresDays: 7, ...tfDueNotice(companyId, now) });
    outcomes.push({ companyId, due: now.length, recipients: userIds.length, error: null });
  }
  return outcomes;
}
