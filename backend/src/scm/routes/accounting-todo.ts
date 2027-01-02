
import { requireActiveCompanyId } from '../lib/companyScope';
import { todayMyt, mytDateOf } from '../lib/my-time';
import { paginateAll, readAll } from '../lib/paginate-all';
import { hasHouzsPerm, holdsHouzsPermLiterally } from '../lib/houzs-perms';
import { stampOrderDeposit } from '../lib/si-order-deposit';
import { creditNotesOf } from '../lib/si-credit-notes';
import { usersHoldingPermission } from '../../services/permissionHolders';
import { keyedAs, merchantNamesOf } from '../../acc/merchant-names';
import { loadBooksOpening } from '../../acc/books-opening';
import { OPEN_SI_STATUSES } from '../lib/open-invoice-states';
import { fmtDate } from '../shared/format';
import {
  addDays, buildFinanceTodo, raiseJobs, OVERDUE_DAYS, STATEMENT_GRACE_DAYS, bankName,
  type TodoBankLine, type TodoCardRow, type TodoDone, type TodoFacts, type TodoViewer,
} from '../../acc/finance-todo';
import { loadDailyBankBoard } from './accounting-daily-bank';
import { readCustomRuleItems, readTodoTaskFacts, type TodoTaskFacts } from './accounting-todo-tasks';
import { latestSelfCheck } from './accounting-self-check';
import { connectPaymentsDoneToday, countConnectPayments, mayCloseConnectPayments, readConnectPayments, type ConnectPaymentsTodo } from './accounting-connect-payments';
import { REFUND_APPROVE_KEY } from '../lib/payment-request';
import { CONFIG_CACHE_TTL_SECONDS, configCacheKeyUrl, configCacheMatch, configCachePut } from '../../services/configCache';

type Rows = Array<Record<string, any>>;
type Read<T> = { ok: true; value: T } | { ok: false; what: string; reason: string };

const fail = (what: string, reason: string) => ({ ok: false as const, what, reason });
const day = (v: unknown): string | null => (v == null || v === '' ? null : mytDateOf(String(v)));
const clock = (v: unknown): string => new Date(new Date(String(v)).getTime() + 8 * 3_600_000).toISOString().slice(11, 16);
const dayStart = (ymd: string): string => new Date(`${ymd}T00:00:00+08:00`).toISOString();
const latest = (vs: unknown[]): string => vs.map(String).filter(Boolean).sort().slice(-1)[0] ?? '';


type CardFacts = Pick<TodoFacts, 'acquirers' | 'lastReportTo' | 'keyedCardDays' | 'cardRows'> & { batches: Rows };

type Limitable = { limit(n: number): PromiseLike<{ data: unknown; error: { message: string } | null }> };

async function firstOfEach(queries: Limitable[]): Promise<{ data: Rows; error: { message: string } | null }> {
  const all = await Promise.all(queries.map((q) => q.limit(1)));
  const bad = all.find((r) => r.error);
  return { data: all.flatMap((r) => (r.data ?? []) as Rows), error: bad?.error ?? null };
}

const providerIs = (name: string): string => {
  const pattern = `^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`;
  return `merchant_provider.imatch."${pattern.replace(/["\\]/g, '\\$&')}"`;
};

