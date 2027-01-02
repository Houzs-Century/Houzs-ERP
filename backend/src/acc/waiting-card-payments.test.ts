import { describe, expect, it } from 'vitest';
import { fakeSb, type Row } from '../scm/lib/fake-postgrest';
import { loadPaymentCandidates } from './settlement';
import { listOnce, recordedNotArrived, type PaymentCandidate } from './settlement-match';
import { loadWaitingCardAndCashPayments, loadWaitingCardPayments, type WaitingMerchant } from './waiting-card-payments';

const CO = 2;
const FROM = '2026-10-01';
const TO = '2026-12-30';

const MERCHANTS: WaitingMerchant[] = [
  { code: 'AEON', display_name: 'AEON', date_tolerance_days: 0, so_names: ['Pinelabs'] },
  { code: 'HLB', display_name: 'HLB', date_tolerance_days: 7, so_names: [] },
  { code: 'MBB', display_name: 'MBB', date_tolerance_days: 3, so_names: [] },
];

const pay = (id: string, paidAt: string, provider: string | null, method = 'merchant', company = CO): Row => ({
  id, company_id: company, so_doc_no: `SO-${id}`, paid_at: paidAt, amount_sen: 10000, approval_code: null,
  method, merchant_provider: provider, account_sheet: null, collected_by: null, created_by: null,
});

const SO_PAYMENTS: Row[] = [
  ...['AEON', 'HLB', 'MBB', 'Pinelabs', null].flatMap((provider) => [
    '2026-09-23', '2026-09-24', '2026-09-27', '2026-09-28', '2026-09-30', '2026-10-01',
    '2026-11-15T10:00:00+00:00', '2026-12-30T23:30:00+00:00', '2026-12-31', '2027-01-02', '2027-01-03', '2027-01-06', '2027-01-07',
  ].map((day) => pay(`${provider ?? 'none'}-${day.slice(0, 10)}`, day, provider))),
  pay('cash-before', '2026-09-30', null, 'cash'),
  pay('cash-first', '2026-10-01', null, 'cash'),
  pay('cash-last', '2026-12-30', null, 'cash'),
  pay('cash-after', '2026-12-31', null, 'cash'),
  pay('transfer', '2026-11-01', null, 'transfer'),
  pay('taken', '2026-11-02', 'HLB'),
  pay('previous', '2026-11-03', 'HLB'),
  pay('cancelled', '2026-11-04', 'HLB'),
  pay('other-company', '2026-11-05', 'HLB', 'merchant', 1),
];

function world() {
  const reads: string[] = [];
  const sb = fakeSb({
    mfg_sales_order_payments: SO_PAYMENTS.map((r) => ({ ...r })),
    sales_invoice_payments: [
      { id: 'si-1', company_id: CO, sales_invoice_id: 'inv-1', paid_at: '2026-09-25', amount_sen: 5000, approval_code: null, method: 'merchant', merchant_provider: 'HLB', account_sheet: null, collected_by: null, created_by: null },
      { id: 'si-2', company_id: CO, sales_invoice_id: 'inv-1', paid_at: '2026-09-25', amount_sen: 5000, approval_code: null, method: 'merchant', merchant_provider: 'MBB', account_sheet: null, collected_by: null, created_by: null },
    ],
    sales_invoices: [{ id: 'inv-1', company_id: CO, invoice_number: 'INV-1', debtor_name: 'Tan' }],
    mfg_sales_orders: [{ doc_no: 'SO-cancelled', company_id: CO, debtor_name: 'Lim', status: 'CANCELLED', salesperson_id: null }],
    acc_settlement_matches: [{ id: 1, company_id: CO, settlement_row_id: 1, payment_source: 'SOPAY', payment_id: 'taken' }],
    acc_previous_payment_records: [{ id: 1, company_id: CO, payment_source: 'SOPAY', payment_id: 'previous' }],
    acc_bank_card_settlements: [],
    staff: [],
  });
  const from = sb.from.bind(sb);
  sb.from = ((table: string) => { reads.push(table); return from(table); }) as typeof sb.from;
  return { sb, reads };
}

const TAKEN = new Set(['SOPAY:taken']);

async function readMerchantByMerchant() {
  const listed = new Set<string>();
  const card: PaymentCandidate[] = [];
  for (const m of MERCHANTS) {
    const got = await loadPaymentCandidates(world().sb, CO, m, FROM, TO);
    if (!got.ok) throw new Error(got.reason);
    card.push(...listOnce(recordedNotArrived(got.payments, TAKEN, TO), m.code, listed));
  }
  const cash = await loadPaymentCandidates(world().sb, CO, { display_name: 'Cash', date_tolerance_days: 0 }, FROM, TO, [], { cash: true });
  if (!cash.ok) throw new Error(cash.reason);
  return { card, cash: recordedNotArrived(cash.payments, TAKEN, TO).map((p) => ({ ...p, acquirerCode: null })) };
}

describe('the waiting payments, picked out of one read', () => {
  it('lists what reading each merchant on its own days lists, in the same order', async () => {
    const got = await loadWaitingCardAndCashPayments(world().sb, CO, MERCHANTS, FROM, TO);
    if (!got.ok) throw new Error(got.reason);
    const expected = await readMerchantByMerchant();
    expect(got.card).toEqual(expected.card);
    expect(got.cash).toEqual(expected.cash);
  });

  it("keeps each merchant to its own days, though the read is as wide as the widest", async () => {
    const got = await loadWaitingCardAndCashPayments(world().sb, CO, MERCHANTS, FROM, TO);
    if (!got.ok) throw new Error(got.reason);
    const ids = new Set(got.card.map((p) => p.id));
    expect(['HLB-2026-09-24', 'MBB-2026-09-28', 'AEON-2026-10-01', 'si-1'].filter((id) => !ids.has(id))).toEqual([]);
    expect(['HLB-2026-09-23', 'MBB-2026-09-27', 'AEON-2026-09-30', 'Pinelabs-2026-09-30', 'si-2', 'taken', 'previous', 'cancelled', 'other-company', 'transfer'].filter((id) => ids.has(id))).toEqual([]);
    expect(got.cash.map((p) => p.id).sort()).toEqual(['cash-first', 'cash-last']);
  });

  it('reads each payment table once, however many merchants there are', async () => {
    const both = world();
    await loadWaitingCardAndCashPayments(both.sb, CO, MERCHANTS, FROM, TO);
    const cards = world();
    await loadWaitingCardPayments(cards.sb, CO, MERCHANTS, FROM, TO);
    for (const { reads } of [both, cards]) {
      expect(reads.filter((t) => t === 'mfg_sales_order_payments')).toHaveLength(1);
      expect(reads.filter((t) => t === 'sales_invoice_payments')).toHaveLength(1);
    }
  });

  it('reads nothing for the card list when the company has no merchant, and still lists the cash', async () => {
    const cards = world();
    expect(await loadWaitingCardPayments(cards.sb, CO, [], FROM, TO)).toEqual({ ok: true, payments: [] });
    expect(cards.reads).toEqual([]);
    const both = await loadWaitingCardAndCashPayments(world().sb, CO, [], FROM, TO);
    if (!both.ok) throw new Error(both.reason);
    expect(both.card).toEqual([]);
    expect(both.cash.map((p) => p.id).sort()).toEqual(['cash-first', 'cash-last']);
  });
});
