import type { getSupabaseService } from '../../db/supabase';
import { wholeRead } from '../../acc/ledger-reads';
import { withoutReversalPairs } from '../../acc/reversal-pairs';
import { openTfDues, tfDuesToRepayNow, type OpenTfDue, type TfDue, type TfRepayment } from '../../acc/tf-due';
import { isFacilityAccount } from '../../acc/trade-finance-forecast';
import { scopeToCompanyId } from './companyScope';
import { chunkIn, paginateAll } from './paginate-all';

type Row = Record<string, unknown>;

/** The scm client: the service client in the daily job, the request's own on Daily Bank. */
export type TfDueClient = Pick<ReturnType<typeof getSupabaseService>, 'from'>;

const inMyr = (sen: unknown, rate: unknown): number => {
  const r = Number(rate);
  return Math.round(Number(sen) * (Number.isFinite(r) && r > 0 ? r : 1));
};

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

const senOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Math.round(Number(v)));

/** The company's trade finance accounts (acc/trade-finance-forecast isFacilityAccount): a debit on one is the bank being repaid. */
export async function readFacilityCodes(sb: TfDueClient, companyId: number): Promise<{ ok: true; codes: string[] } | { ok: false; reason: string }> {
  const { data, error } = await scopeToCompanyId(
    sb.from('accounts').select<string, Row>('account_code, account_name, account_type, acc_money'), companyId,
  ).ilike('account_name', '%trade%finance%').order('account_code');
  if (error) return { ok: false, reason: `accounts: ${error.message}` };
  const codes = data
    .filter((a) => isFacilityAccount({ name: text(a.account_name), type: text(a.account_type) || null, money: a.acc_money === true }))
    .map((a) => text(a.account_code));
  return { ok: true, codes };
}

/** Every voucher with a trade finance due date, dated on or before `asOf`, not cancelled: repaid or not. */
export async function readTfDues(sb: TfDueClient, companyId: number, asOf: string): Promise<{ ok: true; dues: TfDue[] } | { ok: false; reason: string }> {
  const r = await paginateAll<Row>((from, to) => scopeToCompanyId(
    sb.from('payment_vouchers')
      .select<string, Row>('id, pv_number, payee_name, credit_account_code, voucher_date, tf_due_date, tf_interest_sen, total_sen, exchange_rate'),
    companyId,
  ).not('tf_due_date', 'is', null).neq('status', 'CANCELLED').lte('voucher_date', asOf).order('id').range(from, to));
  if (r.error) return { ok: false, reason: `payment vouchers: ${r.error.message}` };
  return {
    ok: true,
    dues: (r.data ?? []).map((v) => ({
      pvId: String(v.id),
      pvNumber: text(v.pv_number),
      payee: text(v.payee_name),
      paidFrom: text(v.credit_account_code),
      voucherDate: text(v.voucher_date),
      dueDate: text(v.tf_due_date),
      amountSen: inMyr(v.total_sen, v.exchange_rate),
      interestSen: senOrNull(v.tf_interest_sen),
    })),
  };
}

async function readRepayments(sb: TfDueClient, companyId: number, codes: string[], asOf: string): Promise<{ ok: true; repayments: TfRepayment[] } | { ok: false; reason: string }> {
  const posted = await wholeRead(paginateAll<Row>((from, to) => withoutReversalPairs(scopeToCompanyId(
    sb.from('v_gl_entries').select<string, Row>('line_id, je_no, entry_date, debit_sen'), companyId,
  ).in('account_code', codes).eq('posted', true).gt('debit_sen', 0).lte('entry_date', asOf)).order('line_id').range(from, to)));
  if (posted.error) return { ok: false, reason: `ledger: ${posted.error.message}` };

  const lines = await paginateAll<Row>((from, to) => scopeToCompanyId(
    sb.from('payment_voucher_lines').select<string, Row>('id, pv_id, amount_sen'), companyId,
  ).in('debit_account_code', codes).order('id').range(from, to));
  if (lines.error) return { ok: false, reason: `voucher lines: ${lines.error.message}` };
  const pvIds = [...new Set((lines.data ?? []).map((l) => String(l.pv_id)))];
  const drafts = await chunkIn<Row>(pvIds, (batch, from, to) => scopeToCompanyId(
    sb.from('payment_vouchers').select<string, Row>('id, pv_number, voucher_date, exchange_rate'), companyId,
  ).in('id', batch).eq('status', 'DRAFT').lte('voucher_date', asOf).order('id').range(from, to));
  if (drafts.error) return { ok: false, reason: `draft vouchers: ${drafts.error.message}` };
  const draftById = new Map(drafts.data.map((v) => [String(v.id), v]));

  return {
    ok: true,
    repayments: [
      ...(posted.data ?? []).map((g) => ({ date: text(g.entry_date), amountSen: Math.round(Number(g.debit_sen)), ref: text(g.je_no) })),
      ...(lines.data ?? []).flatMap((l) => {
        const pv = draftById.get(String(l.pv_id));
        return pv ? [{ date: text(pv.voucher_date), amountSen: inMyr(l.amount_sen, pv.exchange_rate), ref: text(pv.pv_number) }] : [];
      }),
    ],
  };
}

/**
 * The trade finance repayments the company still owes on `asOf`, soonest due first
 * (acc/tf-due openTfDues). Owed: every voucher with a due date, dated on or before
 * `asOf`, not cancelled. Repaid by: the debits on the trade finance accounts up to
 * `asOf`, the posted ones from the books (a reversal pair is neither) and the
 * lines of payment vouchers saved but not approved yet, so the line leaves once
 * the repayment voucher is made.
 */
export async function loadOpenTfDues(sb: TfDueClient, companyId: number, asOf: string): Promise<{ ok: true; dues: OpenTfDue[] } | { ok: false; reason: string }> {
  const dues = await readTfDues(sb, companyId, asOf);
  if (!dues.ok) return dues;
  if (dues.dues.length === 0) return { ok: true, dues: [] };
  const facility = await readFacilityCodes(sb, companyId);
  if (!facility.ok) return facility;
  if (facility.codes.length === 0) return { ok: true, dues: openTfDues(dues.dues, [], asOf) };
  const paid = await readRepayments(sb, companyId, facility.codes, asOf);
  if (!paid.ok) return paid;
  return { ok: true, dues: openTfDues(dues.dues, paid.repayments, asOf) };
}

/** Is a repayment due today or overdue still without its voucher? Throws when it cannot be read. */
export async function tfRepaymentOwed(sb: TfDueClient, companyId: number, today: string): Promise<boolean> {
  const open = await loadOpenTfDues(sb, companyId, today);
  if (!open.ok) throw new Error(open.reason);
  return tfDuesToRepayNow(open.dues).length > 0;
}