async function readCards(sb: any, companyId: number, today: string, lean: boolean): Promise<Read<CardFacts>> {
  const { data: acqRaw, error: acqErr } = await sb.from('acc_acquirers')
    .select('code, display_name, has_unique_ref, so_names').eq('company_id', companyId).eq('is_active', true);
  if (acqErr) return fail('merchant setups', acqErr.message);
  const acqRows = (acqRaw ?? []) as Rows;
  const acquirers = acqRows.map((a) => ({ code: String(a.code), name: String(a.display_name ?? a.code), hasUniqueRef: a.has_unique_ref !== false }));
  const active = new Set(acquirers.map((a) => a.code));
  const floor = addDays(today, -31);

  const batches = await paginateAll<Record<string, any>>((lo, hi) => {
    const q = sb.from('acc_settlement_batches').select('id, acquirer_code, period_from, period_to, created_at').eq('company_id', companyId);
    return (lean ? q.gte('period_to', addDays(floor, -1)) : q).order('id').range(lo, hi);
  });
  if (batches.error) return fail('merchant reports', batches.error.message);
  const batchRows = (batches.data ?? []) as Rows;
  const lastReportTo: Record<string, string | null> = {};
  for (const a of acquirers) lastReportTo[a.code] = null;
  for (const b of batchRows) {
    const code = String(b.acquirer_code);
    const to = b.period_to ? String(b.period_to) : null;
    if (to && active.has(code) && (lastReportTo[code] == null || to > lastReportTo[code]!)) lastReportTo[code] = to;
  }

  const froms = acquirers.map((a) => (lastReportTo[a.code] ? addDays(lastReportTo[a.code]!, 1) : floor));
  const from = froms.length ? froms.reduce((m, d) => (d < m ? d : m)) : today;
  const keyedCardDays: Record<string, string[]> = {};
  if (acquirers.length > 0 && from < today) {
    const lo = from < floor ? floor : from;
    const namesOf = (a: Rows[number]) => merchantNamesOf({ display_name: String(a.display_name ?? ''), so_names: Array.isArray(a.so_names) ? a.so_names : [] });
    const afterOf = (a: Rows[number]) => lastReportTo[String(a.code)] ?? addDays(floor, -1);
    const cardPays = (table: string) => sb.from(table)
      .select('paid_at, merchant_provider').eq('company_id', companyId)
      .in('method', ['merchant', 'installment']).not('merchant_provider', 'is', null)
      .gte('paid_at', lo).lt('paid_at', today);
    const read = (table: string) => (lean
      ? firstOfEach(acqRows.filter((a) => namesOf(a).length > 0)
        .map((a) => cardPays(table).or(namesOf(a).map(providerIs).join(',')).gt('paid_at', afterOf(a)).order('paid_at')))
      : paginateAll<Record<string, any>>((f, t) => cardPays(table).order('id').range(f, t)));
    const [so, si] = await Promise.all([read('mfg_sales_order_payments'), read('sales_invoice_payments')]);
    if (so.error || si.error) return fail('card payments', (so.error ?? si.error)!.message);
    const pays = [...(so.data ?? []), ...(si.data ?? [])] as Rows;
    for (const a of acqRows) {
      const names = namesOf(a);
      const after = afterOf(a);
      const days = pays.filter((p) => String(p.paid_at) > after && keyedAs(p.merchant_provider, names)).map((p) => String(p.paid_at).slice(0, 10));
      if (days.length) keyedCardDays[String(a.code)] = [...new Set(days)].sort();
    }
  }

  const unconfirmed = () => sb.from('acc_settlement_rows')
    .select('id, batch_id, acquirer_code, bucket, match_reason, gross_sen, txn_date')
    .eq('company_id', companyId).is('confirmed_at', null);
  const rows = lean
    ? await firstOfEach(acquirers.flatMap((a) => [
      unconfirmed().eq('acquirer_code', a.code).eq('bucket', 'MATCHED'),
      unconfirmed().eq('acquirer_code', a.code).not('bucket', 'in', '(MATCHED,IGNORED)'),
    ]))
    : await paginateAll<Record<string, any>>((lo, hi) => unconfirmed().neq('bucket', 'IGNORED').order('id').range(lo, hi));
  if (rows.error) return fail('merchant lines', rows.error.message);
  const uploadedOn = new Map(batchRows.map((b) => [Number(b.id), day(b.created_at) ?? today]));
  const cardRows: TodoCardRow[] = ((rows.data ?? []) as Rows)
    .filter((r) => active.has(String(r.acquirer_code)))
    .map((r) => ({
      acquirer: String(r.acquirer_code), batchId: Number(r.batch_id), bucket: r.bucket,
      byReference: r.match_reason === 'ref', grossSen: Number(r.gross_sen ?? 0), txnDate: String(r.txn_date),
      uploadedOn: uploadedOn.get(Number(r.batch_id)) ?? today,
    }));
  return { ok: true, value: { acquirers, lastReportTo, keyedCardDays, cardRows, batches: batchRows } };
}


type BankFacts = Pick<TodoFacts, 'bankAccounts' | 'lastStatementTo' | 'bankLines' | 'lockedLastMonth'> & { statements: Rows; locks: Rows };

