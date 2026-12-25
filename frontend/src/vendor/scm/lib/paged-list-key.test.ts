import { describe, expect, it } from 'vitest';
import { doListSearchParams, doPagedQueryKey } from './delivery-order-queries';
import { grnListParams } from './grn-list-export';
import { grnsPagedQueryKey } from './grn-queries';
import { piListParams } from './pi-list-export';
import { piPagedQueryKey } from './purchase-invoice-queries';
import { siListParams } from './si-list-export';
import { siPagedQueryKey } from './sales-invoice-queries';
import { poListParams } from './po-list-export';
import { poPagedQueryKey } from './suppliers-queries';
import { consignmentNotesPagedQueryKey } from './consignment-note-queries';
import { consignmentOrdersPagedQueryKey } from './consignment-order-queries';
import { consignmentReturnsPagedQueryKey } from './consignment-return-queries';
import { pagedListKey } from './paged-list-key';

const M = '\u0001';
const FIND = { do_number: [`${M}docFind:2612-266`] };
const DEC = { from: '2026-12-01', to: '2026-12-31' };

type Case = [string, (f: { from?: string; to?: string; cols?: Record<string, string[]> }) => unknown[]];
const CASES: Case[] = [
  ['Delivery Orders', (f) => doPagedQueryKey(doListSearchParams(f), null)],
  ['Goods Received', (f) => grnsPagedQueryKey(grnListParams(f))],
  ['Purchase Invoices', (f) => piPagedQueryKey(piListParams(f))],
  ['Sales Invoices', (f) => siPagedQueryKey(siListParams(f))],
  ['Purchase Orders', (f) => poPagedQueryKey(poListParams(f))],
];

describe('every paged list cache key carries every parameter it sends (2026-12-10: SO "This month" never refetched)', () => {
  for (const [name, key] of CASES) {
    it(`${name}: the date window and the column conditions change the key, and both reach the request`, () => {
      const none = key({});
      expect(key(DEC)).not.toEqual(none);
      expect(key({ ...DEC, to: '2026-12-30' })).not.toEqual(key(DEC));
      expect(key({ cols: FIND })).not.toEqual(none);
      expect(key({ cols: { do_number: [`${M}docFind:2612-001`] } })).not.toEqual(key({ cols: FIND }));
      expect(JSON.stringify(key({ ...DEC, cols: FIND }))).toContain('cols=');
    });
  }
  it('the Delivery Order key keeps the company it reads', () => {
    expect(doPagedQueryKey(doListSearchParams({}), '2990')).not.toEqual(doPagedQueryKey(doListSearchParams({}), null));
  });
  it('the consignment lists key on their whole request', () => {
    const a = new URLSearchParams({ page: '0', cols: JSON.stringify(FIND) });
    const b = new URLSearchParams({ page: '0' });
    for (const k of [consignmentNotesPagedQueryKey, consignmentOrdersPagedQueryKey, consignmentReturnsPagedQueryKey]) {
      expect(k(a)).not.toEqual(k(b));
    }
  });
  it('the key does not depend on the order the parameters were set in', () => {
    const a = new URLSearchParams([['from', '1'], ['to', '2']]);
    const b = new URLSearchParams([['to', '2'], ['from', '1']]);
    expect(pagedListKey(['x'], a)).toEqual(pagedListKey(['x'], b));
  });
});
