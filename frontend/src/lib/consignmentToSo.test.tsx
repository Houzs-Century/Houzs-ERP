import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { linkLines, fetchCalls, savedItems } = vi.hoisted(() => ({
  linkLines: { current: [] as Array<{ lineId: string; soDocNo: string | null }> },
  fetchCalls: [] as Array<{ path: string; init?: { method?: string; body?: string } }>,
  savedItems: { current: [] as Array<{ id: string; item_code: string }> },
}));

vi.mock('../vendor/scm/lib/loaner-queries', () => ({
  useLoanerDocLines: () => ({ data: { lines: linkLines.current }, isLoading: false, error: null }),
}));
vi.mock('../vendor/scm/lib/authed-fetch', async (orig) => ({
  ...(await orig<typeof import('../vendor/scm/lib/authed-fetch')>()),
  authedFetch: vi.fn((path: string, init?: { method?: string; body?: string }) => {
    fetchCalls.push({ path, init });
    if (path.startsWith('/mfg-sales-orders/')) return Promise.resolve({ items: savedItems.current });
    return Promise.resolve({ lines: [] });
  }),
}));

import {
  backLinkPairs, canTransferToSo, consignmentHeaderSource, consignmentSeedLines, consignmentSoMenuItems,
  consignmentSourceOf, linkedSoDocNos, soFromConsignmentPath, TRANSFER_TO_SO_LABEL,
} from './consignmentToSo';
import { backLinkLoanerLines } from './useConsignmentSoSeed';
import { ConsignmentSoAction } from '../vendor/scm/components/ConsignmentSoAction';

afterEach(() => { cleanup(); fetchCalls.length = 0; });

