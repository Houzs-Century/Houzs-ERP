import { describe, expect, test } from 'vitest';
import {
  deliveryBroughtForward,
  deliveryNeedsPurchaserOk,
  poAwaitingSupplier,
  processingDateClearVerdict,
  processingDateFrozenByPo,
  PROCESSING_DATE_PO_LOCKED,
  PURCHASER_OK_REQUIRED,
} from './so-po-date-rule';

describe('processingDateFrozenByPo', () => {
  test('HC-SO-2609-395: a PO holds 2026-09-30, moving it to 2026-10-10 is refused', () => {
    expect(processingDateFrozenByPo({ storedProc: '2026-09-30', nextProc: '2026-10-10', hasLivePo: true })).toBe(true);
  });
  test('clearing it under a PO is refused too', () => {
    expect(processingDateFrozenByPo({ storedProc: '2026-09-30', nextProc: '', hasLivePo: true })).toBe(true);
  });
  test('the same date is not a change', () => {
    expect(processingDateFrozenByPo({ storedProc: '2026-09-30', nextProc: '2026-09-30', hasLivePo: true })).toBe(false);
  });
  test('a first Processing Date on a legacy order with a PO is allowed', () => {
    expect(processingDateFrozenByPo({ storedProc: '', nextProc: '2026-10-10', hasLivePo: true })).toBe(false);
  });
  test('no PO, no freeze', () => {
    expect(processingDateFrozenByPo({ storedProc: '2026-09-30', nextProc: '2026-10-10', hasLivePo: false })).toBe(false);
  });
});

describe('deliveryNeedsPurchaserOk', () => {
  test('postponing is Logistic alone', () => {
    expect(deliveryNeedsPurchaserOk({ storedDeliv: '2026-10-20', nextDeliv: '2026-10-30', hasUnreceivedPo: true })).toBe(false);
  });
  test('bringing it forward under a PO needs the Purchaser', () => {
    expect(deliveryNeedsPurchaserOk({ storedDeliv: '2026-10-20', nextDeliv: '2026-10-15', hasUnreceivedPo: true })).toBe(true);
  });
  test('bringing it forward with no PO stays Logistic alone', () => {
    expect(deliveryNeedsPurchaserOk({ storedDeliv: '2026-10-20', nextDeliv: '2026-10-15', hasUnreceivedPo: false })).toBe(false);
  });
  test('HC-0114: bringing it forward with no PO still owed by the supplier stays Logistic alone', () => {
    expect(deliveryNeedsPurchaserOk({ storedDeliv: '2026-10-20', nextDeliv: '2026-10-17', hasUnreceivedPo: false })).toBe(false);
  });
  test('a request that does not touch the Delivery Date needs nothing', () => {
    expect(deliveryNeedsPurchaserOk({ storedDeliv: '2026-10-20', nextDeliv: null, hasUnreceivedPo: true })).toBe(false);
  });
  test('a first date or a cleared date is not "earlier"', () => {
    expect(deliveryBroughtForward('', '2026-10-15')).toBe(false);
    expect(deliveryBroughtForward('2026-10-20', '')).toBe(false);
  });
});

describe('poAwaitingSupplier', () => {
  test.each(['DRAFT', 'SUBMITTED', 'PARTIALLY_RECEIVED', 'ON_HOLD', null])('%s is still owed by the supplier', (st) => {
    expect(poAwaitingSupplier(st)).toBe(true);
  });
  test.each(['RECEIVED', 'received', 'CANCELLED'])('%s is not', (st) => {
    expect(poAwaitingSupplier(st)).toBe(false);
  });
});

test('refusal messages stay under the 200-character client limit', () => {
  expect(PROCESSING_DATE_PO_LOCKED.message.length).toBeLessThan(200);
  expect(PURCHASER_OK_REQUIRED.message.length).toBeLessThan(200);
});

describe('processingDateClearVerdict (owner 2026-12-04)', () => {
  test('proceed day, no PO: a sales person clears it with no permission and no approval', () => {
    expect(processingDateClearVerdict({ dateLocked: false, hasLivePo: false, canRemoveLocked: false })).toBe('allow');
  });
  test('proceed day with a live PO: an amendment, even for the Owner', () => {
    expect(processingDateClearVerdict({ dateLocked: false, hasLivePo: true, canRemoveLocked: true })).toBe('needs_amendment');
  });
  test('locked with a live PO: an amendment, even for the Owner', () => {
    expect(processingDateClearVerdict({ dateLocked: true, hasLivePo: true, canRemoveLocked: true })).toBe('needs_amendment');
  });
  test('locked, no PO: only a remove_processing_date holder', () => {
    expect(processingDateClearVerdict({ dateLocked: true, hasLivePo: false, canRemoveLocked: false })).toBe('needs_permission');
    expect(processingDateClearVerdict({ dateLocked: true, hasLivePo: false, canRemoveLocked: true })).toBe('allow');
  });
});
