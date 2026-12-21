/* Deposit invoices (owner 2026-09-12; docs/bugs/0828). Pinned:
     • the switch OFF: a booked payment gets no deposit invoice;
     • the switch ON from a day: a payment on or after it gets
       {co}-DI-YYMM-NNN, ISSUED, posted Dr AR (party the customer) / Cr
       DEPOSIT PAY BY CUSTOMER dated the payment's day; the next payment takes
       the next number; a payment before the start, or on an order that
       already carries a live sales invoice, gets none;
     • issuing twice for one payment finds the standing invoice;
     • issued late, after part of the money had left the order (moved to
       another one, or refunded): that part comes off the invoices dated by its
       day, by the note it would have had then (owner 2026-12-21), whichever of
       its invoices an earlier note stands on; an order that gets no invoice
       there is left as it is;
     • an edit that moves the amount cancels by contra and issues the next
       number; one that moves nothing is left alone; a delete cancels;
     • an invoice with a credit note against it — the final invoice's
       close-out, a refund's or a conversion's note — is never cancelled or
       re-issued: the edit and the delete leave it, the page refuses
       invoice_noted (owner 2026-09-21: closed-DI guard 做);
     • the routes: the list and its status filter, the switch (a start day is
       required to switch on), the backlog count and button, cancel with a
       reason, post again, and the permission gate;
     • the print sheets (owner 2026-10-06: the Sales Invoice's A4 layout): in
       the order asked, each with its order's address, phone, e-mail and total
       and what had been received on it by THAT deposit.
   Same fake-PostgREST harness as tests/creditNotes.test.ts. */

import { Hono } from 'hono';
import { SCM_SYSTEM_STAFF_ID } from '../src/scm/middleware/auth';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { depositInvoices } from '../src/scm/routes/deposit-invoices';
import { bookSoPaymentBestEffort } from '../src/scm/lib/so-payment-row';
import {
  cancelDepositInvoiceForPaymentBestEffort, issueDepositInvoice, issueDepositInvoicesOnceLive, missingDepositInvoices,
  reissueDepositInvoiceBestEffort,
} from '../src/acc/deposit-invoices';
import { takeFromDepositInvoices } from '../src/acc/deposit-refunds';

const CO = 2;
const PV_KEYS = ['scm.payment_voucher.create', 'scm.payment_voucher.write', 'scm.payment_voucher.post', 'scm.payment_voucher.cancel'];

const acct = (code: string, name: string, type: string, over: Row = {}): Row => ({
  company_id: CO, account_code: code, account_name: name, account_type: type, parent_code: null, is_active: true, special_type: null, ...over,
});
const CHART: Row[] = [
  acct('300-0000', 'ACCOUNT RECEIVEABLE', 'ASSET', { special_type: 'SDC' }),
  acct('310-0010', 'CASH AT BANK - MAYBANK', 'ASSET'),
  acct('320-0000', 'CASH IN HAND', 'ASSET'),
  acct('326-0000', 'CARD MACHINE CLEARING (EDC)', 'ASSET'),
  acct('509-0000', 'DEPOSIT PAY BY CUSTOMER', 'INCOME'),
];
const ORDERS: Row[] = [
  { doc_no: '2990-SO-2609-001', company_id: CO, debtor_code: null, debtor_name: 'Larding Chen', customer_id: 'cust-larding', status: 'CONFIRMED' },
  { doc_no: '2990-SO-2607-019', company_id: CO, debtor_code: null, debtor_name: 'Mei Ling', customer_id: 'cust-mei', status: 'DELIVERED' },
  { doc_no: '2990-SO-2609-009', company_id: CO, debtor_code: null, debtor_name: 'Gone Customer', customer_id: 'cust-gone', status: 'CANCELLED' },
  { doc_no: '2990-SO-2609-010', company_id: CO, debtor_code: null, debtor_name: 'Draft Customer', customer_id: 'cust-draft', status: 'DRAFT' },
];
const INVOICES: Row[] = [
  { id: 'si-1', company_id: CO, invoice_number: '2990-SI-2609-001', so_doc_no: '2990-SO-2607-019', status: 'SENT', total_sen: 500_000, paid_sen: 0 },
];
const ON = { company_id: CO, deposit_invoice_enabled: true, deposit_invoice_from: '2026-09-01' };

function harness(opts: { settings?: Row[]; perms?: readonly string[]; payments?: Row[]; missing?: Record<string, string[]> } = {}) {
  const sb = fakeSb({
    accounts: CHART.map((r) => ({ ...r })),
    companies: [{ id: CO, code: '2990', name: '2990' }],
    mfg_sales_orders: ORDERS.map((r) => ({ ...r })),
    mfg_sales_order_payments: (opts.payments ?? []).map((r) => ({ ...r })),
    sales_invoices: INVOICES.map((r) => ({ ...r })),
    acc_account_roles: [],
    acc_company_settings: (opts.settings ?? []).map((r) => ({ ...r })),
    acc_deposit_invoices: [],
    acc_credit_notes: [], acc_credit_note_lines: [],
    payment_vouchers: [{ id: 'pv-1', company_id: CO, pv_number: '2990-CRF-2609-001', status: 'POSTED' }],
    journal_entries: [], journal_entry_lines: [],
  }, opts.missing ?? {}, [], ['journal_entry_lines']);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('user' as never, { id: SCM_SYSTEM_STAFF_ID } as never);
    c.set('houzsUser' as never, { name: 'Chew', permissions_set: opts.perms ?? PV_KEYS } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    c.set('companies' as never, [{ id: CO, code: '2990' }] as never);
    c.set('companyCode' as never, '2990' as never);
    await next();
  });
  app.route('/deposit-invoices', depositInvoices);
  return { app, sb };
}
const json = (app: Hono, path: string, method: string, body?: unknown) =>
  app.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

