/* The document behind a report's line (owner 2026-12-29: 「点开看detail 要可以看到pi或pv reference， 然后可以点那个pi和pv打开
   看是什么，然后退回也是退回从哪里打开」): where each kind opens, and which of a ledger line's two references it is. */
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, test } from 'vitest';
import { RETURN_STATE_KEY } from '../../../lib/returnState';
import type { JournalDocument } from '../../../vendor/scm/lib/journal-refs';
import type { LedgerLine } from '../../../vendor/scm/lib/ledger-queries';
import { JournalDocLink, REF_COLUMNS, journalDocumentHref, orderDocument } from './JournalDocLink';

afterEach(() => window.sessionStorage.clear());

test('where each kind of document opens', () => {
  const pages: Record<JournalDocument['kind'], string> = {
    PV: '/scm/payment-vouchers/x%201', PI: '/scm/purchase-invoices/x%201', API: '/scm/ap-invoices/x%201', SUPPLIER_NOTE: '/scm/supplier-notes/x%201', NOTE: '/scm/credit-notes/x%201',
    SI: '/scm/ar-invoices/sales/x%201', DI: '/scm/ar-invoices/deposit/x%201', ODB: '/scm/ar-invoices/bills/x%201', RCT: '/scm/receipts/sundry/x%201', ODR: '/scm/receipts/debtor/x%201',
    SO: '/scm/sales-orders/x%201',
  };
  for (const [kind, page] of Object.entries(pages)) expect(journalDocumentHref({ kind: kind as JournalDocument['kind'], id: 'x 1' })).toBe(page);
  expect(journalDocumentHref(orderDocument('SO-1'))).toBe('/scm/sales-orders/SO-1');
});

test('a plain click notes how the page stands for the way back; a ctrl click, which leaves the page where it is, does not', () => {
  render(<MemoryRouter><JournalDocLink doc={{ kind: 'PV', id: 'pv-1', number: 'PV-9' }} /></MemoryRouter>);
  const link = screen.getByRole('link', { name: 'PV-9' });
  link.addEventListener('click', (e) => e.preventDefault());
  fireEvent.click(link, { ctrlKey: true });
  expect(window.sessionStorage.getItem(RETURN_STATE_KEY)).toBeNull();
  fireEvent.click(link);
  expect(window.sessionStorage.getItem(RETURN_STATE_KEY)).not.toBeNull();
});

describe("a ledger line's Ref. 1 and Ref. 2", () => {
  const line = (doc: string | null, doc2: string | null, document: JournalDocument | null) => ({ doc, doc2, document }) as LedgerLine;
  const drawn = (l: LedgerLine) => {
    const { container } = render(<MemoryRouter><p>{REF_COLUMNS.ref1.render!(l)}</p><p>{REF_COLUMNS.ref2.render!(l)}</p></MemoryRouter>);
    return [...container.querySelectorAll('p')].map((p) => [p.textContent, p.querySelector('a')?.getAttribute('href') ?? null]);
  };
  const words = (l: LedgerLine) => [REF_COLUMNS.ref1.getValue!(l), REF_COLUMNS.ref2.getValue!(l)];

  test("a bill's own number opens it, the supplier's beside it only prints", () => {
    const l = line('PI-7', 'THEIR-88', { kind: 'PI', id: 'pi-7', number: 'PI-7' });
    expect(drawn(l)).toEqual([['PI-7', '/scm/purchase-invoices/pi-7'], ['THEIR-88', null]]);
    expect(words(l)).toEqual(['PI-7', 'THEIR-88']);
  });
  test("a customer's payment: the receipt prints, its order opens", () => {
    expect(drawn(line('OR-3', 'SO-3', orderDocument('SO-3')))).toEqual([['OR-3', null], ['SO-3', '/scm/sales-orders/SO-3']]);
  });
  test("a payment known only by the system's own key prints the invoice it is on", () => {
    const l = line('0d9e-key', null, { kind: 'SI', id: 'si-5', number: 'SI-5' });
    expect(drawn(l)).toEqual([['SI-5', '/scm/ar-invoices/sales/si-5'], ['—', null]]);
    expect(words(l)).toEqual(['SI-5', '']);
  });
  test('a line with no page of its own prints as it did', () => {
    expect(drawn(line('Stock 07/2026', null, null))).toEqual([['Stock 07/2026', null], ['—', null]]);
  });
});