async function readBank(sb: any, companyId: number, today: string, lean: boolean): Promise<Read<BankFacts>> {
  const { data: cfg, error: cfgErr } = await sb.from('acc_bank_statement_config')
    .select('account_code, bank_code, created_at').eq('company_id', companyId).eq('is_active', true);
  if (cfgErr) return fail('bank setups', cfgErr.message);
  const cfgRows = (cfg ?? []) as Rows;
  const codes = cfgRows.map((r) => String(r.account_code));
  const names = new Map<string, string>();
  if (codes.length) {
    const { data: acc, error: accErr } = await sb.from('accounts').select('account_code, account_name').eq('company_id', companyId).in('account_code', codes);
    if (accErr) return fail('bank accounts', accErr.message);
    for (const a of (acc ?? []) as Rows) names.set(String(a.account_code), String(a.account_name ?? ''));
  }
  const bankAccounts = cfgRows.map((r) => ({
    accountCode: String(r.account_code), bankCode: String(r.bank_code ?? ''),
    accountName: names.get(String(r.account_code)) ?? '', createdOn: day(r.created_at) ?? today,
  }));

  const everyLine = lean ? null : paginateAll<Record<string, any>>((lo, hi) => sb.from('acc_bank_statement_lines')
    .select('id, statement_id, amount_sen, booked_on').eq('company_id', companyId).eq('state', 'OPEN').order('id').range(lo, hi));
  const [statements, locks] = await Promise.all([
    paginateAll<Record<string, any>>((lo, hi) => {
      const q = sb.from('acc_bank_statements').select('id, account_code, period_from, period_to, created_at').eq('company_id', companyId);
      return (lean ? q.gte('period_to', addDays(today, -STATEMENT_GRACE_DAYS)) : q).order('id').range(lo, hi);
    }),
    sb.from('acc_bank_month_locks').select('account_code, period_month, locked_at').eq('company_id', companyId).is('released_at', null),
  ]);
  if (statements.error) return fail('bank statements', statements.error.message);
  if (locks.error) return fail('bank month locks', locks.error.message);
  const stmtRows = (statements.data ?? []) as Rows;
  const lockRows = (locks.data ?? []) as Rows;
  const openLineOf = (code: string) => {
    const months = lockRows.filter((l) => String(l.account_code) === code).map((l) => String(l.period_month).slice(0, 7));
    const q = sb.from('acc_bank_statement_lines')
      .select('id, statement_id, amount_sen, booked_on, st:acc_bank_statements!inner(id, account_code, period_to, created_at)')
      .eq('company_id', companyId).eq('state', 'OPEN').eq('st.company_id', companyId).eq('st.account_code', code);
    return months.length
      ? q.or(`and(${months.map((m) => `or(booked_on.lt.${m}-01,booked_on.gte.${addDays(`${m}-01`, 31).slice(0, 7)}-01)`).join(',')})`)
      : q;
  };
  const lines = everyLine ? await everyLine : await firstOfEach(bankAccounts.map((b) => openLineOf(b.accountCode)));
  if (lines.error) return fail('bank lines', lines.error.message);

  const lastStatementTo: Record<string, string | null> = {};
  for (const b of bankAccounts) lastStatementTo[b.accountCode] = null;
  for (const s of stmtRows) {
    const code = String(s.account_code);
    const to = s.period_to ? String(s.period_to) : null;
    if (to && code in lastStatementTo && (lastStatementTo[code] == null || to > lastStatementTo[code]!)) lastStatementTo[code] = to;
  }

  const locked = new Set(lockRows.map((l) => `${l.account_code}|${String(l.period_month).slice(0, 7)}`));
  const stmt = new Map(stmtRows.map((s) => [Number(s.id), s]));
  const bankLines: TodoBankLine[] = [];
  for (const l of (lines.data ?? []) as Rows) {
    const s = lean ? l.st : stmt.get(Number(l.statement_id));
    if (!s || !(String(s.account_code) in lastStatementTo)) continue;
    if (locked.has(`${s.account_code}|${String(l.booked_on).slice(0, 7)}`)) continue;
    bankLines.push({
      accountCode: String(s.account_code), statementId: Number(s.id), amountSen: Number(l.amount_sen ?? 0),
      periodTo: s.period_to ? String(s.period_to) : null, uploadedOn: day(s.created_at) ?? today,
      month: String(l.booked_on).slice(0, 7),
    });
  }
  const lastMonth = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
  const lockedLastMonth = [...new Set(lockRows.filter((l) => String(l.period_month).slice(0, 7) === lastMonth).map((l) => String(l.account_code)))];
  return { ok: true, value: { bankAccounts, lastStatementTo, bankLines, lockedLastMonth, statements: stmtRows, locks: lockRows } };
}