/** A payment row the way the panel inserts it (PAYMENT_COLS, no company). */
const payment = (id: string, over: Row = {}): Row => ({
  id, so_doc_no: '2990-SO-2609-001', paid_at: '2026-09-05', method: 'cash', merchant_provider: null, amount_sen: 100_000, created_by: 'u-1', company_id: CO, ...over,
});

const linesOf = (sb: ReturnType<typeof harness>['sb'], jeNo: string) => {
  const je = (sb.tables.journal_entries as Row[]).find((j) => j.je_no === jeNo)!;
  return (sb.tables.journal_entry_lines as Row[]).filter((l) => l.journal_entry_id === je.id)
    .map((l) => ({ code: l.account_code, dr: Number(l.debit_sen), cr: Number(l.credit_sen), party: l.party_code ?? null }));
};
const dis = (sb: ReturnType<typeof harness>['sb']) => sb.tables.acc_deposit_invoices as Row[];
const jes = (sb: ReturnType<typeof harness>['sb']) => sb.tables.journal_entries as Row[];

describe('the birth of a deposit invoice', () => {
  test('the switch off: a booked payment gets no deposit invoice', async () => {
    const { sb } = harness();
    await bookSoPaymentBestEffort(sb, payment('p-1'), 'payment');
    expect(jes(sb).map((j) => j.source_type)).toEqual(['SOPAY']);
    expect(dis(sb)).toHaveLength(0);
  });

  test('the switch on from 2026-09-01: a payment on 09-05 is invoiced {co}-DI-2609-001 and posted Dr AR (the customer) / Cr 509-0000 on its day; the next takes 002', async () => {
    const { sb } = harness({ settings: [ON] });
    await bookSoPaymentBestEffort(sb, payment('p-1'), 'payment');
    expect(dis(sb)).toHaveLength(1);
    const di = dis(sb)[0]!;
    expect(di).toMatchObject({
      di_number: '2990-DI-2609-001', status: 'ISSUED', payment_source: 'SOPAY', payment_id: 'p-1', so_doc_no: '2990-SO-2609-001',
      party_code: 'cust-larding', party_name: 'Larding Chen', invoice_date: '2026-09-05', amount_sen: 100_000, method: 'cash', company_id: CO,
    });
    expect(typeof di.je_no).toBe('string');
    const je = jes(sb).find((j) => j.source_type === 'DI')!;
    expect(je).toMatchObject({ source_doc_no: '2990-DI-2609-001', entry_date: '2026-09-05', je_no: di.je_no });
    expect(linesOf(sb, String(di.je_no))).toEqual([
      { code: '300-0000', dr: 100_000, cr: 0, party: 'cust-larding' },
      { code: '509-0000', dr: 0, cr: 100_000, party: null },
    ]);
    await bookSoPaymentBestEffort(sb, payment('p-2', { amount_sen: 50_000, paid_at: '2026-09-06' }), 'payment');
    expect(dis(sb).map((d) => d.di_number)).toEqual(['2990-DI-2609-001', '2990-DI-2609-002']);
  });

  test('a payment before the start day, and one on an order that already carries a live invoice, get none — each for its own reason', async () => {
    const { sb } = harness({ settings: [ON] });
    const early = await issueDepositInvoice(sb, { paymentId: 'p-old', soDocNo: '2990-SO-2609-001', paidAt: '2026-08-30', amountSen: 100_000 }, false);
    expect(early).toEqual({ ok: true, status: 'not_due', why: 'before_start' });
    const invoiced = await issueDepositInvoice(sb, { paymentId: 'p-bal', soDocNo: '2990-SO-2607-019', paidAt: '2026-09-05', amountSen: 400_000 }, false);
    expect(invoiced).toEqual({ ok: true, status: 'not_due', why: 'invoice_exists' });
    /* A cancelled invoice is no invoice: the order is back to deposits. */
    (sb.tables.sales_invoices as Row[])[0]!.status = 'CANCELLED';
    const again = await issueDepositInvoice(sb, { paymentId: 'p-bal', soDocNo: '2990-SO-2607-019', paidAt: '2026-09-05', amountSen: 400_000 }, false);
    expect(again).toMatchObject({ ok: true, status: 'issued', diNumber: '2990-DI-2609-001' });
    expect(dis(sb)).toHaveLength(1);
  });

  test('a payment on a cancelled order earns no deposit invoice — at the hook and in the backlog (docs/bugs/0832)', async () => {
    const { app, sb } = harness({ settings: [ON], payments: [payment('p-1'), payment('p-x', { so_doc_no: '2990-SO-2609-009' })] });
    const refund = await issueDepositInvoice(sb, { paymentId: 'p-x', soDocNo: '2990-SO-2609-009', paidAt: '2026-09-05', amountSen: 100_000 }, false);
    expect(refund).toEqual({ ok: true, status: 'not_due', why: 'order_not_live' });
    await bookSoPaymentBestEffort(sb, payment('p-x', { so_doc_no: '2990-SO-2609-009' }), 'payment');
    expect(dis(sb)).toHaveLength(0);
    const st = await json(app, '/deposit-invoices/settings', 'GET');
    expect(await st.json()).toMatchObject({ missingCount: 1 });
    const issue = await json(app, '/deposit-invoices/issue-missing', 'POST', {});
    expect(await issue.json()).toEqual({ ok: true, issued: ['2990-DI-2609-001'], skipped: [] });
  });

  describe('money taken while the order was a draft (owner 2026-12-21)', () => {
    const DRAFT = '2990-SO-2609-010';
    const go = (sb: ReturnType<typeof harness>['sb'], fromStatus: string | null, toStatus: string) => {
      (sb.tables.mfg_sales_orders as Row[]).find((o) => o.doc_no === DRAFT)!.status = toStatus;
      return issueDepositInvoicesOnceLive(sb, { companyId: CO, soDocNo: DRAFT, fromStatus, toStatus });
    };

    test('gets its deposit invoices the moment the order is confirmed, each dated the day it was paid, and only once', async () => {
      const pays = [payment('p-2', { so_doc_no: DRAFT, amount_sen: 50_000, paid_at: '2026-09-08' }), payment('p-1', { so_doc_no: DRAFT, paid_at: '2026-09-05' })];
      const { sb } = harness({ settings: [ON], payments: pays });
      for (const p of pays) await bookSoPaymentBestEffort(sb, p, 'payment');
      expect(dis(sb)).toHaveLength(0);
      await go(sb, 'DRAFT', 'CONFIRMED');
      expect(dis(sb).map((d) => [d.di_number, d.payment_id, d.invoice_date, d.amount_sen, d.party_code])).toEqual([
        ['2990-DI-2609-001', 'p-1', '2026-09-05', 100_000, 'cust-draft'],
        ['2990-DI-2609-002', 'p-2', '2026-09-08', 50_000, 'cust-draft'],
      ]);
      expect(jes(sb).filter((j) => j.source_type === 'DI').map((j) => j.entry_date)).toEqual(['2026-09-05', '2026-09-08']);
      await go(sb, 'DRAFT', 'CONFIRMED');
      expect(dis(sb)).toHaveLength(2);
    });

    test('straight from draft to production counts too; a move between live statuses, or to cancelled, issues nothing', async () => {
      const pays = [payment('p-1', { so_doc_no: DRAFT })];
      const inProduction = harness({ settings: [ON], payments: pays }).sb;
      await go(inProduction, 'DRAFT', 'IN_PRODUCTION');
      expect(dis(inProduction)).toHaveLength(1);
      const { sb } = harness({ settings: [ON], payments: pays });
      await go(sb, 'CONFIRMED', 'IN_PRODUCTION');
      await go(sb, 'DRAFT', 'CANCELLED');
      expect(dis(sb)).toHaveLength(0);
    });

    test("AutoCount's own deposit, a refund row, and a payment before the start day get none", async () => {
      const { sb } = harness({ settings: [ON], payments: [
        payment('p-old', { so_doc_no: DRAFT, method: 'imported' }),
        payment('p-back', { so_doc_no: DRAFT, method: 'refund', amount_sen: -20_000 }),
        payment('p-early', { so_doc_no: DRAFT, paid_at: '2026-08-30' }),
      ] });
      await go(sb, 'DRAFT', 'CONFIRMED');
      expect(dis(sb)).toHaveLength(0);
    });

    describe('and had partly left it by then', () => {
      const p1 = payment('p-1', { so_doc_no: DRAFT, paid_at: '2026-09-05' });
      const p2 = payment('p-2', { so_doc_no: DRAFT, amount_sen: 50_000, paid_at: '2026-09-08' });
      const movedAway = (amountSen: number, day: string): Row => payment('p-out', {
        so_doc_no: DRAFT, method: 'converted', amount_sen: -amountSen, paid_at: day, mirror_of_payment_id: 'p-new', converted_to_so_doc_no: '2990-SO-2609-001',
      });
      const refunded = payment('p-back', { so_doc_no: DRAFT, method: 'converted', amount_sen: -20_000, paid_at: '2026-09-09', refund_pv_id: 'pv-1' });
      const notes = (sb: ReturnType<typeof harness>['sb']) => (sb.tables.acc_credit_notes as Row[])
        .map((n) => [n.source_doc_no, n.note_date, n.total_sen, n.converted_payment_id ?? n.refund_pv_id, n.status]);
      const sold = (sb: ReturnType<typeof harness>['sb']) => (sb.tables.journal_entry_lines as Row[]).filter((l) => l.account_code === '509-0000')
        .reduce((t, l) => t + Number(l.credit_sen) - Number(l.debit_sen), 0);

      test('a move and a refund come off the invoices on their own days, so the sale stands once, and only once', async () => {
        const { sb } = harness({ settings: [ON], payments: [p1, p2, movedAway(30_000, '2026-09-06'), refunded] });
        await go(sb, 'DRAFT', 'CONFIRMED');
        expect(notes(sb)).toEqual([
          ['2990-DI-2609-001', '2026-09-06', 30_000, 'p-new', 'POSTED'],
          ['2990-DI-2609-001', '2026-09-09', 20_000, 'pv-1', 'POSTED'],
        ]);
        expect((sb.tables.acc_credit_notes as Row[]).map((n) => n.reason)).toEqual([
          expect.stringContaining('Moved to 2990-SO-2609-001'), expect.stringContaining('Refund 2990-CRF-2609-001'),
        ]);
        expect(sold(sb)).toBe(100_000);
        await go(sb, 'DRAFT', 'CONFIRMED');
        expect(notes(sb)).toHaveLength(2);
      });

      test('it draws on the invoices dated by its day and no later one; money that left before the first of them was never on one', async () => {
        const over = harness({ settings: [ON], payments: [p1, p2, movedAway(120_000, '2026-09-06')] }).sb;
        await go(over, 'DRAFT', 'CONFIRMED');
        expect(notes(over)).toEqual([['2990-DI-2609-001', '2026-09-06', 100_000, 'p-new', 'POSTED']]);
        expect(dis(over).map((d) => d.credit_note_id != null)).toEqual([true, false]);
        const before = harness({ settings: [ON], payments: [p1, movedAway(30_000, '2026-09-04')] }).sb;
        await go(before, 'DRAFT', 'CONFIRMED');
        expect(notes(before)).toEqual([]);
        expect(sold(before)).toBe(100_000);
      });

      test('Issue them does the same, and adds only what an earlier note does not answer for', async () => {
        const live = (r: Row): Row => ({ ...r, so_doc_no: '2990-SO-2609-001' });
        const { app, sb } = harness({ settings: [ON], payments: [live(p1), live({ ...p2, paid_at: '2026-09-05' }), live(movedAway(120_000, '2026-09-06'))] });
        await issueDepositInvoice(sb, { paymentId: 'p-1', soDocNo: '2990-SO-2609-001', paidAt: '2026-09-05', amountSen: 100_000 }, false);
        await takeFromDepositInvoices(sb, {
          companyId: CO, noteDate: '2026-09-06', soDocNo: '2990-SO-2609-001', amountSen: 120_000, actor: null, taker: { kind: 'convert', paymentId: 'p-new', toDocNo: '2990-SO-2609-001' },
        });
        expect(notes(sb)).toEqual([['2990-DI-2609-001', '2026-09-06', 100_000, 'p-new', 'POSTED']]);
        expect(await (await json(app, '/deposit-invoices/issue-missing', 'POST', {})).json()).toEqual({ ok: true, issued: ['2990-DI-2609-002'], skipped: [] });
        expect(notes(sb)).toEqual([
          ['2990-DI-2609-001', '2026-09-06', 100_000, 'p-new', 'POSTED'],
          ['2990-DI-2609-002', '2026-09-06', 20_000, 'p-new', 'POSTED'],
        ]);
        expect(sold(sb)).toBe(30_000);
      });

      const LIVE = '2990-SO-2609-001';
      const onLive = (r: Row): Row => ({ ...r, so_doc_no: LIVE });
      const issueP2 = (sb: ReturnType<typeof harness>['sb']) => issueDepositInvoice(sb, { paymentId: 'p-2', soDocNo: LIVE, paidAt: '2026-09-08', amountSen: 50_000 }, false);
      const pressIssue = async (app: Hono) => (await json(app, '/deposit-invoices/issue-missing', 'POST', {})).json();

      test('an earlier note counts on whichever invoice it stands: the late invoice is the older one, and only the rest comes off it', async () => {
        const { app, sb } = harness({ settings: [ON], payments: [onLive(p1), onLive(p2), onLive(movedAway(80_000, '2026-09-09'))] });
        await issueP2(sb);
        await takeFromDepositInvoices(sb, {
          companyId: CO, noteDate: '2026-09-09', soDocNo: LIVE, amountSen: 80_000, actor: null, taker: { kind: 'convert', paymentId: 'p-new', toDocNo: '2990-SO-2607-019' },
        });
        expect(notes(sb)).toEqual([['2990-DI-2609-001', '2026-09-09', 50_000, 'p-new', 'POSTED']]);
        const right = [['2990-DI-2609-001', '2026-09-09', 50_000, 'p-new', 'POSTED'], ['2990-DI-2609-002', '2026-09-09', 30_000, 'p-new', 'POSTED']];
        expect(await pressIssue(app)).toEqual({ ok: true, issued: ['2990-DI-2609-002'], skipped: [] });
        expect(dis(sb).map((d) => [d.payment_id, d.invoice_date])).toEqual([['p-2', '2026-09-08'], ['p-1', '2026-09-05']]);
        expect(notes(sb)).toEqual(right);
        expect(sold(sb)).toBe(70_000);
        expect(await pressIssue(app)).toEqual({ ok: true, issued: [], skipped: [] });
        expect(notes(sb)).toEqual(right);
      });

      test('an order it issues nothing for is left as it is', async () => {
        const { app, sb } = harness({ settings: [ON], payments: [onLive(p2), onLive(movedAway(30_000, '2026-09-09'))] });
        await issueP2(sb);
        expect(await pressIssue(app)).toEqual({ ok: true, issued: [], skipped: [] });
        expect(notes(sb)).toEqual([]);
        expect(sold(sb)).toBe(50_000);
      });

      test('a note raised but never posted is posted when the next late invoice of its order comes', async () => {
        const { app, sb } = harness({ settings: [ON], payments: [onLive(p1), onLive(p2), onLive(movedAway(30_000, '2026-09-09'))] });
        await issueP2(sb);
        await takeFromDepositInvoices(sb, {
          companyId: CO, noteDate: '2026-09-09', soDocNo: LIVE, amountSen: 30_000, actor: null, taker: { kind: 'convert', paymentId: 'p-new', toDocNo: '2990-SO-2607-019' },
        });
        const entry = jes(sb).find((j) => j.source_type === 'CN')!;
        sb.tables.journal_entries = jes(sb).filter((j) => j !== entry);
        sb.tables.journal_entry_lines = (sb.tables.journal_entry_lines as Row[]).filter((l) => l.journal_entry_id !== entry.id);
        Object.assign((sb.tables.acc_credit_notes as Row[])[0]!, { status: 'DRAFT', je_no: null });
        expect(sold(sb)).toBe(50_000);
        expect(await pressIssue(app)).toEqual({ ok: true, issued: ['2990-DI-2609-002'], skipped: [] });
        expect(notes(sb)).toEqual([['2990-DI-2609-001', '2026-09-09', 30_000, 'p-new', 'POSTED']]);
        expect(sold(sb)).toBe(120_000);
      });

      test('a refund whose voucher is cancelled took nothing; one that cannot be read is named, and the other orders go on', async () => {
        const rows = [onLive(p2), onLive({ ...refunded, paid_at: '2026-09-10' })];
        const cancelled = harness({ settings: [ON], payments: rows });
        cancelled.sb.tables.payment_vouchers![0]!.status = 'CANCELLED';
        expect(await pressIssue(cancelled.app)).toEqual({ ok: true, issued: ['2990-DI-2609-001'], skipped: [] });
        expect(notes(cancelled.sb)).toEqual([]);

        const unread = harness({ settings: [ON], payments: [...rows, payment('p-3', { so_doc_no: '2990-SO-2609-011', paid_at: '2026-09-12' })], missing: { payment_vouchers: ['status'] } });
        (unread.sb.tables.mfg_sales_orders as Row[]).push({ doc_no: '2990-SO-2609-011', company_id: CO, debtor_code: null, debtor_name: 'Next', customer_id: 'cust-next', status: 'CONFIRMED' });
        expect(await pressIssue(unread.app)).toEqual({
          ok: true, issued: ['2990-DI-2609-001', '2990-DI-2609-002'], skipped: [{ paymentId: LIVE, why: expect.stringContaining(`what had left ${LIVE} stays on its deposit invoices: refund voucher`) }],
        });
      });
    });
  });

  test('money moved over from another order is invoiced on the day of the move, not on its old paid day', async () => {
    const moved = payment('p-moved', { method: 'converted', paid_at: '2026-06-09', created_at: '2026-09-12T17:30:00Z' });
    const { app, sb } = harness({ settings: [ON], payments: [payment('p-2', { paid_at: '2026-09-20', created_at: '2026-09-20T02:00:00Z' }), moved] });
    const missing = await missingDepositInvoices(sb, CO);
    expect(missing.ok && missing.payments.map((p) => [p.id, p.paid_at])).toEqual([['p-moved', '2026-09-13'], ['p-2', '2026-09-20']]);
    const issue = await json(app, '/deposit-invoices/issue-missing', 'POST', {});
    expect(await issue.json()).toEqual({ ok: true, issued: ['2990-DI-2609-001', '2990-DI-2609-002'], skipped: [] });
    expect(dis(sb).map((d) => [d.payment_id, d.invoice_date])).toEqual([['p-moved', '2026-09-13'], ['p-2', '2026-09-20']]);
  });

  test('issuing twice for one payment finds the standing invoice: one row, one journal', async () => {
    const { sb } = harness({ settings: [ON] });
    const first = await issueDepositInvoice(sb, { paymentId: 'p-1', soDocNo: '2990-SO-2609-001', paidAt: '2026-09-05', amountSen: 100_000 }, false);
    const second = await issueDepositInvoice(sb, { paymentId: 'p-1', soDocNo: '2990-SO-2609-001', paidAt: '2026-09-05', amountSen: 100_000 }, false);
    expect(first).toMatchObject({ ok: true, status: 'issued', diNumber: '2990-DI-2609-001' });
    expect(second).toMatchObject({ ok: true, status: 'already_issued', diNumber: '2990-DI-2609-001' });
    expect(dis(sb)).toHaveLength(1);
    expect(jes(sb).filter((j) => j.source_type === 'DI')).toHaveLength(1);
  });
});

