/* A read bill's lines start on the account of the most similar line the same
   vendor's saved bills carried (owner 2026-12-07, 先改科目). Pinned:
     • words: letters only, months and filler words out;
     • a line takes the most alike past line's account when more than a third
       of the words are shared; the newer line wins a tie;
     • otherwise the account the vendor's past lines use most (the more recent
       on a tie), then the old remembered account, then nothing;
     • POST /payment-vouchers/line-accounts learns from the vendor's AP invoices
       (any supplier record with the same name) and plain vouchers to that
       payee, and from nothing cancelled, opening, paying a supplier,
       refunding a customer, another vendor's or another company's, and never
       offers a closed account.
   The route runs on the fake PostgREST, like tests/billEventSuggestions.test.ts. */

import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../src/scm/lib/fake-postgrest';
import { descriptionWords, suggestLineAccounts, wordOverlap } from '../src/acc/line-account-memory';
import { lineAccountsHandler } from '../src/scm/routes/pv-line-accounts';

describe('line words and likeness', () => {
  test('letters only; months, filler and one-letter bits are left out', () => {
    expect([...descriptionWords('Transport charges for NOV 2026 (3 trips) - RM 450')].sort())
      .toEqual(['CHARGES', 'TRANSPORT', 'TRIPS']);
    expect(descriptionWords(null).size).toBe(0);
  });

  test('shared words over all words of the two lines', () => {
    expect(wordOverlap(descriptionWords('sofa fabric'), descriptionWords('fabric sofa grey'))).toBeCloseTo(2 / 3);
    expect(wordOverlap(new Set(), new Set())).toBe(0);
  });
});

describe('suggestLineAccounts', () => {
  const past = [
    { description: 'Delivery transport charges', account: 'T' },
    { description: 'Sofa 3 seater fabric', account: 'G' },
    { description: 'Dining chair oak', account: 'G' },
    { description: 'Booking deposit for sofa', account: 'D' },
  ];

  test('a mixed bill: each line takes its own account', () => {
    expect(suggestLineAccounts(['3 Seater Sofa - Fabric', 'Transport charges', 'Booking deposit'], past, 'M'))
      .toEqual(['G', 'T', 'D']);
  });

  test('nothing alike: the account used most, else the remembered one, else nothing', () => {
    expect(suggestLineAccounts(['Misc item', null], past, 'M')).toEqual(['G', 'G']);
    expect(suggestLineAccounts(['Misc item'], [], 'M')).toEqual(['M']);
    expect(suggestLineAccounts(['Misc item'], [], null)).toEqual([null]);
  });

  test('one word shared of three is not alike', () => {
    expect(suggestLineAccounts(['Transport fee'], [{ description: 'Transport charges', account: 'T' }, { description: 'X', account: 'G' }, { description: 'Y', account: 'G' }], null))
      .toEqual(['G']);
  });

  test('ties go to the newer line, and to the account used more recently', () => {
    expect(suggestLineAccounts(['Transport charges'], [
      { description: 'Transport charges', account: 'NEW' },
      { description: 'Transport charges', account: 'OLD' },
    ], null)).toEqual(['NEW']);
    expect(suggestLineAccounts(['Misc'], [
      { description: 'a', account: 'NEW' },
      { description: 'b', account: 'OLD' },
    ], null)).toEqual(['NEW']);
  });
});

const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const S3 = '00000000-0000-4000-8000-000000000003';
const S9 = '00000000-0000-4000-8000-000000000009';

/* Every line that must NOT be learned reads "Deposit booking" — a perfect
   match for the third line asked — on an account naming why it is excluded,
   so a leak shows which rule broke. */
