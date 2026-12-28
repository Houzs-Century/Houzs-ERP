// ----------------------------------------------------------------------------
// receipt-customer — the customer details of ONE official receipt, changed on that
// receipt alone (owner 2026-12-28: 只改这张收据; 名字、电话、地址, 再加 Email). Only the
// receipt's own four columns are decided here: its order, the order's other receipts,
// the payment and its journal keep what they say.
// ----------------------------------------------------------------------------

import { compactChanges, fieldChange, type FieldChange } from '../scm/lib/entity-audit';
import { normalizePhone } from '../scm/shared/phone';
import { isValidEmailAddress } from '../scm/shared/supplier-emails';
import { addressLinesOf, type ReceiptParty } from './receipts';

export type ReceiptCustomerBody = { name?: unknown; phone?: unknown; address?: unknown; email?: unknown };
export type ReceiptCustomerPatch = {
  customer_name?: string; customer_phone?: string | null; customer_address?: string | null; customer_email?: string | null;
};
export type ReceiptCustomerEdit =
  | { ok: true; patch: ReceiptCustomerPatch; changes: FieldChange[] }
  | { ok: false; error: string; message: string };

/** RECEIVED FROM on the A5 paper: a row holds about 32 capitals, and nine rows leave the
 *  signature boxes whole (frontend/src/vendor/scm/lib/receipt-pdf.test.ts draws them). */
export const RECEIPT_PAPER_ROWS = 9;
const ROW_CHARS = 32;

const rowsOf = (text: string): number => {
  let rows = 0;
  let left = 0;
  for (const word of text.split(' ').filter(Boolean)) {
    if (rows > 0 && word.length < left) { left -= word.length + 1; continue; }
    const own = Math.ceil(word.length / ROW_CHARS);
    rows += own;
    left = own * ROW_CHARS - word.length;
  }
  return rows;
};
const paperRows = (p: ReceiptParty): number =>
  [p.name, ...p.addressLines, p.phone, p.email].reduce((n, text) => n + rowsOf(text ?? ''), 0);

const oneLine = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();
const addressText = (lines: readonly string[] | undefined): string => (lines ?? []).flatMap(addressLinesOf).join('\n');
/** Typed words go in capitals, as in every Finance document (owner 2026-11-09); the order's own words stay as they are. */
const asTyped = (typed: string, ...known: Array<string | null | undefined>): string => (known.includes(typed) ? typed : typed.toUpperCase());
const wholePhone = (v: string): string | null => {
  const phone = normalizePhone(v);
  return phone && /^\+\d{8,15}$/.test(phone) ? phone : null;
};
const samePhone = (a: string, b: string): boolean => (wholePhone(a) ?? a) === (wholePhone(b) ?? b);
const refuse = (error: string, message: string): ReceiptCustomerEdit => ({ ok: false, error, message });

/**
 * One save. `shown` is what the receipt says now, `order` what its order says; a field the
 * body does not name is left alone. A phone or address that is the order's again goes back
 * to following the order (null); one cleared on purpose is kept as '' and not printed.
 */
export function receiptCustomerEdit(shown: ReceiptParty, order: ReceiptParty | null, body: ReceiptCustomerBody): ReceiptCustomerEdit {
  const next: ReceiptParty = { ...shown };
  const patch: ReceiptCustomerPatch = {};

  if (body.name !== undefined) {
    const name = asTyped(oneLine(body.name), shown.name, order?.name);
    if (!name) return refuse('name_required', 'A receipt needs the customer\'s name.');
    if (name !== shown.name) { next.name = name; patch.customer_name = name; }
  }

  if (body.phone !== undefined) {
    const typed = oneLine(body.phone);
    const orders = order?.phone ?? '';
    if (typed !== (shown.phone ?? '')) {
      const phone = typed === '' || typed === orders ? typed : wholePhone(typed);
      if (phone === null) return refuse('bad_phone', 'That phone number is not complete. Check it, or leave it blank.');
      if (!samePhone(phone, shown.phone ?? '')) {
        const follows = samePhone(phone, orders);
        next.phone = (follows ? orders : phone) || null;
        patch.customer_phone = follows ? null : phone;
      }
    }
  }

  const wasAddress = addressText(shown.addressLines);
  if (body.address !== undefined) {
    const orders = addressText(order?.addressLines);
    const address = asTyped(addressText([String(body.address ?? '')]), wasAddress, orders);
    if (address !== wasAddress) { next.addressLines = addressLinesOf(address); patch.customer_address = address === orders ? null : address; }
  }

  if (body.email !== undefined) {
    const email = oneLine(body.email) || null;
    if (email && email !== shown.email && !isValidEmailAddress(email)) {
      return refuse('bad_email', 'That email address is not complete. Check it, or leave it blank.');
    }
    if (email !== shown.email) { next.email = email; patch.customer_email = email; }
  }

  const rows = paperRows(next);
  if (rows > RECEIPT_PAPER_ROWS && rows > paperRows(shown)) {
    return refuse('too_long_for_paper', `The customer's details take ${rows} lines and the printed receipt has room for ${RECEIPT_PAPER_ROWS}. Shorten the name or the address.`);
  }
  return {
    ok: true,
    patch,
    changes: compactChanges([
      fieldChange('customerName', shown.name, next.name),
      fieldChange('phone', shown.phone, next.phone),
      fieldChange('address', wasAddress || null, addressText(next.addressLines) || null),
      fieldChange('email', shown.email, next.email),
    ]),
  };
}