describe('the invoice follows the payment', () => {
  test('an edit that moves the amount cancels the invoice by contra and issues the next number; one that moves nothing is left alone', async () => {
    const { sb } = harness({ settings: [ON] });
    await bookSoPaymentBestEffort(sb, payment('p-1'), 'payment');
    await reissueDepositInvoiceBestEffort(sb, { paymentId: 'p-1', docNo: '2990-SO-2609-001', paidAt: '2026-09-05', amountSen: 100_000, method: 'cash' });
    expect(dis(sb)).toHaveLength(1);
    await reissueDepositInvoiceBestEffort(sb, { paymentId: 'p-1', docNo: '2990-SO-2609-001', paidAt: '2026-09-05', amountSen: 80_000, method: 'cash' });
    expect(dis(sb).map((d) => [d.di_number, d.status, d.amount_sen])).toEqual([
      ['2990-DI-2609-001', 'CANCELLED', 100_000],
      ['2990-DI-2609-002', 'ISSUED', 80_000],
    ]);
    expect(dis(sb)[0]).toMatchObject({ cancel_reason: 'payment on 2990-SO-2609-001 edited — re-issued' });
    expect(jes(sb).map((j) => j.source_type)).toEqual(['SOPAY', 'DI', 'DI_REVERSAL', 'DI']);
    const contra = jes(sb).find((j) => j.source_type === 'DI_REVERSAL')!;
    expect(linesOf(sb, String(contra.je_no))).toEqual([
      { code: '300-0000', dr: 0, cr: 100_000, party: 'cust-larding' },
      { code: '509-0000', dr: 100_000, cr: 0, party: null },
    ]);
  });

  test('a deleted payment cancels its invoice by contra, kept on file with the reason', async () => {
    const { sb } = harness({ settings: [ON] });
    await bookSoPaymentBestEffort(sb, payment('p-1'), 'payment');
    await cancelDepositInvoiceForPaymentBestEffort(sb, { paymentId: 'p-1', reason: 'payment on 2990-SO-2609-001 deleted' });
    expect(dis(sb)).toEqual([expect.objectContaining({ di_number: '2990-DI-2609-001', status: 'CANCELLED', cancel_reason: 'payment on 2990-SO-2609-001 deleted' })]);
    expect(jes(sb).map((j) => j.source_type)).toEqual(['SOPAY', 'DI', 'DI_REVERSAL']);
    /* Nothing standing: a second delete has nothing to cancel and says nothing. */
    await cancelDepositInvoiceForPaymentBestEffort(sb, { paymentId: 'p-1', reason: 'again' });
    expect(jes(sb)).toHaveLength(3);
  });
});

