import { describe, expect, test } from 'vitest';
import { bankFollowsText, merchantFollowsText } from './bank-follows';

/* Owner 2026-11-17: 我只要对一边 — a confirm on Merchant Recon says what the bank side did. */
describe('the bank side of a merchant confirm, in a line', () => {
  test('a credit that matched itself is named with its entries', () => {
    expect(bankFollowsText({ matched: 1, jeNos: ['2990-JE-2611-0430'], left: [] }))
      .toBe("The bank's credit for it matched itself (2990-JE-2611-0430).");
  });

  test('one left for a person says why; nothing to say is nothing', () => {
    expect(bankFollowsText({ matched: 0, jeNos: [], left: ['line 3 (RM 615.00): its month is closed'] }))
      .toBe('Left for you on the bank screen: line 3 (RM 615.00): its month is closed.');
    expect(bankFollowsText({ matched: 0, jeNos: [], left: [] })).toBeNull();
    expect(bankFollowsText(undefined)).toBeNull();
  });

  test('a bank side that could not be read says so, and where to go instead', () => {
    expect(bankFollowsText({ error: 'timeout' })).toMatch(/could not be checked \(timeout\).*bank screen/);
  });
});

/* Owner 2026-12-15: the other way round — a match on the bank side says which QR lines it closed. */
describe('the merchant side of a bank match, in a line', () => {
  test('the QR lines that closed are counted', () => {
    expect(merchantFollowsText({ closed: 1, left: [] })).toBe("1 QR line on Merchant Recon closed with the bank's credit.");
    expect(merchantFollowsText({ closed: 2, left: [] })).toBe("2 QR lines on Merchant Recon closed with the bank's credit.");
  });

  test('one left for a person says why; nothing to say is nothing', () => {
    expect(merchantFollowsText({ closed: 1, left: ['line 4 (RM 150.00) of march.CSV: the sale is already linked'] }))
      .toBe("1 QR line on Merchant Recon closed with the bank's credit. Left for you on Merchant Recon: line 4 (RM 150.00) of march.CSV: the sale is already linked.");
    for (const nothing of [{ closed: 0, left: [] }, null, undefined]) expect(merchantFollowsText(nothing)).toBeNull();
  });

  test('a merchant side that could not be read says so, and that it is tried again', () => {
    expect(merchantFollowsText({ error: 'timeout' })).toMatch(/could not be checked \(timeout\).*tries again/);
  });
});
