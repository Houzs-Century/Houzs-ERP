import { StrictMode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindBrowserStorageIdentity, clearBrowserStorageIdentity } from '../../lib/storageIdentity';
import { readScmHandoff, writeScmHandoff } from '../../lib/scmHandoffStorage';

const { grnState } = vi.hoisted(() => ({ grnState: { data: null as null | { grn: Record<string, unknown>; items: Array<Record<string, unknown>> } } }));

vi.mock('../../vendor/scm/lib/grn-queries', () => ({
  useGrnDetail: () => ({ data: grnState.data, isLoading: false, isError: false }),
  useGrnDetails: () => [],
}));
vi.mock('../../vendor/scm/lib/purchase-invoice-queries', () => ({
  useCreatePurchaseInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePostPurchaseInvoice: () => ({ mutateAsync: vi.fn(), isPending: false }),
  usePurchaseInvoiceDetail: () => ({ data: undefined, isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({
  useSuppliers: () => ({ data: [], isLoading: false }),
  useSupplierDetail: () => ({ data: undefined, isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/mfg-products-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/mfg-products-queries')>()),
  useMfgProducts: () => ({ data: [], isLoading: false }),
  useMaintenanceConfig: () => ({ data: undefined }),
  useSpecialAddons: () => ({ data: [] }),
}));
vi.mock('../../vendor/scm/lib/currencies-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/currencies-queries')>()),
  useActiveCurrencies: () => ({ data: [] }),
}));
vi.mock('../../vendor/scm/lib/accounting-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/accounting-queries')>()),
  useAccounts: () => ({ data: { accounts: [] } }),
}));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));

import { PurchaseInvoiceNew } from './PurchaseInvoiceNew';

const GRN = {
  grn: { id: 'grn-1', grn_number: 'TC-GRN-2612-001', supplier_id: 'sup-1', currency: 'MYR', exchange_rate: 1, received_at: '2026-12-20' },
  items: [{
    id: 'gi-1', material_kind: 'mfg_product', item_code: 'RN-TILE', material_name: 'Floor tile', item_group: 'others', variants: null,
    qty_accepted: 12, invoiced_qty: 0, returned_qty: 0, unit_price_sen: 1000, po_unit_price_sen: 1000,
    source_po_id: null, source_po_number: null,
  }],
};

const open = () => render(
  <StrictMode>
    <MemoryRouter initialEntries={['/scm/purchase-invoices/new?grnId=grn-1&fromPicks=1']}>
      <PurchaseInvoiceNew />
    </MemoryRouter>
  </StrictMode>,
);

beforeEach(() => {
  sessionStorage.clear();
  bindBrowserStorageIdentity(7);
  grnState.data = GRN;
  expect(writeScmHandoff('piFromGrnPicks', [{ grnItemId: 'gi-1', qty: 6 }])).toBe(true);
});
afterEach(() => {
  cleanup();
  clearBrowserStorageIdentity();
});

const qtyBox = () => screen.getByLabelText('Qty') as HTMLInputElement;

describe('a purchase invoice billed from picked receipt lines', () => {
  it('shows the picked quantity, not the full remaining, when the form builds its lines twice', () => {
    open();
    expect(qtyBox().value).toBe('6');
    expect(readScmHandoff('piFromGrnPicks')).toBeNull();
  });

  it('keeps the picked quantity when the loaded receipt changes after the first build', () => {
    const view = open();
    expect(qtyBox().value).toBe('6');
    grnState.data = { ...GRN, items: GRN.items.map((it) => ({ ...it })) };
    view.rerender(
      <StrictMode>
        <MemoryRouter initialEntries={['/scm/purchase-invoices/new?grnId=grn-1&fromPicks=1']}>
          <PurchaseInvoiceNew />
        </MemoryRouter>
      </StrictMode>,
    );
    expect(qtyBox().value).toBe('6');
  });
});
