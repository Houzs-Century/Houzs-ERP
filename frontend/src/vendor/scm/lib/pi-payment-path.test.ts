import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AP_PAYMENT_AREA,
  apPaymentHrefFor,
  canOpenApPayment,
  piAwaitsPayment,
} from './pi-payment-path';
import { stripComments } from '../../../auth/sourceScan.testutil';

const PAGES = resolve(dirname(fileURLToPath(import.meta.url)), '../../../pages/scm-v2');

const pi = (over: Record<string, unknown> = {}) => ({
  id: 'pi-1', status: 'POSTED', total_sen: 255_000, paid_sen: 0, supplier: { id: 'sup-1' }, ...over,
});

describe('piAwaitsPayment — the invoices the AP Payment page will offer', () => {
  it('a confirmed invoice with money owed takes a payment, fully or partly unpaid', () => {
    expect(piAwaitsPayment(pi())).toBe(true);
    expect(piAwaitsPayment(pi({ status: 'PARTIALLY_PAID', paid_sen: 100_000 }))).toBe(true);
  });

  it('a draft, a cancelled or a paid invoice does not', () => {
    expect(piAwaitsPayment(pi({ status: 'DRAFT' }))).toBe(false);
    expect(piAwaitsPayment(pi({ status: 'CANCELLED' }))).toBe(false);
    expect(piAwaitsPayment(pi({ status: 'PAID', paid_sen: 255_000 }))).toBe(false);
  });

  it('nothing owed means nothing to pay, whatever the status still says', () => {
    expect(piAwaitsPayment(pi({ paid_sen: 255_000 }))).toBe(false);
    expect(piAwaitsPayment(pi({ total_sen: 0 }))).toBe(false);
  });

  it('a held invoice does not — the voucher route refuses it (allocation_on_hold)', () => {
    expect(piAwaitsPayment(pi({ on_hold: true }))).toBe(false);
    expect(piAwaitsPayment(pi({ status: 'ON_HOLD' }))).toBe(false);
  });

  it('an unloaded header is not payable', () => {
    expect(piAwaitsPayment(null)).toBe(false);
    expect(piAwaitsPayment(undefined)).toBe(false);
  });
});

describe('apPaymentHrefFor — the AP Payment with the invoice already chosen', () => {
  it('names the document type, the supplier and the invoice', () => {
    const href = apPaymentHrefFor(pi());
    const url = new URL(href, 'https://erp.test');
    expect(url.pathname).toBe('/scm/payment-vouchers/new');
    expect(url.searchParams.get('type')).toBe('ap');
    expect(url.searchParams.get('supplier')).toBe('sup-1');
    expect(url.searchParams.get('pi')).toBe('pi-1');
  });

  it('leaves the supplier for the operator when the invoice row did not carry one', () => {
    const url = new URL(apPaymentHrefFor(pi({ supplier: null })), 'https://erp.test');
    expect(url.searchParams.has('supplier')).toBe(false);
    expect(url.searchParams.get('pi')).toBe('pi-1');
  });
});

describe('canOpenApPayment — the doors the server opens for an AP Payment (HC-0305)', () => {
  type Caller = Parameters<typeof canOpenApPayment>[2];
  const perms = (...p: string[]) => (k: string) => p.includes(k);
  const levels = (accounting: string) => (k: string) => (k === AP_PAYMENT_AREA ? accounting : 'none');
  const mover = (extra: Partial<NonNullable<Caller>> = {}): Caller => ({
    capabilities: { 'scm.money.move': true },
    scm_l2_configured: false,
    scm_finance_configured: true,
    position_policy: { cohort: 'full' },
    ...extra,
  });

  it('a god position (Super Admin) always may', () => {
    expect(canOpenApPayment(() => false, levels('none'), mover({ position_policy: { cohort: 'god' }, capabilities: {} }))).toBe(true);
  });
  it('the wildcard always may', () => {
    expect(canOpenApPayment(perms('*'), levels('none'), null)).toBe(true);
  });
  it('voucher key + may move money + Accounting edit: may', () => {
    expect(canOpenApPayment(perms('scm.payment_voucher.create', 'scm.access'), levels('edit'), mover())).toBe(true);
    expect(canOpenApPayment(perms('scm.payment_voucher.create'), levels('full'), mover())).toBe(true);
  });
  it('Accounting view only is not enough once Finance follows the matrix', () => {
    expect(canOpenApPayment(perms('scm.payment_voucher.create', 'scm.access'), levels('view'), mover())).toBe(false);
  });
  it('a position that may not move money may not, whatever the matrix says', () => {
    expect(canOpenApPayment(perms('scm.payment_voucher.create', 'scm.access'), levels('full'), mover({ capabilities: { 'scm.money.move': false } }))).toBe(false);
  });
  it('without the voucher key: no (the Purchaser case)', () => {
    expect(canOpenApPayment(perms('scm.access', 'scm.payment_request.create'), levels('full'), mover())).toBe(false);
  });
  it('a user Finance does not yet follow the matrix for keeps the scm.access door', () => {
    const legacy = mover({ scm_finance_configured: false });
    expect(canOpenApPayment(perms('scm.payment_voucher.create', 'scm.access'), levels('none'), legacy)).toBe(true);
    expect(canOpenApPayment(perms('scm.payment_voucher.create'), levels('none'), legacy)).toBe(false);
  });
});

/* docs/bugs/0889 — the desktop's Record payment navigated to `?tab=payments&record=1`
   on the invoice's own page, which reads neither, and its Mark paid sent RM0 to a
   route that refuses anything but a positive amount. Both buttons now lead to the
   AP Payment, or are gone. */
describe('the desktop purchase invoice screens pay through the AP Payment', () => {
  for (const file of ['PurchaseInvoiceDetailV2.tsx', 'PurchaseInvoicesListV2.tsx']) {
    it(`${file}: Record payment opens the AP Payment, and nothing records a payment in place`, () => {
      const src = stripComments(readFileSync(resolve(PAGES, file), 'utf8'));
      expect(src).toMatch(/navigate\(apPaymentHrefFor\(/);
      expect(src).toMatch(/piAwaitsPayment\(/);
      expect(src).toMatch(/canOpenApPayment\(can, pageAccess, user\)/);
      expect(src).toMatch(/<NoPermissionTip blocked=\{!/);
      expect(src).not.toMatch(/tab=payments&record=1/);
      expect(src).not.toMatch(/useRecordPiPayment|Mark paid/);
      expect(src).not.toMatch(/purchase-invoices\/[^"'`]*\/payment\b/);
    });
  }
});