describe('CN / CO -> Sales Order', () => {
  it('a CN opens the new SO by id, a CO by doc no, and the page reads it back', () => {
    expect(soFromConsignmentPath('cn', 'cn-uuid')).toBe('/scm/sales-orders/new?fromConsignmentNote=cn-uuid');
    expect(soFromConsignmentPath('co', '2990-CO-2612-001')).toBe('/scm/sales-orders/new?fromConsignmentOrder=2990-CO-2612-001');
    expect(consignmentSourceOf(new URLSearchParams('fromConsignmentNote=cn-uuid'))).toEqual({ kind: 'cn', key: 'cn-uuid' });
    expect(consignmentSourceOf(new URLSearchParams('fromConsignmentOrder=2990-CO-2612-001'))).toEqual({ kind: 'co', key: '2990-CO-2612-001' });
    expect(consignmentSourceOf(new URLSearchParams('copyFrom=SO-1'))).toBeNull();
  });

  it('a CN keeps its state in `state`; the SO reads it as the customer state', () => {
    expect(consignmentHeaderSource('cn', { debtor_name: 'Wenny', state: 'Selangor' }).customer_state).toBe('Selangor');
    expect(consignmentHeaderSource('co', { debtor_name: 'Wenny', customer_state: 'Johor' }).customer_state).toBe('Johor');
  });

  it('seeds only live lines not yet serving an SO; a line lent at RM 0 is priced by the catalog', () => {
    const lines = consignmentSeedLines([
      { id: 'a', item_code: 'REGAL-(K)', qty: 1, unit_price_sen: 0, variants: { gap: '14' } },
      { id: 'b', item_code: 'MATT-K', qty: 2, unit_price_sen: 120000 },
      { id: 'c', item_code: 'PILLOW', qty: 1, cancelled: true },
      { id: 'd', item_code: 'BED-X', qty: 1 },
    ], new Set(['d']));
    expect(lines.map((l) => [l.loanerLineId, l.itemCode, l.priceAuthored])).toEqual([['a', 'REGAL-(K)', false], ['b', 'MATT-K', true]]);
    expect(lines[0]!.variants).toEqual({ gap: '14' });
  });

  it('back-links by position and item code only, so an edited or reordered line is never linked to other goods', () => {
    expect(backLinkPairs(
      [{ itemCode: 'REGAL-(K)', loanerLineId: 'a' }, { itemCode: 'EXTRA' }, { itemCode: 'MATT-K', loanerLineId: 'b' }],
      [{ id: 's1', item_code: 'REGAL-(K)' }, { id: 's2', item_code: 'EXTRA' }, { id: 's3', item_code: 'MATT-Q' }],
    )).toEqual([{ loanerLineId: 'a', soItemId: 's1' }]);
  });

  it('after save, each seeded line is linked to its new SO line on the loaner; an unmatched line is reported', async () => {
    savedItems.current = [{ id: 's1', item_code: 'REGAL-(K)' }, { id: 's2', item_code: 'MATT-Q' }];
    const failed = await backLinkLoanerLines({ kind: 'co', key: '2990-CO-2612-001' }, '2990-SO-2612-050',
      [{ itemCode: 'REGAL-(K)', loanerLineId: 'a' }, { itemCode: 'MATT-K', loanerLineId: 'b' }]);
    const puts = fetchCalls.filter((c) => c.init?.method === 'PUT');
    expect(puts).toEqual([{ path: '/consignment-orders/2990-CO-2612-001/items/a/so-link', init: { method: 'PUT', body: JSON.stringify({ soItemId: 's1' }) } }]);
    expect(failed).toEqual(['MATT-K']);
  });

  it('an SO made without a loaner source writes no link', async () => {
    expect(await backLinkLoanerLines({ kind: 'cn', key: 'cn1' }, 'SO-1', [{ itemCode: 'A' }])).toEqual([]);
    expect(fetchCalls).toEqual([]);
  });

  it('list menu: the linked SO replaces the transfer; a draft or cancelled loaner offers neither', () => {
    const go = vi.fn(); const open = vi.fn();
    expect(consignmentSoMenuItems({ status: 'DISPATCHED', linked_so_doc_nos: [] }, go, open).map((m) => m.label)).toEqual([TRANSFER_TO_SO_LABEL]);
    const linked = consignmentSoMenuItems({ status: 'DISPATCHED', linked_so_doc_nos: ['2990-SO-2612-005'] }, go, open);
    expect(linked.map((m) => m.label)).toEqual(['Open Sales Order 2990-SO-2612-005']);
    linked[0]!.onClick();
    expect(open).toHaveBeenCalledWith('2990-SO-2612-005');
    expect(consignmentSoMenuItems({ status: 'CANCELLED' }, go, open)).toEqual([]);
    expect(canTransferToSo('DRAFT')).toBe(false);
    expect(linkedSoDocNos([{ soDocNo: 'SO-1' }, { soDocNo: null }, { soDocNo: 'SO-1' }])).toEqual(['SO-1']);
  });

  it('detail / drawer / phone: shows the linked SO no instead of the button', () => {
    const onOpen = vi.fn(); const onTransfer = vi.fn();
    linkLines.current = [{ lineId: 'a', soDocNo: '2990-SO-2612-005' }];
    render(<ConsignmentSoAction kind="cn" docKey="cn1" status="DISPATCHED" onTransfer={onTransfer} onOpenSo={onOpen} />);
    expect(screen.queryByTestId('consignment-transfer-to-so')).toBeNull();
    fireEvent.click(screen.getByText('2990-SO-2612-005'));
    expect(onOpen).toHaveBeenCalledWith('2990-SO-2612-005');
    cleanup();
    linkLines.current = [{ lineId: 'a', soDocNo: null }];
    render(<ConsignmentSoAction kind="cn" docKey="cn1" status="DISPATCHED" onTransfer={onTransfer} onOpenSo={onOpen} />);
    fireEvent.click(screen.getByText(TRANSFER_TO_SO_LABEL));
    expect(onTransfer).toHaveBeenCalled();
    cleanup();
    render(<ConsignmentSoAction kind="cn" docKey="cn1" status="CANCELLED" onTransfer={onTransfer} onOpenSo={onOpen} />);
    expect(screen.queryByTestId('consignment-transfer-to-so')).toBeNull();
  });
});
