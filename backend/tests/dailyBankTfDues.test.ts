/* Daily Bank's "Trade finance to repay" (owner 2026-12-17: 在 payment 填了之后，delivery
   那边会显示（比如今天会显示未来需要还的 trade finance 的钱）), pinned on the real board
   handlers over fake PostgREST:
     • both boards, the original and the cash book, list every payment with a
       trade finance due date still owed on the day, soonest due first, with its
       state and the total;
     • a payment repaid by a posted debit of the same amount on the trade
       finance account, or by a repayment voucher saved but not approved yet,
       leaves the list; a reversed debit repays nothing; a cancelled payment,
       another company's and one dated after the day are never listed;
     • the list is shown only: no bank figure and no "Can move today" moves;
     • a list that cannot be read is said on the board, which still loads. */

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { cashbookBoardHandler, dailyBankHandler } from '../src/scm/routes/accounting-daily-bank';

const CO = 1;
const OTHER = 9;
const DAY = '2026-12-29';

const gl = (jeNo: string, date: string, code: string, dr: number, cr: number, over: Row = {}): Row => ({
  line_id: Math.random(), company_id: CO, je_no: jeNo, entry_date: date, source_type: 'PV', source_doc_no: null,
  line_no: 1, account_code: code, account_name: code, account_type: 'ASSET', debit_sen: dr, credit_sen: cr,
  party_type: null, party_code: null, party_name: null, notes: null, posted: true, posted_at: `${date}T10:00:00Z`,
  reversed: false, reversed_by_je: null, ...over,
});

const pv = (id: string, over: Row): Row => ({
  id, company_id: CO, pv_number: id.toUpperCase(), payee_name: 'DIGLANT', credit_account_code: '310-0100', voucher_date: '2026-11-20',
  tf_due_date: null, total_sen: 1_000_00, currency: 'MYR', exchange_rate: 1, purpose: 'SUPPLIER_PAYMENT', notes: null, bank_charge_sen: 0,
  status: 'POSTED', submitted_at: '2026-11-20T01:00:00Z', checked_at: '2026-11-20T02:00:00Z', approved_at: '2026-11-20T03:00:00Z', ...over,
});

function tables(): Record<string, Row[]> {
  return {
    accounts: [
      { company_id: CO, account_code: '310-0100', account_name: 'CASH AT BANK - MBB', account_type: 'ASSET', acc_money: true, is_active: true },
      { company_id: CO, account_code: '460-0009', account_name: 'TRADE FINANCE - MAYBANK', account_type: 'LIABILITY', acc_money: false, is_active: true },
      { company_id: CO, account_code: '900-L004', account_name: 'LOAN INTEREST', account_type: 'EXPENSE', acc_money: false, is_active: true },
      /* Another company's trade finance account of the same code. */
      { company_id: OTHER, account_code: '460-0009', account_name: 'TRADE FINANCE - MAYBANK', account_type: 'LIABILITY', acc_money: false, is_active: true },
    ],
    v_gl_entries: [
      gl('JE-OPEN', '2026-11-01', '310-0100', 50_000_00, 0, { source_type: 'OPENING' }),
      /* The bank repaid for pv-repaid: same amount, on its due date. */
      gl('JE-PAID', '2026-12-24', '460-0009', 3_094_410, 0),
      /* A debit that was reversed: it repays nothing. */
      gl('JE-UNDONE', '2026-12-28', '460-0009', 2_000_00, 0, { reversed: true, reversed_by_je: 'JE-CONTRA' }),
      /* Another company's repayment of the same amount as pv-today. */
      gl('JE-ELSEWHERE', '2026-12-29', '460-0009', 4_102_100, 0, { company_id: OTHER }),
    ],
    acc_acquirers: [],
    acc_account_roles: [],
    payment_vouchers: [
      pv('pv-today', { pv_number: 'HC-MBPV-2611-009', total_sen: 4_102_100, tf_due_date: '2026-12-29' }),
      pv('pv-late', { pv_number: 'HC-MBPV-2611-003', payee_name: 'EADECO', total_sen: 7_097_480, tf_due_date: '2027-01-08' }),
      pv('pv-overdue', { pv_number: 'HC-MBPV-2611-014', payee_name: 'DUNLOPILLO', total_sen: 2_000_00, tf_due_date: '2026-12-26' }),
      pv('pv-repaid', { pv_number: 'HC-MTPV-2611-006', total_sen: 3_094_410, tf_due_date: '2026-12-24' }),
      pv('pv-drafted', { pv_number: 'HC-MBPV-2612-002', payee_name: 'NB FURNITURE', total_sen: 3_075_400, tf_due_date: '2027-01-13', voucher_date: '2026-12-08' }),
      /* The repayment voucher for pv-drafted: saved, not approved. */
      pv('pv-settle', { pv_number: 'HC-Draft-2612-001', purpose: 'OTHER', status: 'DRAFT', total_sen: 3_100_000, voucher_date: '2026-12-28', submitted_at: null, checked_at: null, approved_at: null }),
      pv('pv-cancelled', { pv_number: 'HC-MBPV-2611-010', total_sen: 5_000_00, tf_due_date: '2026-12-30', status: 'CANCELLED' }),
      pv('pv-future', { pv_number: 'HC-MBPV-2612-030', total_sen: 6_000_00, tf_due_date: '2027-02-01', voucher_date: '2026-12-30' }),
      pv('pv-other', { company_id: OTHER, pv_number: 'ZZ-PV-1', total_sen: 7_000_00, tf_due_date: '2026-12-29' }),
    ],
    payment_voucher_lines: [
      { id: 'l-1', company_id: CO, pv_id: 'pv-settle', line_no: 1, debit_account_code: '460-0009', amount_sen: 3_075_400 },
      { id: 'l-2', company_id: CO, pv_id: 'pv-settle', line_no: 2, debit_account_code: '900-L004', amount_sen: 24_600 },
    ],
    acc_daily_bank_starts: [],
    acc_daily_bank_receipts: [],
    acc_daily_bank_voucher_skips: [],
    entity_audit_log: [],
    staff: [],
  };
}