async function readRequests(sb: any, companyId: number): Promise<Read<Pick<TodoFacts, 'requests' | 'refunds'>>> {
  const cols = 'id, request_no, payee_name, amount_sen, created_at, ap_invoice_id, pv_id, refund_source_doc_no, refund_approved_at';
  const requests = (embed = '') => sb.from('acc_payment_requests').select(cols + embed).eq('company_id', companyId);
  const reads = await Promise.all([
    paginateAll<Record<string, any>>((lo, hi) => requests().eq('status', 'SUBMITTED').order('id').range(lo, hi)),
    paginateAll<Record<string, any>>((lo, hi) => requests().eq('status', 'VOUCHERED').is('ap_invoice_id', null).is('pv_id', null)
      .order('id').range(lo, hi)),
    paginateAll<Record<string, any>>((lo, hi) => requests(', inv:ap_invoices!inner(status)').eq('status', 'VOUCHERED').eq('inv.status', 'CANCELLED')
      .order('id').range(lo, hi)),
    paginateAll<Record<string, any>>((lo, hi) => requests(', pv:payment_vouchers!inner(status)').eq('status', 'VOUCHERED').is('ap_invoice_id', null)
      .eq('pv.status', 'CANCELLED').order('id').range(lo, hi)),
  ]);
  const bad = reads.find((r) => r.error);
  if (bad) return fail('payment requests', bad.error!.message);
  const [submitted, ...waiting] = reads.map((r) => (r.data ?? []) as Rows);
  const byId = (a: Rows[number], b: Rows[number]): number => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
  const open = [...submitted!, ...waiting.flat().sort(byId)];
  const awaitsApproval = (r: Rows[number]): boolean => !!r.refund_source_doc_no && !r.refund_approved_at;
  return {
    ok: true,
    value: {
      requests: open.filter((r) => !awaitsApproval(r))
        .map((r) => ({ payee: String(r.payee_name ?? ''), amountSen: Number(r.amount_sen ?? 0), createdOn: day(r.created_at) ?? '' })),
      refunds: open.filter(awaitsApproval).map((r) => ({
        requestNo: String(r.request_no ?? ''), payee: String(r.payee_name ?? ''), amountSen: Number(r.amount_sen ?? 0), createdOn: day(r.created_at) ?? '',
      })),
    },
  };
}

const myrSen = (totalSen: unknown, rate: unknown): number => {
  const r = Number(rate);
  return Math.round(Number(totalSen ?? 0) * (Number.isFinite(r) && r > 0 ? r : 1));
};

async function readVouchers(sb: any, companyId: number): Promise<Read<TodoFacts['vouchers']>> {
  const { data, error } = await readAll((from, to) => sb.from('payment_vouchers')
    .select('payee_name, total_sen, exchange_rate, submitted_at, submitted_by, checked_at, checked_by')
    .eq('company_id', companyId).eq('status', 'DRAFT').not('submitted_at', 'is', null).is('approved_at', null).order('id').range(from, to));
  if (error) return fail('payment vouchers', error.message);
  return {
    ok: true,
    value: ((data ?? []) as Rows).map((v) => (v.checked_at
      ? { stage: 'approve' as const, payee: String(v.payee_name ?? ''), amountSen: myrSen(v.total_sen, v.exchange_rate), since: day(v.checked_at) ?? '', by: v.checked_by ?? null }
      : { stage: 'check' as const, payee: String(v.payee_name ?? ''), amountSen: myrSen(v.total_sen, v.exchange_rate), since: day(v.submitted_at) ?? '', by: v.submitted_by ?? null })),
  };
}


async function readTransfers(sb: any, companyId: number, lean: boolean): Promise<Read<TodoFacts['transfers']>> {
  const opening = await loadBooksOpening(sb, companyId);
  if (!opening.ok) return fail('official receipts', opening.reason);
  const start = opening.opening?.booksStart ?? null;
  const drafts = () => {
    const q = sb.from('acc_official_receipts')
      .select('id, amount_sen, paid_at').eq('company_id', companyId).eq('status', 'DRAFT').eq('method', 'transfer');
    return start ? q.gte('paid_at', start) : q;
  };
  const all = lean ? await firstOfEach([drafts()]) : await paginateAll<Record<string, any>>((lo, hi) => drafts().order('id').range(lo, hi));
  if (all.error) return fail('official receipts', all.error.message);
  return { ok: true, value: ((all.data ?? []) as Rows).map((r) => ({ amountSen: Number(r.amount_sen ?? 0), paidOn: r.paid_at ? String(r.paid_at) : null })) };
}