function tables(): Record<string, Row[]> {
  const bad = (id: string, account: string, co = 1) => ({ id: `${id}-l1`, company_id: co, line_no: 1, description: 'Deposit booking', debit_account_code: account });
  return {
    suppliers: [
      { id: S1, company_id: 1, name: 'Contoh Furniture Sdn Bhd', status: 'ACTIVE' },
      { id: S2, company_id: 1, name: 'CONTOH FURNITURE S/B', status: 'INACTIVE' },
      { id: S3, company_id: 1, name: 'Contoh Furniture 2 Trading', status: 'ACTIVE' },
      { id: S9, company_id: 2, name: 'Contoh Furniture Sdn Bhd', status: 'ACTIVE' },
    ],
    ap_invoices: [
      { id: 'ap1', company_id: 1, supplier_id: S1, status: 'POSTED', opening: false, created_at: '2026-10-01T02:00:00+00:00' },
      { id: 'ap2', company_id: 1, supplier_id: S2, status: 'PAID', opening: false, created_at: '2026-11-01T02:00:00+00:00' },
      { id: 'ap3', company_id: 1, supplier_id: S1, status: 'CANCELLED', opening: false, created_at: '2026-11-15T02:00:00+00:00' },
      { id: 'ap4', company_id: 1, supplier_id: S1, status: 'POSTED', opening: true, created_at: '2026-11-16T02:00:00+00:00' },
      { id: 'ap5', company_id: 1, supplier_id: S3, status: 'POSTED', opening: false, created_at: '2026-11-17T02:00:00+00:00' },
      { id: 'ap6', company_id: 1, supplier_id: S1, status: 'POSTED', opening: false, created_at: '2026-11-25T02:00:00+00:00' },
      { id: 'ap9', company_id: 2, supplier_id: S9, status: 'POSTED', opening: false, created_at: '2026-11-26T02:00:00+00:00' },
    ],
    ap_invoice_lines: [
      { invoice_id: 'ap1', company_id: 1, line_no: 1, description: 'Sofa 3 seater fabric', debit_account_code: 'EXP-GOODS' },
      { invoice_id: 'ap1', company_id: 1, line_no: 2, description: 'Transport charges Penang', debit_account_code: 'EXP-TRANSPORT' },
      { invoice_id: 'ap2', company_id: 1, line_no: 1, description: 'Dining chair oak', debit_account_code: 'EXP-GOODS' },
      { invoice_id: 'ap2', company_id: 1, line_no: 2, description: 'Coffee table walnut', debit_account_code: 'EXP-GOODS' },
      { invoice_id: 'ap2', company_id: 1, line_no: 3, description: 'Delivery transport charges', debit_account_code: 'EXP-TRANSPORT' },
      { invoice_id: 'ap2', company_id: 1, line_no: 4, description: 'Note only', debit_account_code: null },
      { ...bad('ap3', 'EXP-CANCELLED'), invoice_id: 'ap3' },
      { ...bad('ap4', 'EXP-OPENING'), invoice_id: 'ap4' },
      { ...bad('ap5', 'EXP-OTHER-VENDOR'), invoice_id: 'ap5' },
      { invoice_id: 'ap6', company_id: 1, line_no: 1, description: 'Sofa seater fabric grey', debit_account_code: 'EXP-CLOSED' },
      { ...bad('ap9', 'EXP-OTHER-COMPANY', 2), invoice_id: 'ap9' },
    ],
    payment_vouchers: [
      { id: 'pv1', company_id: 1, payee_name: 'Contoh Furniture Sdn. Bhd.', purpose: 'OTHER', status: 'POSTED', created_at: '2026-11-20T02:00:00+00:00' },
      { id: 'pv2', company_id: 1, payee_name: 'Contoh Furniture', purpose: 'SUPPLIER_PAYMENT', status: 'POSTED', created_at: '2026-11-21T02:00:00+00:00' },
      { id: 'pv3', company_id: 1, payee_name: 'Contoh Furniture', purpose: 'CUSTOMER_REFUND', status: 'POSTED', created_at: '2026-11-22T02:00:00+00:00' },
      { id: 'pv4', company_id: 1, payee_name: 'Contoh Furniture', purpose: 'OTHER', status: 'CANCELLED', created_at: '2026-11-23T02:00:00+00:00' },
      { id: 'pv9', company_id: 2, payee_name: 'Contoh Furniture', purpose: 'OTHER', status: 'POSTED', created_at: '2026-11-24T02:00:00+00:00' },
    ],
    payment_voucher_lines: [
      { pv_id: 'pv1', company_id: 1, line_no: 1, description: 'Booking deposit for sofa', debit_account_code: 'EXP-DEPOSIT' },
      { ...bad('pv2', 'EXP-AP-PAYMENT'), pv_id: 'pv2' },
      { ...bad('pv3', 'EXP-REFUND'), pv_id: 'pv3' },
      { ...bad('pv4', 'EXP-CANCELLED'), pv_id: 'pv4' },
      { ...bad('pv9', 'EXP-OTHER-COMPANY', 2), pv_id: 'pv9' },
    ],
    acc_vendor_memory: [
      { company_id: 1, vendor_key: 'CONTOH FURNITURE', debit_account_code: 'EXP-MEMO' },
      { company_id: 1, vendor_key: 'KEDAI LAIN', debit_account_code: 'EXP-MEMO' },
      { company_id: 1, vendor_key: 'KEDAI TUTUP', debit_account_code: 'EXP-CLOSED' },
    ],
    accounts: [
      ...['EXP-GOODS', 'EXP-TRANSPORT', 'EXP-DEPOSIT', 'EXP-MEMO', 'EXP-CANCELLED', 'EXP-OPENING', 'EXP-OTHER-VENDOR',
        'EXP-AP-PAYMENT', 'EXP-REFUND', 'EXP-OTHER-COMPANY'].map((account_code) => ({ company_id: 1, account_code, is_active: true })),
      { company_id: 1, account_code: 'EXP-CLOSED', is_active: false },
      { company_id: 2, account_code: 'EXP-OTHER-COMPANY', is_active: true },
    ],
  };
}