function harness(t: Record<string, Row[]>, missing: Record<string, string[]> = {}) {
  const sb = fakeSb(t, missing);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, sb as never);
    c.set('companyId' as never, CO as never);
    c.set('houzsUser' as never, { id: 7, name: 'Chew', permissions_set: new Set(['scm.payment_voucher.post']) } as never);
    c.set('allowedCompanyIds' as never, [CO] as never);
    await next();
  });
  app.get('/daily-bank', dailyBankHandler as never);
  app.get('/cashbook', cashbookBoardHandler as never);
  return async (path: string) => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    return await res.json() as Row;
  };
}

describe('Trade finance to repay on Daily Bank', () => {
  test('both boards list what is still owed on the day, soonest first, with the total', async () => {
    const get = harness(tables());
    for (const path of [`/daily-bank?date=${DAY}`, `/cashbook?date=${DAY}`]) {
      const board = await get(path);
      expect((board.tfDues as Row[]).map((d) => [d.pvNumber, d.state, d.daysLeft, d.amountSen, d.payee])).toEqual([
        ['HC-MBPV-2611-014', 'overdue', -3, 2_000_00, 'DUNLOPILLO'],
        ['HC-MBPV-2611-009', 'today', 0, 4_102_100, 'DIGLANT'],
        ['HC-MBPV-2611-003', 'upcoming', 10, 7_097_480, 'EADECO'],
      ]);
      expect(board.tfDueSen).toBe(2_000_00 + 4_102_100 + 7_097_480);
      expect(board.tfDuesError).toBeNull();
    }
  });

  test('an earlier day lists what was owed then', async () => {
    const board = await harness(tables())('/daily-bank?date=2026-12-10');
    expect((board.tfDues as Row[]).map((d) => d.pvNumber)).toEqual([
      'HC-MTPV-2611-006', 'HC-MBPV-2611-014', 'HC-MBPV-2611-009', 'HC-MBPV-2611-003', 'HC-MBPV-2612-002',
    ]);
  });

  test('the list moves no bank figure', async () => {
    const withDues = await harness(tables())(`/daily-bank?date=${DAY}`);
    const t = tables();
    for (const v of t.payment_vouchers!) v.tf_due_date = null;
    const without = await harness(t)(`/daily-bank?date=${DAY}`);
    expect(without.tfDues).toEqual([]);
    for (const key of ['totalClosingSen', 'pendingApprovalSen', 'availableSen', 'blocks']) expect(withDues[key]).toEqual(without[key]);
  });

  test('a list that cannot be read is said on the board, which still loads', async () => {
    const board = await harness(tables(), { payment_vouchers: ['tf_due_date'] })(`/daily-bank?date=${DAY}`);
    expect(board.tfDues).toEqual([]);
    expect(String(board.tfDuesError)).toContain('tf_due_date');
    expect(board.blocks).toHaveLength(1);
  });
});
