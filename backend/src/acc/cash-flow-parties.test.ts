/* The Cash Flow by debtor / creditor, its forecasts included (owner 2026-12-21 「做」). Made-up names and figures. */

import { describe, expect, test } from 'vitest';
import { AC_DEBTOR_CODE } from '../services/autocount-writeback';
import { legsByParty, partyRowKey, partyRowName, type PartyControls } from './cash-flow-parties';
import type { CashLeg } from './cashflow-pnl-forecast';

describe("a party's row", () => {
  test('its code, whatever name it came with; with no code its name, case-blind; with neither, one row', () => {
    expect(partyRowKey('cust-1', 'Sample One')).toBe('cust-1');
    expect(partyRowKey(' 400-A001 ', null)).toBe('400-A001');
    expect(partyRowKey(null, ' Sample One ')).toBe('SAMPLE ONE');
    expect(partyRowKey('', 'SAMPLE ONE')).toBe('SAMPLE ONE');
    expect(partyRowKey(null, null)).toBe('—');
  });

  test("the book's cash customer code is on many people's orders: each keeps a row of their own", () => {
    expect(partyRowKey(AC_DEBTOR_CODE, 'Sample One')).toBe(`${AC_DEBTOR_CODE}:SAMPLE ONE`);
    expect(partyRowKey(AC_DEBTOR_CODE, 'sample one')).toBe(partyRowKey(AC_DEBTOR_CODE, 'Sample One'));
    expect(partyRowKey(AC_DEBTOR_CODE, 'Sample Two')).not.toBe(partyRowKey(AC_DEBTOR_CODE, 'Sample One'));
    expect(partyRowKey(AC_DEBTOR_CODE, null)).toBe(`${AC_DEBTOR_CODE}:—`);
  });

  test('named by the party, then its control account', () => {
    expect(partyRowName('Sample One', 'ACCOUNT RECEIVEABLE')).toBe('Sample One · ACCOUNT RECEIVEABLE');
    expect(partyRowName(' Sample One ', 'ACCOUNT RECEIVEABLE')).toBe('Sample One · ACCOUNT RECEIVEABLE');
    expect(partyRowName(null, 'ACCOUNT RECEIVEABLE')).toBe('(no party) · ACCOUNT RECEIVEABLE');
    expect(partyRowName('  ', 'ACCOUNT RECEIVEABLE')).toBe('(no party) · ACCOUNT RECEIVEABLE');
  });
});

describe("the forecast's money by debtor / creditor", () => {
  const controls: PartyControls = {
    ar: { code: '300-0000', name: 'RECEIVABLE' }, ap: { code: '400-0000', name: 'PAYABLE' }, apOther: { code: '405-0000', name: 'OTHER CREDITORS' },
  };
  const leg = (over: Partial<CashLeg>): CashLeg => ({
    ym: '2026-12', fromYm: '2026-11', ref: null, source: 'pnl', flow: 'out', code: '900-R001', key: '900-R001', name: 'RENTAL', sen: 1, party: 'RENTAL', who: null, note: 'n', ...over,
  });

  test("a customer's on the debtor control and a supplier's on its own creditor control, a row each, unsplit; the rest untouched", () => {
    const rent = leg({ sen: 500 });
    const legs = [
      leg({ source: 'order', flow: 'in', code: '300-0000', key: '300-0000:BAL:ORD', name: 'Open orders', group: { id: 'BAL', label: 'Settlement' }, sen: 200, party: 'Sample One', who: { kind: 'customer', code: 'cust-1' } }),
      leg({ source: 'bill', code: '601-0001', key: '601-0001', name: 'PURCHASES', sen: 300, party: 'Sample Supplier', who: { kind: 'supplier', code: '400-A001' } }),
      leg({ source: 'bill', code: '400-0000', key: '400-0000:LATE', name: 'Supplier bills past due', sen: 40, party: 'Sample Landlord', who: { kind: 'supplier', code: '405-L001' } }),
      leg({ source: 'bill', code: '400-0000', key: '400-0000', name: 'PAYABLE', sen: 5, party: 'Opening line', who: { kind: 'supplier', code: null } }),
      rent,
    ];
    const by = legsByParty(legs, controls);
    expect(by.map((l) => [l.code, l.key, l.name, l.sen])).toEqual([
      ['300-0000', '300-0000:cust-1', 'Sample One · RECEIVABLE', 200],
      ['400-0000', '400-0000:400-A001', 'Sample Supplier · PAYABLE', 300],
      ['405-0000', '405-0000:405-L001', 'Sample Landlord · OTHER CREDITORS', 40],
      ['400-0000', '400-0000:OPENING LINE', 'Opening line · PAYABLE', 5],
      ['900-R001', '900-R001', 'RENTAL', 500],
    ]);
    expect(by.every((l) => l.group === undefined)).toBe(true);
    expect(by.at(-1)).toBe(rent);
    expect(by.map((l) => [l.ym, l.flow, l.party, l.note, l.ref])).toEqual(legs.map((l) => [l.ym, l.flow, l.party, l.note, l.ref]));
    expect(legs[0]!.key).toBe('300-0000:BAL:ORD');
  });
});
