/* 欠正式单 (owner 2026-10-01, payment-request item 3) on the AP invoice form: a
   bill the reader read as a PROFORMA or QUOTATION is booked owing its official
   invoice — pre-ticked; the flag rides the submit only when ticked. */

import { describe, expect, test } from 'vitest';
import { dueFromTerms, emptyApForm, formFromExtraction, formFromRequest, isProvisional, scanNoteFor, toSubmit } from './ApInvoiceForm';
import type { BillExtraction } from '../../vendor/scm/lib/payment-voucher-queries';

const read = (documentKind: BillExtraction['documentKind']): BillExtraction => ({
  vendorName: 'MLE EVENTS SDN BHD', vendorRegNo: null, documentKind, invoiceNumber: 'PF-0925', invoiceDate: '2026-09-01', dueDate: null,
  currency: 'MYR', totalSen: 850_000, sstSen: null, lines: [{ description: 'Booth F1 rental', amountSen: 850_000 }], event: null,
} as BillExtraction);

describe('the AP invoice form and the official invoice', () => {
  test('a proforma or a quotation pre-ticks 欠正式单; an invoice does not', () => {
    expect(formFromExtraction(read('proforma'), null, null).officialDocOwed).toBe(true);
    expect(formFromExtraction(read('quotation'), null, null).officialDocOwed).toBe(true);
    expect(formFromExtraction(read('invoice'), null, null).officialDocOwed).toBeUndefined();
    expect(isProvisional({ documentKind: 'receipt' })).toBe(false);
  });

  test('the submit carries the flag only when ticked', () => {
    const base = { ...emptyApForm(), supplierId: 'sup-1', lines: [{ rid: 1, description: 'Booth', debitAccountCode: '900-R032', amountSen: 100, projectId: null }] };
    expect(toSubmit(base)).not.toHaveProperty('officialDocOwed');
    expect(toSubmit({ ...base, officialDocOwed: true })).toMatchObject({ officialDocOwed: true });
  });
});

/* Owner 2026-10-02 (多一个第五给他们写note): the requester's note comes along into the invoice's notes. */
test('an AP invoice answering a request carries the requester\'s note', () => {
  const r = { request_no: 'HC-PRQ-2610-002', requested_by_name: 'James Seow', purpose: 'Booth F1 rental', amount_sen: 850_000, due_date: null, project_id: null };
  expect(formFromRequest({ ...r, note: 'Pay before 25/09' }, undefined, null).initial.description).toBe('Payment request HC-PRQ-2610-002 — Booth F1 rental · Note: Pay before 25/09');
  expect(formFromRequest(r, undefined, null).initial.description).toBe('Payment request HC-PRQ-2610-002 — Booth F1 rental');
});

/* 先改科目 (owner 2026-12-07): only lines read off the bill take suggested accounts — the request's own line does not. */
test('a request answered with its bill read opens on read lines; without a bill, on the request\'s own line', () => {
  const r = { request_no: 'HC-PRQ-2610-002', requested_by_name: 'A Requester', purpose: 'Booth F1 rental', amount_sen: 850_000, due_date: null, project_id: null };
  const bill = { index: 0, ok: true as const, extraction: read('invoice'), supplierMatch: null, memory: null, eventSuggestions: [] };
  expect(formFromRequest(r, bill, null).readLines).toBe(true);
  expect(formFromRequest(r, undefined, null).readLines).toBe(false);
  expect(formFromRequest(r, { index: 0, ok: false, reason: 'unreadable' }, null).readLines).toBe(false);
});

/* 越学越会认 (owner 2026-12-07): the name read off the bill rides the save, so the server remembers the supplier picked for it. */
test('the name read off the bill rides the submit, and only after a read; the note says why a supplier was named', () => {
  const filled = { ...emptyApForm(), ...formFromExtraction({ ...read('invoice'), vendorName: ' MLE Events Sdn Bhd ' }, null, null), supplierId: 'sup-1' };
  expect(filled.printedName).toBe('MLE Events Sdn Bhd');
  expect(toSubmit(filled)).toMatchObject({ printedName: 'MLE Events Sdn Bhd' });
  expect(toSubmit({ ...filled, printedName: null })).not.toHaveProperty('printedName');
  expect(toSubmit(emptyApForm())).not.toHaveProperty('printedName');
  expect(formFromExtraction({ ...read('invoice'), vendorName: null }, null, null).printedName).toBeNull();
  const note = (confidence: 'learned' | 'reg_no' | 'exact') =>
    scanNoteFor({ extraction: read('invoice'), supplierMatch: { name: 'MLE EVENTS', confidence }, memory: null });
  expect(note('learned')).toContain('Looks like supplier MLE EVENTS — the supplier you picked for this printed name before.');
  expect(note('reg_no')).toContain('Looks like supplier MLE EVENTS — its registration number matches.');
  expect(note('exact')).toContain('Looks like supplier MLE EVENTS.');
});

describe('the due date from the terms', () => {
  test('N days or Net N count from the invoice date; C.O.D., blank or unreadable give none', () => {
    expect(dueFromTerms('30 Days', '2026-09-15')).toBe('2026-10-15');
    expect(dueFromTerms('Net 60', '2026-11-30')).toBe('2027-01-29');
    expect(dueFromTerms('7 DAYS', '2026-12-28')).toBe('2027-01-04');
    expect(dueFromTerms('C.O.D.', '2026-09-15')).toBeNull();
    expect(dueFromTerms(null, '2026-09-15')).toBeNull();
    expect(dueFromTerms('30 Days', '')).toBeNull();
  });
});