describe('an invoice with a credit note against it stays (the closed-DI guard, owner 2026-09-21)', () => {
  /* A note naming the invoice: the final invoice's close-out by default; a refund's or a conversion's note with the voucher / row that raised it. */
  const noteOn = (sb: ReturnType<typeof harness>['sb'], di: Row, over: Row = {}) => {
    (sb.tables.acc_credit_notes as Row[]).push({
      id: 'cn-1', company_id: CO, note_number: '2990-CN-2609-003', kind: 'CN', status: 'POSTED', source_doc_no: di.di_number,
      total_sen: di.amount_sen, refund_pv_id: null, converted_payment_id: null, note_date: '2026-09-20', ...over,
    });
  };

  test('closed by the final invoice: a payment edit issues nothing and contras nothing, a delete leaves it, the page refuses and names the note', async () => {
    const { app, sb } = harness({ settings: [ON] });
    await bookSoPaymentBestEffort(sb, payment('p-1'), 'payment');
    const di = dis(sb)[0]!;
    noteOn(sb, di);
    di.credit_note_id = 'cn-1';
    await reissueDepositInvoiceBestEffort(sb, { paymentId: 'p-1', docNo: '2990-SO-2609-001', paidAt: '2026-09-05', amountSen: 80_000, method: 'cash' });
    expect(dis(sb).map((d) => [d.di_number, d.status, d.amount_sen, d.credit_note_id])).toEqual([['2990-DI-2609-001', 'ISSUED', 100_000, 'cn-1']]);
    expect(jes(sb).map((j) => j.source_type)).toEqual(['SOPAY', 'DI']);
    await cancelDepositInvoiceForPaymentBestEffort(sb, { paymentId: 'p-1', reason: 'payment on 2990-SO-2609-001 deleted' });
    expect(dis(sb)[0]).toMatchObject({ status: 'ISSUED' });
    expect(dis(sb)[0]!.cancel_reason ?? null).toBeNull();
    expect(jes(sb)).toHaveLength(2);
    const refused = await json(app, `/deposit-invoices/${di.id}/cancel`, 'POST', { reason: 'Customer changed order' });
    expect(refused.status).toBe(409);
    const body = await refused.json() as { error: string; reason: string };
    expect(body.error).toBe('invoice_noted');
    expect(body.reason).toContain('2990-DI-2609-001');
    expect(body.reason).toContain('2990-CN-2609-003');
    /* The client filter passes a refusal sentence only under 200 characters (docs/bugs/0821). */
    expect(body.reason.length).toBeLessThan(200);
    expect(dis(sb)[0]).toMatchObject({ status: 'ISSUED' });
  });

  test('a partial refund note is a note too: the invoice stands for the remainder, an edit re-issues nothing, the page refuses', async () => {
    const { app, sb } = harness({ settings: [ON] });
    await bookSoPaymentBestEffort(sb, payment('p-1'), 'payment');
    const di = dis(sb)[0]!;
    noteOn(sb, di, { id: 'cn-2', note_number: '2990-CN-2609-004', total_sen: 30_000, refund_pv_id: 'pv-1' });
    await reissueDepositInvoiceBestEffort(sb, { paymentId: 'p-1', docNo: '2990-SO-2609-001', paidAt: '2026-09-05', amountSen: 80_000, method: 'cash' });
    expect(dis(sb).map((d) => [d.di_number, d.status, d.amount_sen])).toEqual([['2990-DI-2609-001', 'ISSUED', 100_000]]);
    expect(jes(sb).map((j) => j.source_type)).toEqual(['SOPAY', 'DI']);
    const refused = await json(app, `/deposit-invoices/${di.id}/cancel`, 'POST', { reason: 'Customer changed order' });
    expect(refused.status).toBe(409);
    expect((await refused.json() as { reason: string }).reason).toContain('2990-CN-2609-004');
    /* A cancelled note is no note: with it gone the invoice may be cancelled again. */
    (sb.tables.acc_credit_notes as Row[])[0]!.status = 'CANCELLED';
    const cancelled = await json(app, `/deposit-invoices/${di.id}/cancel`, 'POST', { reason: 'Customer changed order' });
    expect(cancelled.status).toBe(200);
    expect(dis(sb)[0]).toMatchObject({ status: 'CANCELLED' });
  });
});

