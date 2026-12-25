import { describe, expect, it } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { alreadyKeyed, findKeyedPayment, type KeyedPayment, type PushedPayment } from './connect-payment-keyed';
import { connectOnlineType } from './connect-payment-map';

const row = (over: Partial<KeyedPayment> = {}): KeyedPayment => ({
  id: 'p1', so_doc_no: 'SO-1', amount_sen: 168200, paid_at: '2026-12-21', approval_code: '112106', note: null, standsForAnEarlierPush: false, ...over,
});
const push = (paidAt: string, ...codes: Array<string | null>): PushedPayment => ({
  connectPaymentId: 'c9', docNo: 'SO-1', amountSen: 168200, paidAt, codes,
});

describe('alreadyKeyed', () => {
  it('nothing like it in the ERP: a new payment', () => {
    expect(alreadyKeyed([], push('2026-12-21', '112106'))).toEqual({ kind: 'new' });
  });
  it('the same reference is the same payment, even keyed a day apart', () => {
    expect(alreadyKeyed([row()], push('2026-12-22', '112106'))).toEqual({ kind: 'same', id: 'p1' });
  });
  it('staff keyed the last characters of a long bank reference', () => {
    expect(alreadyKeyed([row({ approval_code: 'd41382' })], push('2026-12-21', '261201AAED41382'))).toEqual({ kind: 'same', id: 'p1' });
  });
  it('a row an earlier push already stands for is never dropped into: a person looks', () => {
    expect(alreadyKeyed([row({ standsForAnEarlierPush: true })], push('2026-12-22', '112106'))).toMatchObject({ kind: 'maybe', row: { id: 'p1' } });
  });
  it('the same transfer slip confirmed twice in Connect: the reference in the note is read', () => {
    const booked = row({ approval_code: null, standsForAnEarlierPush: true, note: 'Recorded from Houzs Connect (connect_payment_id=c1; ref 364929684M; paid by DuitNow)' });
    expect(alreadyKeyed([booked], push('2026-12-21', '364929684M'))).toMatchObject({ kind: 'maybe', row: { id: 'p1' } });
  });
  it('one slip that staff split over orders or amounts: a person looks', () => {
    expect(alreadyKeyed([row({ amount_sen: 100000 })], push('2026-12-21', '112106')).kind).toBe('maybe');
    expect(alreadyKeyed([row({ so_doc_no: 'SO-2' })], push('2026-12-21', '112106')).kind).toBe('maybe');
  });
  it('booked by this very push, which was cut off before it could say so', () => {
    const booked = row({ approval_code: null, standsForAnEarlierPush: true, note: 'Recorded from Houzs Connect (connect_payment_id=c9)' });
    expect(alreadyKeyed([booked], push('2026-12-21', null))).toEqual({ kind: 'same', id: 'p1' });
    expect(alreadyKeyed([row({ ...booked, note: 'Recorded from Houzs Connect (connect_payment_id=c99)' })], push('2026-12-21', null))).toEqual({ kind: 'new' });
  });
  it('a very short code or a word proves nothing: a person looks', () => {
    expect(alreadyKeyed([row({ approval_code: '382' })], push('2026-12-21', '261201AAED41382')).kind).toBe('maybe');
    expect(alreadyKeyed([row({ approval_code: 'DUITNOW' })], push('2026-12-21', 'DUITNOW')).kind).toBe('maybe');
  });
  it('keyed by hand with another reference on nearly the same day, or with none that week: a person looks', () => {
    expect(alreadyKeyed([row()], push('2026-12-20', 'X9988776')).kind).toBe('maybe');
    expect(alreadyKeyed([row({ approval_code: null })], push('2026-12-14', 'X9988776')).kind).toBe('maybe');
  });
  it('last month\'s equal instalment is another payment, with or without the same reference', () => {
    expect(alreadyKeyed([row({ paid_at: '2026-11-21', approval_code: '556677' })], push('2026-12-21', '112106'))).toEqual({ kind: 'new' });
    expect(alreadyKeyed([row({ paid_at: '2026-11-01' })], push('2026-12-21', '112106'))).toEqual({ kind: 'new' });
  });
  it('three equal transfers sent through Connect stay three payments', () => {
    const sent = ['a', 'b'].map((id) => row({ id, approval_code: null, standsForAnEarlierPush: true, note: `Recorded from Houzs Connect (connect_payment_id=${id}; ref 11111${id === 'a' ? 1 : 2})` }));
    expect(alreadyKeyed(sent, push('2026-12-21', '364929684M'))).toEqual({ kind: 'new' });
  });
});

describe('findKeyedPayment', () => {
  const store = (): Record<string, Row[]> => ({
    mfg_sales_order_payments: [
      { id: 'p1', company_id: 2, so_doc_no: 'SO-1', amount_sen: 168200, paid_at: '2026-12-21', approval_code: '112106', note: null },
      { id: 'p3', company_id: 1, so_doc_no: 'SO-1', amount_sen: 50000, paid_at: '2026-12-21', approval_code: '778899', note: null },
      { id: 'p4', company_id: 2, so_doc_no: 'SO-7', amount_sen: 40000, paid_at: '2026-12-21', approval_code: null, note: 'Recorded from Houzs Connect (connect_payment_id=c4; ref 364929684M)' },
    ],
    connect_payment_pushes: [],
  });
  const find = (sb: ReturnType<typeof fakeSb>, over: Partial<PushedPayment> = {}) =>
    findKeyedPayment(sb, { ...push('2026-12-21', '112106'), companyId: 2, ...over });

  it('finds the payment staff keyed on this order', async () => {
    expect(await find(fakeSb(store()))).toEqual({ ok: true, verdict: { kind: 'same', id: 'p1' } });
  });
  it('the row another push was recognised in is taken', async () => {
    const s = store();
    s.connect_payment_pushes = [{ company_id: 2, so_doc_no: 'SO-1', status: 'recorded', erp_payment_id: 'p1' }];
    expect(await find(fakeSb(s))).toMatchObject({ ok: true, verdict: { kind: 'maybe', row: { id: 'p1' } } });
  });
  it('finds the same reference on another order, in the note too', async () => {
    expect(await find(fakeSb(store()), { docNo: 'SO-9' })).toMatchObject({ verdict: { kind: 'maybe', row: { id: 'p1' } } });
    expect(await find(fakeSb(store()), { docNo: 'SO-9', codes: ['364929684M'] })).toMatchObject({ verdict: { kind: 'maybe', row: { id: 'p4' } } });
  });
  it('another company\'s payment is never read', async () => {
    expect(await find(fakeSb(store()), { amountSen: 50000, codes: ['778899'] })).toEqual({ ok: true, verdict: { kind: 'new' } });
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
