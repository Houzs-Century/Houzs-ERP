import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { MrpResponse, MrpSku } from '../../vendor/scm/lib/mrp-queries';
import { tickedLinesOf, tickedSummary } from './mrp-ticked-lines';

const SUPPLIER = { supplierId: 'sup-1', code: '400-M001', name: 'MATTRESS CO', isMain: true };
const skuOf = (itemCode: string, soItemId: string, soDocNo: string): MrpSku => ({
  warehouseId: 'W1', warehouseCode: 'KL', warehouseName: 'KL WAREHOUSE',
  itemCode, variantKey: '', variantLabel: '', description: `${itemCode} mattress`, category: 'MATTRESS',
  qtyNeeded: 1, stock: 0, poOutstanding: 0, shortage: 1,
  mainSupplierCode: '400-M001', mainSupplierName: 'MATTRESS CO', suppliers: [SUPPLIER],
  lines: [{
    soItemId, soDocNo, lineNo: 1, createdAt: null, debtorName: 'CUST', customerState: null,
    soDate: '2026-11-01', deliveryDate: '2026-12-01', processingDate: '2026-11-05', orderByDate: null,
    qty: 1, source: 'shortage', poNumber: null, poEta: null, shortageQty: 1, poSupplierId: null, poSupplierName: null,
  }],
} as MrpSku);

const skus = [skuOf('MAT-Q', 'si-1', 'SO-T-001'), skuOf('MAT-K', 'si-2', 'SO-T-002')];
const createMutate = vi.fn();

vi.mock('../../vendor/scm/lib/mrp-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/mrp-queries')>()),
  useMrp: () => ({
    data: {
      asOf: '2026-11-09T02:00:00.000Z', computedAt: '2026-11-09T02:00:00.000Z', stored: true,
      categories: ['MATTRESS'], warehouses: [], skus, sofaSets: [],
      undated: { lines: 0, shortageUnits: 0, sofaSets: 0, sofaShortageUnits: 0, hidden: true },
      totals: { skuCount: 2, shortageSkuCount: 2, shortageUnits: 2, sofaSetCount: 0, sofaSetShortageCount: 0 },
    } as MrpResponse,
    isLoading: false, isError: false, error: null, refetch: () => {},
  }),
  useCategoryLeadTimes: () => ({ data: { categories: [], leadTimes: {} }, isLoading: false }),
  useUpdateCategoryLeadTime: () => ({ mutate: () => {}, isPending: false }),
  useRegenerateMrp: () => ({ mutate: () => {}, isPending: false }),
}));
vi.mock('../../vendor/scm/lib/auth', () => ({
  useAuth: () => ({ user: { id: 'u1', role: 'ADMIN' } }),
  isAdminLevel: () => true,
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({
  useCreatePosFromSoItems: () => ({ mutate: createMutate, mutateAsync: async () => ({}), isPending: false }),
}));

import { Mrp } from './Mrp';

beforeEach(() => { createMutate.mockReset(); });

describe('tickedLinesOf', () => {
  test('lists shown lines first and marks the ones a filter hides', () => {
    const lines = tickedLinesOf(new Set(['si-2', 'si-1', 'gone']), skus, new Set(['si-1', 'si-2']), new Set(['si-1']));
    expect(lines.map((l) => [l.soDocNo, l.itemCode, l.shown, l.sent])).toEqual([
      ['SO-T-001', 'MAT-Q', true, true],
      ['SO-T-002', 'MAT-K', false, true],
      [null, null, false, false],
    ]);
    expect(tickedSummary(lines)).toBe('3 ticked · 2 not shown');
    expect(tickedSummary(lines.slice(0, 1))).toBe('1 ticked');
  });
});

describe('MRP ticked lines panel', () => {
  const open = () => {
    render(<MemoryRouter><Mrp /></MemoryRouter>);
    const tab = screen.queryByRole('tab', { name: /Mattress/i });
    if (tab) fireEvent.click(tab);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Select all shortage rows' }));
  };

  test('a ticked line hidden by the search is listed as still sent and can be unticked there', () => {
    open();
    expect(screen.getByRole('button', { name: '2 ticked' })).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText(/customer/i), { target: { value: 'MAT-Q' } });
    fireEvent.click(screen.getByRole('button', { name: '2 ticked · 1 not shown' }));
    const dialog = screen.getByRole('dialog', { name: 'Ticked lines' });
    expect(within(dialog).getByText(/Proceed PO sends 2 of these 2 lines\. 1 of them is hidden by the search box and still sent\./)).toBeTruthy();
    const hiddenRow = within(dialog).getByText('SO-T-002').closest('tr')!;
    expect(within(hiddenRow).getByText('Hidden by search, still sent')).toBeTruthy();
    fireEvent.click(within(hiddenRow).getByRole('button', { name: /Untick SO-T-002/ }));
    expect(within(dialog).queryByText('SO-T-002')).toBeNull();
    expect(within(dialog).getByText('Proceed PO sends 1 of these 1 line.')).toBeTruthy();
  });

  test('Clear all ticks empties the selection and the chip goes away', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: '2 ticked' }));
    fireEvent.click(screen.getByRole('button', { name: 'Clear all ticks' }));
    expect(screen.queryByRole('dialog', { name: 'Ticked lines' })).toBeNull();
    expect(screen.queryByRole('button', { name: /ticked/ })).toBeNull();
  });
});