async function readOverdue(sb: any, companyId: number, today: string): Promise<Read<TodoFacts['overdue']>> {
  const all = await paginateAll<Record<string, any>>((lo, hi) => sb.from('sales_invoices')
    .select('id, invoice_number, so_doc_no, debtor_name, due_date, status, total_sen, paid_sen')
    .eq('company_id', companyId).in('status', [...OPEN_SI_STATUSES])
    .lt('due_date', addDays(today, -OVERDUE_DAYS)).order('id').range(lo, hi));
  if (all.error) return fail('overdue invoices', all.error.message);
  const rows = (all.data ?? []) as Rows;
  await stampOrderDeposit(sb, rows, companyId);
  return {
    ok: true,
    value: rows
      .map((r) => ({
        invoiceNo: String(r.invoice_number ?? ''), debtor: String(r.debtor_name ?? ''), dueDate: String(r.due_date),
        outstandingSen: Number(r.total_sen ?? 0) - Number(r.paid_sen ?? 0) - Number(r.so_deposit_applied_sen ?? 0) - creditNotesOf(r),
      }))
      .filter((r) => r.outstandingSen > 0),
  };
}


async function readDone(sb: any, companyId: number, today: string, cards: CardFacts | null, bank: BankFacts | null): Promise<Read<TodoDone[]>> {
  const from = dayStart(today);
  const pvStep = (col: string) => readAll((from, to) => sb.from('payment_vouchers').select('id, pv_number, payee_name, checked_at, approved_at, posted_at')
    .eq('company_id', companyId).gte(col, from).order('id').range(from, to));
  const [confirmed, decided, checkedPv, approvedPv, postedPv, requests, receipts] = await Promise.all([
    paginateAll<Record<string, any>>((lo, hi) => sb.from('acc_settlement_rows')
      .select('id, acquirer_code, posted_je_no, confirmed_at').eq('company_id', companyId).gte('confirmed_at', from).order('id').range(lo, hi)),
    paginateAll<Record<string, any>>((lo, hi) => sb.from('acc_bank_statement_lines')
      .select('id, statement_id, state, posted_je_no, updated_at').eq('company_id', companyId).in('state', ['POSTED', 'IGNORED'])
      .gte('updated_at', from).order('id').range(lo, hi)),
    pvStep('checked_at'), pvStep('approved_at'), pvStep('posted_at'),
    readAll((from, to) => sb.from('acc_payment_requests').select('id, decided_at').eq('company_id', companyId).eq('status', 'VOUCHERED').gte('decided_at', from).order('id').range(from, to)),
    readAll((from, to) => sb.from('acc_official_receipts').select('id, issued_at').eq('company_id', companyId).eq('status', 'FORMAL').gte('issued_at', from).order('id').range(from, to)),
  ]);
  const bad = [confirmed, decided, checkedPv, approvedPv, postedPv, requests, receipts].find((r) => r.error);
  if (bad?.error) return fail('what was done today', bad.error.message);
  const vouchers = { data: [...new Map([checkedPv, approvedPv, postedPv].flatMap((r) => (r.data ?? []) as Rows).map((v) => [String(v.id), v])).values()] };
  const done: TodoDone[] = [];

  const names = new Map((cards?.acquirers ?? []).map((a) => [a.code, a.name]));
  const byAcq = new Map<string, Rows>();
  for (const r of (confirmed.data ?? []) as Rows) byAcq.set(String(r.acquirer_code), [...(byAcq.get(String(r.acquirer_code)) ?? []), r]);
  for (const [code, rs] of byAcq) {
    const jes = [...new Set(rs.map((r) => r.posted_je_no).filter(Boolean))];
    done.push({ key: `confirmed:${code}`, text: `Confirmed ${rs.length} ${names.get(code) ?? code} merchant line${rs.length > 1 ? 's' : ''}`, je: jes.length === 1 ? String(jes[0]) : null, at: clock(latest(rs.map((r) => r.confirmed_at))) });
  }
  for (const b of cards?.batches ?? []) {
    if (day(b.created_at) !== today) continue;
    const span = b.period_from && b.period_to ? (b.period_from === b.period_to ? ` · ${fmtDate(b.period_to)}` : ` · ${fmtDate(b.period_from)} – ${fmtDate(b.period_to)}`) : '';
    done.push({ key: `report:${b.id}`, text: `Uploaded ${names.get(String(b.acquirer_code)) ?? b.acquirer_code} merchant report${span}`, je: null, at: clock(b.created_at) });
  }

  const stmt = new Map((bank?.statements ?? []).map((s) => [Number(s.id), s]));
  const bankOf = new Map((bank?.bankAccounts ?? []).map((a) => [a.accountCode, bankName(a.bankCode)]));
  for (const s of bank?.statements ?? []) {
    if (day(s.created_at) !== today) continue;
    done.push({ key: `statement:${s.id}`, text: `Uploaded ${bankOf.get(String(s.account_code)) ?? s.account_code} statement · ${s.account_code}`, je: null, at: clock(s.created_at) });
  }
  const byAccount = new Map<string, Rows>();
  for (const l of (decided.data ?? []) as Rows) {
    const code = String(stmt.get(Number(l.statement_id))?.account_code ?? '');
    if (!code) continue;
    byAccount.set(code, [...(byAccount.get(code) ?? []), l]);
  }
  for (const [code, ls] of byAccount) {
    done.push({ key: `decided:${code}`, text: `Decided ${ls.length} ${bankOf.get(code) ?? code} line${ls.length > 1 ? 's' : ''} · ${code}`, je: null, at: clock(latest(ls.map((l) => l.updated_at))) });
  }
  for (const l of bank?.locks ?? []) {
    if (day(l.locked_at) !== today) continue;
    done.push({ key: `locked:${l.account_code}:${l.period_month}`, text: `Locked ${bankOf.get(String(l.account_code)) ?? l.account_code} ${new Date(`${String(l.period_month).slice(0, 7)}-01T00:00:00Z`).toLocaleString('en-MY', { month: 'long', year: 'numeric', timeZone: 'UTC' })} · ${l.account_code}`, je: null, at: clock(l.locked_at) });
  }

  for (const v of (vouchers.data ?? []) as Rows) {
    const steps: Array<[string, unknown]> = [['Checked', v.checked_at], ['Approved', v.approved_at], ['Posted', v.posted_at]];
    for (const [verb, at] of steps) {
      if (day(at) !== today) continue;
      done.push({ key: `pv:${v.pv_number}:${verb}`, text: `${verb} ${v.payee_name ?? 'voucher'}`, je: v.pv_number ? String(v.pv_number) : null, at: clock(at) });
    }
  }
  const reqs = (requests.data ?? []) as Rows;
  if (reqs.length) done.push({ key: 'requests', text: `Made ${reqs.length} payment request${reqs.length > 1 ? 's' : ''} into vouchers`, je: null, at: clock(latest(reqs.map((r) => r.decided_at))) });
  const ors = (receipts.data ?? []) as Rows;
  if (ors.length) done.push({ key: 'receipts', text: `${ors.length} official receipt${ors.length > 1 ? 's' : ''} went formal`, je: null, at: clock(latest(ors.map((r) => r.issued_at))) });
  return { ok: true, value: done };
}