describe('the routes', () => {
  test('the list, filtered by status; one invoice opens with its payment', async () => {
    const { app, sb } = harness({ settings: [ON], payments: [payment('p-1'), payment('p-2', { amount_sen: 50_000 })] });
    await bookSoPaymentBestEffort(sb, payment('p-1'), 'payment');
    await bookSoPaymentBestEffort(sb, payment('p-2', { amount_sen: 50_000 }), 'payment');
    await cancelDepositInvoiceForPaymentBestEffort(sb, { paymentId: 'p-2', reason: 'test' });
    const all = await json(app, '/deposit-invoices', 'GET');
    expect(all.status).toBe(200);
    expect((await all.json() as { rows: Row[] }).rows.map((r) => r.di_number)).toEqual(['2990-DI-2609-002', '2990-DI-2609-001']);
    const issued = await json(app, '/deposit-invoices?status=ISSUED', 'GET');
    expect((await issued.json() as { rows: Row[] }).rows.map((r) => r.di_number)).toEqual(['2990-DI-2609-001']);
    const id = String(dis(sb)[0]!.id);
    const one = await json(app, `/deposit-invoices/${id}`, 'GET');
    expect(one.status).toBe(200);
    const b = await one.json() as { invoice: Row; payment: Row | null };
    expect(b.invoice).toMatchObject({ di_number: '2990-DI-2609-001' });
    expect(b.payment).toMatchObject({ id: 'p-1', method: 'cash', amount_sen: 100_000 });
  });

  test('the switch: off by default with nothing missing; switching on needs a start day; on from a past day counts the payments left behind, and the button issues them', async () => {
    const { app, sb } = harness({
      payments: [payment('p-1'), payment('p-2', { paid_at: '2026-08-20' }), payment('p-3', { so_doc_no: '2990-SO-2607-019', paid_at: '2026-09-07' })],
    });
    const off = await json(app, '/deposit-invoices/settings', 'GET');
    expect(await off.json()).toEqual({ settings: { enabled: false, fromDate: null }, missingCount: 0, deliveredUninvoicedCount: 0 });
    const noDay = await json(app, '/deposit-invoices/settings', 'POST', { enabled: true });
    expect(noDay.status).toBe(400);
    expect((await noDay.json() as { error: string }).error).toBe('from_date_required');
    const badDay = await json(app, '/deposit-invoices/settings', 'POST', { enabled: true, fromDate: '1/9/2026' });
    expect(badDay.status).toBe(400);
    expect((await badDay.json() as { error: string }).error).toBe('bad_from_date');
    const on = await json(app, '/deposit-invoices/settings', 'POST', { enabled: true, fromDate: '2026-09-01' });
    expect(on.status).toBe(200);
    /* p-1 is due; p-2 is before the start; p-3's order already has an invoice. */
    expect(await on.json()).toEqual({ ok: true, settings: { enabled: true, fromDate: '2026-09-01' }, missingCount: 1 });
    expect(sb.tables.acc_company_settings).toEqual([expect.objectContaining({ company_id: CO, deposit_invoice_enabled: true, deposit_invoice_from: '2026-09-01', updated_by: 'Chew' })]);
    const issue = await json(app, '/deposit-invoices/issue-missing', 'POST', {});
    expect(issue.status).toBe(200);
    expect(await issue.json()).toEqual({ ok: true, issued: ['2990-DI-2609-001'], skipped: [] });
    expect(dis(sb)).toEqual([expect.objectContaining({ payment_id: 'p-1', created_by: 'Chew' })]);
    const after = await json(app, '/deposit-invoices/settings', 'GET');
    expect(await after.json()).toEqual({ settings: { enabled: true, fromDate: '2026-09-01' }, missingCount: 0, deliveredUninvoicedCount: 0 });
    /* Off again keeps the day for next time. */
    const offAgain = await json(app, '/deposit-invoices/settings', 'POST', { enabled: false, fromDate: '2026-09-01' });
    expect(await offAgain.json()).toMatchObject({ settings: { enabled: false, fromDate: '2026-09-01' }, missingCount: 0 });
  });

  test('cancel needs a reason and writes the contra; post again fills a missing journal; a cancelled invoice is not posted', async () => {
    const { app, sb } = harness({ settings: [ON] });
    await bookSoPaymentBestEffort(sb, payment('p-1'), 'payment');
    const id = String(dis(sb)[0]!.id);
    const noReason = await json(app, `/deposit-invoices/${id}/cancel`, 'POST', {});
    expect(noReason.status).toBe(400);
    expect((await noReason.json() as { error: string }).error).toBe('reason_required');
    /* An invoice whose journal was refused at birth: post again fills it. */
    dis(sb)[0]!.je_no = null;
    (sb.tables.journal_entries as Row[]).splice(0);
    (sb.tables.journal_entry_lines as Row[]).splice(0);
    const posted = await json(app, `/deposit-invoices/${id}/post`, 'POST', {});
    expect(posted.status).toBe(200);
    expect(await posted.json()).toMatchObject({ ok: true, status: 'posted' });
    expect(dis(sb)[0]!.je_no).toBe(jes(sb)[0]!.je_no);
    const cancelled = await json(app, `/deposit-invoices/${id}/cancel`, 'POST', { reason: 'Customer changed order' });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toMatchObject({ ok: true, status: 'cancelled', contraJeNo: expect.any(String) });
    expect(dis(sb)[0]).toMatchObject({ status: 'CANCELLED', cancel_reason: 'Customer changed order', cancelled_by: 'Chew' });
    expect(jes(sb).map((j) => j.source_type)).toEqual(['DI', 'DI_REVERSAL']);
    const twice = await json(app, `/deposit-invoices/${id}/cancel`, 'POST', { reason: 'again' });
    expect(await twice.json()).toMatchObject({ ok: true, status: 'already_cancelled' });
    const postCancelled = await json(app, `/deposit-invoices/${id}/post`, 'POST', {});
    expect(postCancelled.status).toBe(409);
  });

  test('the print sheets: in the order asked, each with its order and what had been received by that deposit', async () => {
    const pays = [
      payment('p-1', { paid_at: '2026-09-05', created_at: '2026-09-05T03:00:00Z' }),
      payment('p-2', { amount_sen: 50_000, paid_at: '2026-09-06', created_at: '2026-09-06T03:00:00Z' }),
      payment('p-3', { amount_sen: 30_000, paid_at: '2026-09-09', created_at: '2026-09-09T03:00:00Z' }),
    ];
    const { app, sb } = harness({ settings: [ON], payments: pays });
    Object.assign((sb.tables.mfg_sales_orders as Row[])[0]!, {
      ship_to_address: null, address1: '12 Jalan Satu', address2: null, address3: null, address4: null, postcode: '47300',
      city: 'Petaling Jaya', customer_state: 'Selangor', phone: '0123456789', email: 'larding@example.com', local_total_sen: 336_500,
    });
    for (const p of pays) await bookSoPaymentBestEffort(sb, p, 'payment');
    const [d1, d2] = dis(sb);
    const res = await json(app, `/deposit-invoices/sheets?ids=${String(d2!.id)},${String(d1!.id)},not-an-invoice`, 'GET');
    expect(res.status).toBe(200);
    const { sheets } = await res.json() as { sheets: Array<Row & { order: Row | null }> };
    /* As asked — an id that is no invoice here is skipped. */
    expect(sheets.map((x) => x.di_number)).toEqual(['2990-DI-2609-002', '2990-DI-2609-001']);
    /* By DI-002 (p-2): p-1 and p-2 had been received — never the later p-3. */
    expect(sheets[0]!.order).toMatchObject({
      address1: '12 Jalan Satu', postcode: '47300', city: 'Petaling Jaya', customer_state: 'Selangor',
      phone: '0123456789', email: 'larding@example.com', total_sen: 336_500, paid_to_date_sen: 150_000,
    });
    expect(sheets[1]!.order).toMatchObject({ paid_to_date_sen: 100_000 });
    expect(await (await json(app, '/deposit-invoices/sheets', 'GET')).json()).toEqual({ sheets: [] });
    const many = Array.from({ length: 201 }, (_, i) => `id-${i}`).join(',');
    expect((await json(app, `/deposit-invoices/sheets?ids=${many}`, 'GET')).status).toBe(400);
  });

  test('the switch, the backlog button, post and cancel answer 403 without the PV keys; reading does not', async () => {
    const { app, sb } = harness({ settings: [ON], perms: ['scm.access'] });
    await bookSoPaymentBestEffort(sb, payment('p-1'), 'payment');
    const id = String(dis(sb)[0]!.id);
    expect((await json(app, '/deposit-invoices', 'GET')).status).toBe(200);
    expect((await json(app, '/deposit-invoices/settings', 'GET')).status).toBe(200);
    expect((await json(app, '/deposit-invoices/settings', 'POST', { enabled: false })).status).toBe(403);
    expect((await json(app, '/deposit-invoices/issue-missing', 'POST', {})).status).toBe(403);
    expect((await json(app, `/deposit-invoices/${id}/post`, 'POST', {})).status).toBe(403);
    expect((await json(app, `/deposit-invoices/${id}/cancel`, 'POST', { reason: 'x' })).status).toBe(403);
  });
});
