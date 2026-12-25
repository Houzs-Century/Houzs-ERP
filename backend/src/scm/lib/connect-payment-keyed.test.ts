import { describe, expect, it } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { alreadyKeyed, findKeyedPayment, type KeyedPayment } from './connect-payment-keyed';
import { connectOnlineType } from './connect-payment-map';

const row = (over: Partial<KeyedPayment> = {}): KeyedPayment => ({
  id: 'p1', paid_at: '2026-12-21', approval_code: '112106', fromConnect: false, ...over,
});

describe('alreadyKeyed', () => {
  const push = (paidAt: string, ...codes: Array<string | null>) => ({ paidAt, codes });

  it('nothing of this amount on the order: a new payment', () => {
    expect(alreadyKeyed([], push('2026-12-21', '112106'))).toEqual({ kind: 'new' });
  });
  it('the same reference is the same payment, even keyed a day apart', () => {
    expect(alreadyKeyed([row()], push('2026-12-22', '112106'))).toEqual({ kind: 'same', id: 'p1' });
  });
  it('staff keyed the last characters of a long bank reference', () => {
    expect(alreadyKeyed([row({ approval_code: 'd41382' })], push('2026-12-21', '261201AAED41382'))).toEqual({ kind: 'same', id: 'p1' });
  });
  it('a very short code proves nothing: a person looks', () => {
    expect(alreadyKeyed([row({ approval_code: '382' })], push('2026-12-21', '261201AAED41382'))).toEqual({ kind: 'maybe', paidAt: '2026-12-21' });
  });
  it('keyed by hand with another reference or none on nearly the same day: a person looks', () => {
    expect(alreadyKeyed([row({ approval_code: null })], push('2026-12-20', 'X9988776'))).toEqual({ kind: 'maybe', paidAt: '2026-12-21' });
  });
  it('last month\'s equal instalment is another payment', () => {
    expect(alreadyKeyed([row({ paid_at: '2026-11-21', approval_code: '556677' })], push('2026-12-21', '112106'))).toEqual({ kind: 'new' });
  });
  it('the same reference a month apart is not taken as the same payment', () => {
    expect(alreadyKeyed([row({ paid_at: '2026-11-01' })], push('2026-12-21', '112106'))).toEqual({ kind: 'new' });
  });
  it('three equal transfers sent through Connect stay three payments', () => {
    const sent = [row({ id: 'a', approval_code: null, fromConnect: true }), row({ id: 'b', approval_code: null, fromConnect: true })];
    expect(alreadyKeyed(sent, push('2026-12-21', '364929684M'))).toEqual({ kind: 'new' });
  });
});

describe('findKeyedPayment', () => {
  const store = (): Record<string, Row[]> => ({
    mfg_sales_order_payments: [
      { id: 'p1', company_id: 2, so_doc_no: 'SO-1', amount_sen: 168200, paid_at: '2026-12-21', approval_code: '112106' },
      { id: 'p2', company_id: 2, so_doc_no: 'SO-1', amount_sen: 168300, paid_at: '2026-12-21', approval_code: '112106' },
      { id: 'p3', company_id: 1, so_doc_no: 'SO-1', amount_sen: 50000, paid_at: '2026-12-21', approval_code: '112106' },
    ],
    connect_payment_pushes: [],
  });
  const push = { companyId: 2, docNo: 'SO-1', amountSen: 168200, paidAt: '2026-12-21', codes: ['112106'] };

  it('finds the payment staff keyed on this order', async () => {
    expect(await findKeyedPayment(fakeSb(store()), push)).toEqual({ ok: true, verdict: { kind: 'same', id: 'p1' } });
  });
  it('another amount or another company is not it', async () => {
    expect(await findKeyedPayment(fakeSb(store()), { ...push, amountSen: 50000 })).toEqual({ ok: true, verdict: { kind: 'new' } });
  });
});

describe('connectOnlineType', () => {
  const list = (...values: string[]) => (v: string) => values.find((x) => x.toLowerCase() === v.toLowerCase()) ?? null;

  it('a company that lists DuitNow keeps DuitNow', () => {
    expect(connectOnlineType(list('Bank Transfer', 'DuitNow'), 'duitnow')).toEqual({ value: 'DuitNow', paidAs: null });
  });
  it('a company without DuitNow books it as Bank Transfer and says so', () => {
    expect(connectOnlineType(list('Bank Transfer', 'TNG'), 'DuitNow')).toEqual({ value: 'Bank Transfer', paidAs: 'DuitNow' });
  });
  it('any other unknown sub-type still waits for a person', () => {
    expect(connectOnlineType(list('Bank Transfer'), 'GrabPay')).toEqual({ value: null, paidAs: null });
    expect(connectOnlineType(list('Bank Transfer'), null)).toEqual({ value: null, paidAs: null });
  });
});
