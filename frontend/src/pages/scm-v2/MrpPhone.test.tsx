import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';
import type { MrpLine, MrpResponse } from '../../vendor/scm/lib/mrp-queries';

const line = (over: Partial<MrpLine>): MrpLine => ({
  soItemId: 'si-1', soDocNo: 'SO-1', debtorName: 'Tan', customerState: null, soDate: '2026-12-01',
  deliveryDate: '2027-01-11', processingDate: '2026-12-02', orderByDate: null, qty: 3,
  source: 'shortage', poNumber: null, poEta: null, shortageQty: 3, poSupplierId: null, poSupplierName: null,
  ...over,
});
const sku = (itemCode: string, lines: MrpLine[], shortage: number) => ({
  warehouseId: 'w', warehouseCode: 'KL', warehouseName: 'KL', itemCode, variantKey: '', variantLabel: null,
  description: `${itemCode} description`, category: 'SOFA', qtyNeeded: 3, stock: 0, poOutstanding: 0, shortage,
  mainSupplierCode: 'S1', mainSupplierName: 'Sunrise', suppliers: [{ supplierId: 's1', code: 'S1', name: 'Sunrise', isMain: true }], lines,
});
const data: MrpResponse = {
  asOf: '2026-12-25T00:00:00Z', categories: ['BEDFRAME'], warehouses: [], sofaSets: [],
  skus: [
    { ...sku('BED-SHORT', [line({})], 3), category: 'BEDFRAME' },
    { ...sku('BED-ON-ORDER', [line({ soItemId: 'si-2', soDocNo: 'SO-2', source: 'po', shortageQty: 0, poNumber: 'PO-9', poEta: '2027-01-05', poSupplierName: 'Sunrise' })], 0), category: 'BEDFRAME' },
  ],
  totals: { skuCount: 2, shortageSkuCount: 1, shortageUnits: 3, sofaSetCount: 0, sofaSetShortageCount: 0 },
};

vi.mock('../../mobile/useIsMobile', () => ({ useIsMobile: () => true }));
vi.mock('../../vendor/scm/lib/mrp-transfer-queries', () => ({
  useMrpTransferSuggestions: () => ({ data: { enabled: false, skus: [], sofaSets: [] } }),
  useApproveMrpTransfers: () => ({ mutate: () => undefined, isPending: false }),
}));
vi.mock('../../vendor/scm/lib/mrp-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/mrp-queries')>()),
  useMrpSupplierPicks: () => ({ data: {}, isSuccess: true, isError: false }),
  useSaveMrpSupplierPick: () => ({ mutate: () => {} }),
  useMrp: () => ({ data, isLoading: false, isError: false, error: null, refetch: () => {} }),
  useRegenerateMrp: () => ({ mutate: () => {}, isPending: false }),
}));
vi.mock('../../vendor/scm/lib/auth', () => ({
  useAuth: () => ({ staff: { role: 'admin' }, canWriteScmConfig: true }),
  isAdminLevel: () => true,
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({
  useCreatePosFromSoItems: () => ({ mutate: () => {}, isPending: false }),
}));

import { Mrp } from './Mrp';

const open = () => {
  render(<MemoryRouter><Mrp /></MemoryRouter>);
  fireEvent.click(screen.getByRole('tab', { name: /^Bedframe/ }));
};

describe('MRP on a phone', () => {
  test('opens on what still has to be ordered, and says how many rows that is', () => {
    open();
    expect(screen.getByRole('tab', { name: /^Bedframe/ }).textContent).toBe('Bedframe1');
    expect(screen.getAllByTestId('mrp-phone-card')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'To order 1' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'All 2' }));
    expect(screen.getAllByTestId('mrp-phone-card')).toHaveLength(2);
    expect(screen.getByText(/^On order, arrives/)).toBeTruthy();
  });

  test('nothing ticked cannot be ordered; ticking a card offers Proceed PO', () => {
    open();
    expect((screen.getByRole('button', { name: 'Tick what to order' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Select all shortage lines under BED-SHORT'));
    fireEvent.click(screen.getByRole('button', { name: 'Proceed PO (1)' }));
    expect(screen.getByRole('dialog').textContent).toContain('1 line');
  });

  test('every order and date behind a row is under Show all details', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Show all details' }));
    const lines = screen.getAllByTestId('mrp-phone-line');
    expect(lines).toHaveLength(1);
    for (const label of ['Customer', 'Needs', 'SO date', 'Processing date', 'Delivery date']) expect(within(lines[0]!).getByText(label)).toBeTruthy();
  });

  test('the filters sit behind one button that counts them', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    fireEvent.click(screen.getByLabelText('Show orders with no delivery date'));
    fireEvent.click(screen.getByRole('button', { name: /^Show \d+ rows?$/ }));
    expect(screen.getByRole('button', { name: 'Filter · 1' })).toBeTruthy();
  });
});