const HOLDERS_TTL_MS = 5 * 60_000;
const holdersCache = new Map<string, { at: number; names: string[] }>();

async function literalHolderNames(c: any, perm: string, companyId: number): Promise<string[]> {
  const key = `${companyId}|${perm}`;
  const hit = holdersCache.get(key);
  if (hit && Date.now() - hit.at < HOLDERS_TTL_MS) return hit.names;
  const ids = await usersHoldingPermission(c.env, perm, { companyId });
  let names: string[] = [];
  if (ids.length) {
    const rows = await c.env.DB.prepare(`SELECT name FROM users WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    names = [...new Set(((rows.results ?? []) as Array<{ name: string | null }>).map((r) => String(r.name ?? '').trim()).filter(Boolean))];
    if (names.length === 0) names = ids.map((id) => `#${id}`);
  }
  holdersCache.set(key, { at: Date.now(), names });
  return names;
}

async function readViewer(c: any, companyId: number, problems: string[]): Promise<TodoViewer> {
  const finance = hasHouzsPerm(c, 'scm.payment_voucher.create') || hasHouzsPerm(c, 'scm.payment_voucher.post');
  const desk = async (perm: string, who: string): Promise<{ mine: boolean; names: string[] }> => {
    const literal = holdsHouzsPermLiterally(c, perm);
    try {
      const names = await literalHolderNames(c, perm, companyId);
      return { mine: literal || (names.length === 0 && hasHouzsPerm(c, perm)), names };
    } catch (e) {
      problems.push(`${who} (${e instanceof Error ? e.message : String(e)})`);
      return { mine: hasHouzsPerm(c, perm), names: [] };
    }
  };
  const [check, approve, refund] = await Promise.all([
    desk('scm.payment_voucher.check', 'who checks vouchers'),
    desk('scm.payment_voucher.approve', 'who approves vouchers'),
    desk(REFUND_APPROVE_KEY, 'who approves refund requests'),
  ]);
  const hu = c.get('houzsUser') as { id?: number; name?: string | null; email?: string } | undefined;
  const id = Number(hu?.id);
  return {
    id: Number.isFinite(id) && id > 0 ? id : null, name: String(hu?.name ?? hu?.email ?? ''),
    finance, checker: check.mine, approver: approve.mine, checkerNames: check.names, approverNames: approve.names,
    refundApprover: refund.mine, refundApproverNames: refund.names,
  };
}



async function readSelfCheck(sb: any, companyId: number): Promise<Read<TodoFacts['selfCheck']>> {
  const r = await latestSelfCheck(sb, companyId);
  if (!r.ok) return fail('self-check', r.reason);
  return { ok: true, value: r.run ? { ranOn: mytDateOf(r.run.ranAt), findings: r.run.findings, items: r.run.items } : null };
}

async function readTrialBalance(sb: any, companyId: number): Promise<Read<number>> {
  const all = await paginateAll<Record<string, any>>((lo, hi) => sb.from('v_account_balances')
    .select('account_code, total_debit_sen, total_credit_sen').eq('company_id', companyId).order('account_code').range(lo, hi));
  if (all.error) return fail('trial balance', String(all.error.message ?? all.error));
  return { ok: true, value: ((all.data ?? []) as Rows).reduce((d, r) => d + Number(r.total_debit_sen ?? 0) - Number(r.total_credit_sen ?? 0), 0) };
}

async function readStockClose(sb: any, companyId: number, today: string): Promise<Read<{ lastMonthFailed: boolean }>> {
  const lastMonth = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
  const { data, error } = await sb.from('acc_stock_close_runs').select('action, ran_at')
    .eq('company_id', companyId).eq('month', lastMonth).order('ran_at', { ascending: false }).limit(1);
  if (error) return fail('stock close', String(error.message ?? error));
  const last = (Array.isArray(data) ? data[0] : null) as { action?: string } | null | undefined;
  return { ok: true, value: { lastMonthFailed: last?.action === 'failed' } };
}

/** Every fact the rules read, for one company and day. `page` adds the money
    board, what was done today and the Books checklist's trial balance and
    stock close. `count` is the sidebar badge's read: every job is raised, but
    from one row per merchant, bank account and receipt rule instead of the
    backlog behind it, so amounts and line counts are not the page's. */
export async function readFinanceTodoFacts(sb: any, companyId: number, today: string, depth: 'page' | 'jobs' | 'count'): Promise<TodoFacts> {
  const full = depth === 'page';
  const lean = depth === 'count';
  const problems: string[] = [];
  const safe = async <T,>(what: string, run: () => Promise<Read<T>>): Promise<Read<T>> => {
    try { return await run(); } catch (e) { return fail(what, e instanceof Error ? e.message : String(e)); }
  };
  const [cards, bank, requests, vouchers, transfers, overdue, taskFacts, selfCheck] = await Promise.all([
    safe('merchant reports', () => readCards(sb, companyId, today, lean)), safe('bank statements', () => readBank(sb, companyId, today, lean)),
    safe('payment requests', () => readRequests(sb, companyId)), safe('payment vouchers', () => readVouchers(sb, companyId)),
    safe('official receipts', () => readTransfers(sb, companyId, lean)), safe('overdue invoices', () => readOverdue(sb, companyId, today)),
    safe<TodoTaskFacts>('tasks', () => readTodoTaskFacts(sb, companyId)),
    safe('self-check', () => readSelfCheck(sb, companyId)),
  ]);
  const ok = <T,>(r: Read<T>, empty: T): T => {
    if (r.ok) return r.value;
    problems.push(`${r.what} (${r.reason})`);
    return empty;
  };
  const card = cards.ok ? cards.value : null;
  const bk = bank.ok ? bank.value : null;
  if (!cards.ok) problems.push(`${cards.what} (${cards.reason})`);
  if (!bank.ok) problems.push(`${bank.what} (${bank.reason})`);

  const tf = ok<TodoTaskFacts>(taskFacts, { tasks: [], occurrences: {}, remarkCounts: {}, rulesOff: [], groups: [], customRuleDefs: [] });
  const off = new Set(tf.rulesOff);
  const customRules = await Promise.all(tf.customRuleDefs.filter((r) => !off.has(r.id)).map(async (rule) => {
    try { return { rule, items: await readCustomRuleItems(sb, companyId, today, rule) }; } catch (e) {
      problems.push(`your rule ${rule.tpl} (${e instanceof Error ? e.message : String(e)})`);
      return { rule, items: [] };
    }
  }));

  let money: TodoFacts['money'] = null;
  let done: TodoDone[] = [];
  let trialBalanceDiffSen: number | null = null;
  let stockClose: TodoFacts['stockClose'] = null;
  if (full) {
    const [board, doneRead, trialBalance, stockRun] = await Promise.all([
      loadDailyBankBoard(sb, companyId, today, { withNames: false, book: 'ledger' })
        .catch((e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message : String(e) })),
      safe('what was done today', () => readDone(sb, companyId, today, card, bk)),
      safe('trial balance', () => readTrialBalance(sb, companyId)),
      safe('stock close', () => readStockClose(sb, companyId, today)),
    ]);
    if (board.ok) money = { bankCashSen: board.board.totalClosingSen, awaitingSen: board.board.pendingApprovalSen, onTheWaySen: board.board.totalTransitSen };
    else problems.push(`bank balances (${board.reason})`);
    done = ok(doneRead, []);
    trialBalanceDiffSen = ok<number | null>(trialBalance, null);
    stockClose = ok<TodoFacts['stockClose']>(stockRun, null);
  }
  return {
    today,
    acquirers: card?.acquirers ?? [], lastReportTo: card?.lastReportTo ?? {}, keyedCardDays: card?.keyedCardDays ?? {}, cardRows: card?.cardRows ?? [],
    bankAccounts: bk?.bankAccounts ?? [], lastStatementTo: bk?.lastStatementTo ?? {}, bankLines: bk?.bankLines ?? [], lockedLastMonth: bk?.lockedLastMonth ?? [],
    ...ok<Pick<TodoFacts, 'requests' | 'refunds'>>(requests, { requests: [], refunds: [] }), vouchers: ok(vouchers, []), transfers: ok(transfers, []), overdue: ok(overdue, []),
    selfCheck: ok<TodoFacts['selfCheck']>(selfCheck, null), trialBalanceDiffSen, stockClose,
    money, done, problems,
    tasks: tf.tasks, occurrences: tf.occurrences, remarkCounts: tf.remarkCounts, rulesOff: tf.rulesOff, groups: tf.groups, customRules,
  };
}