function appFor(perms: string[]) {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('supabase' as never, fakeSb(tables()) as never);
    c.set('companyId' as never, 1 as never);
    c.set('allowedCompanyIds' as never, [1] as never);
    c.set('houzsUser' as never, { id: 9, name: 'Tester', permissions_set: new Set(perms) } as never);
    await next();
  });
  app.post('/line-accounts', lineAccountsHandler as never);
  return app;
}

const ask = (body: unknown, perms = ['scm.payment_voucher.create']) =>
  appFor(perms).request('/line-accounts', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });

const LINES = ['3 Seater Sofa - Fabric (Grey)', 'Transport charges - Nov', 'Booking deposit', 'Misc item XYZ', null];
const WANT = ['EXP-GOODS', 'EXP-TRANSPORT', 'EXP-DEPOSIT', 'EXP-GOODS', 'EXP-GOODS'];

describe('POST /payment-vouchers/line-accounts', () => {
  test('an AP invoice: the picked supplier, its same-name records and its plain vouchers teach; nothing excluded leaks', async () => {
    const res = await ask({ supplierId: S1, payeeName: null, descriptions: LINES });
    expect(res.status).toBe(200);
    expect((await res.json()).accounts).toEqual(WANT);
  });

  test('a voucher: the payee name does the same', async () => {
    const res = await ask({ supplierId: null, payeeName: 'CONTOH FURNITURE SDN BHD', descriptions: LINES }, ['scm.payment_voucher.write']);
    expect(res.status).toBe(200);
    expect((await res.json()).accounts).toEqual(WANT);
  });

  test('no saved lines: the remembered account, unless it is closed', async () => {
    expect((await (await ask({ supplierId: null, payeeName: 'Kedai Lain', descriptions: ['Anything', null] })).json()).accounts)
      .toEqual(['EXP-MEMO', 'EXP-MEMO']);
    expect((await (await ask({ supplierId: null, payeeName: 'Kedai Tutup', descriptions: ['Anything'] })).json()).accounts)
      .toEqual([null]);
  });

  test('no vendor named, or a supplier id that is not one: nothing suggested', async () => {
    expect((await (await ask({ supplierId: null, payeeName: '  ', descriptions: ['Sofa'] })).json()).accounts).toEqual([null]);
    expect((await (await ask({ supplierId: 'not-an-id', payeeName: null, descriptions: ['Sofa'] })).json()).accounts).toEqual([null]);
  });

  test('refusals: no lines list, or no voucher permission', async () => {
    expect((await ask({ supplierId: S1, payeeName: null, descriptions: 'Sofa' })).status).toBe(400);
    expect((await ask({ supplierId: S1, payeeName: null, descriptions: ['Sofa'] }, ['scm.payment_voucher.read'])).status).toBe(403);
  });
});
