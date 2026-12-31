import type { ReactElement } from "react";
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { convertToLink } from '../../lib/convertScope';

const h = vi.hoisted(() => {
  const poLine = {
    poItemId: 'poi-1', poId: 'po-1', poDocNo: 'TC-PO-2612-001', itemCode: 'RN-TILE', supplierSku: null, description: 'Floor tile',
    itemGroup: 'others', qty: 12, receivedQty: 0, remainingQty: 12, unitPriceSen: 1000, discountSen: 2400, warehouseId: 'wh-1', variants: null, deliveryDate: null,
    supplierId: 'sup-1', supplierCode: 'S-1', supplierName: 'Tile Supplier', poDate: '2026-12-01', expectedAt: null,
    warehouseLocationId: 'wh-1', warehouseLocationCode: 'KL', warehouseLocationName: 'KL',
  };
  const grnLine = {
    grnItemId: 'gi-1', grnId: 'grn-1', grnDocNo: 'TC-GRN-2612-001', supplierId: 'sup-1', supplierName: 'Tile Supplier', supplierCode: 'S-1',
    purchaseOrderId: null, poDocNo: 'TC-PO-2612-001', receivedAt: '2026-12-20', currency: 'MYR', exchangeRate: 1,
    itemCode: 'RN-TILE', itemGroup: 'others', description: 'Floor tile', variants: null, qtyAccepted: 12, remaining: 12, unitPriceSen: 1000,
  };
  return {
    outstandingPo: { data: { items: [poLine], scope: { requestedPoIds: ['po-1'], pos: [], unknownPoIds: [], truncated: false, scanned: 1 } }, isLoading: false, isError: false, isFetching: false },
    pagedPo: { data: undefined, isLoading: false, isError: false, isFetching: false, fetchNextPage: () => undefined, hasNextPage: false, isFetchingNextPage: false, isFetchNextPageError: false },
    outstandingGrn: { data: { items: [grnLine], truncated: false }, isLoading: false, isError: false, isFetching: false },
    pagedGrn: { isLoading: false, isError: false, isFetching: false, data: { pages: [{ items: [grnLine], nextCursor: null, pageSize: 100 }] }, fetchNextPage: () => undefined, hasNextPage: false, isFetchingNextPage: false, isFetchNextPageError: false },
    idle: { data: undefined, isLoading: false, isError: false },
    add: { mutateAsync: vi.fn(() => Promise.resolve()), isPending: false },
  };
});

vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({
  useOutstandingPoItems: () => h.outstandingPo,
  useOutstandingPoItemsPaged: () => h.pagedPo,
  useOutstandingGrnItems: () => h.outstandingGrn,
  useOutstandingGrnItemsPaged: () => h.pagedGrn,
}));
vi.mock('../../vendor/scm/lib/grn-queries', () => ({ useGrnDetail: () => h.idle, useAddGrnItem: () => h.add }));
const notify = vi.fn();
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => notify }));

import { GrnFromPo } from './GrnFromPo';
import { PurchaseInvoiceFromGrn } from './PurchaseInvoiceFromGrn';

afterEach(() => { cleanup(); notify.mockReset(); });

const open = (url: string, page: ReactElement) =>
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter initialEntries={[url]}>{page}</MemoryRouter></QueryClientProvider>);

describe('Pick PO lines for this GRN', () => {
  it('20 on a line of 12 stays 20, the reason shows, and nothing goes to the receipt', () => {
    open(convertToLink('poToGrn', 'po-1'), <GrnFromPo />);
    const box = screen.getByLabelText('Pick qty for RN-TILE') as HTMLInputElement;
    expect(box.value).toBe('12');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '20' } });
    fireEvent.blur(box);
    expect(box.value).toBe('20');
    expect(screen.getByRole('alert').textContent).toContain('TC-PO-2612-001 · RN-TILE: Only 12 left to receive on this PO.');
    expect((screen.getByRole('button', { name: /Fix the red quantities/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('5.5 stays 5.5 and says whole numbers only', () => {
    open(convertToLink('poToGrn', 'po-1'), <GrnFromPo />);
    const box = screen.getByLabelText('Pick qty for RN-TILE') as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '5.5' } });
    fireEvent.blur(box);
    expect(box.value).toBe('5.5');
    expect(screen.getByRole('alert').textContent).toContain('Whole numbers only: a goods receipt counts pieces.');
  });
});

describe('Add PO lines to an existing GRN', () => {
  it('HC-0311: the PO discount comes along with the price, by the quantity picked', async () => {
    open(`${convertToLink('poToGrn', 'po-1')}&appendToGrn=grn-9`, <GrnFromPo />);
    const box = screen.getByLabelText('Pick qty for RN-TILE') as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '6' } });
    fireEvent.blur(box);
    expect(screen.getAllByText(/^RM\s?48\.00$/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /Add 1 line/ }));
    await vi.waitFor(() => { expect(h.add.mutateAsync).toHaveBeenCalledTimes(1); });
    expect(h.add.mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ grnId: 'grn-9', qty: 6, unitPriceSen: 1000, discountSen: 1200 }));
  });
});

describe('Bill a goods-received note', () => {
  it('20 on a line of 12 stays 20, the reason shows, and Continue waits', () => {
    open(convertToLink('grnToPi', 'grn-1'), <PurchaseInvoiceFromGrn />);
    const box = screen.getByLabelText('Bill quantity RN-TILE') as HTMLInputElement;
    expect(box.value).toBe('12');
    fireEvent.change(box, { target: { value: '20' } });
    expect(box.value).toBe('20');
    expect(screen.getByRole('alert').textContent).toContain('Only 12 left to bill on this line.');
    expect((screen.getByRole('button', { name: /Fix the red quantities/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