/** GET /accounting/todo — the page. */
export const financeTodoHandler = async (c: any): Promise<Response> => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json(co.refusal, 409);
  const today = todayMyt();
  const facts = await readFinanceTodoFacts(c.get('supabase'), co.companyId, today, 'page');
  const viewer = await readViewer(c, co.companyId, facts.problems);
  const tell = (what: string) => (e: unknown) => {
    facts.problems.push(`${what} (${e instanceof Error ? e.message : String(e)})`);
    return null;
  };
  const [payments, entered] = await Promise.all([
    mayCloseConnectPayments(c)
      ? readConnectPayments(c, co.companyId).catch(tell('customer payments from Houzs Connect'))
      : Promise.resolve<ConnectPaymentsTodo | null>(null),
    connectPaymentsDoneToday(c, co.companyId, today).catch(tell('customer payments entered today')),
  ]);
  const page = buildFinanceTodo(facts, viewer);
  return c.json({ ...page, done: [...(entered ?? []), ...page.done].sort((a, b) => b.at.localeCompare(a.at)), payments });
};

/** GET /accounting/todo/count — how many jobs wait on the viewer (the sidebar badge).
    `?shared=1` accepts the company's facts up to a minute old; without it the read is live. */
export const financeTodoCountHandler = async (c: any): Promise<Response> => {
  const co = requireActiveCompanyId(c);
  if (!co.ok) return c.json({ count: 0 });
  const today = todayMyt();
  const key = configCacheKeyUrl(new URL(c.req.url).origin, 'financetodo', `co=${co.companyId}&day=${today}`, 1)!;
  const shared = c.req.query('shared') === '1';
  const hit = shared ? await configCacheMatch(key) : null;
  const facts = hit
    ? (await hit.json()) as TodoFacts
    : await readFinanceTodoFacts(c.get('supabase'), co.companyId, today, 'count');
  const newerCopy = shared && (hit ?? await configCacheMatch(key));
  if (!newerCopy && facts.problems.length === 0) {
    await configCachePut(key, JSON.stringify(facts), CONFIG_CACHE_TTL_SECONDS.financetodo);
  }
  const viewer = await readViewer(c, co.companyId, facts.problems);
  const payments = mayCloseConnectPayments(c) ? await countConnectPayments(c.get('supabase'), co.companyId) : 0;
  return c.json({ count: raiseJobs(facts, viewer).mine.length + payments });
};
