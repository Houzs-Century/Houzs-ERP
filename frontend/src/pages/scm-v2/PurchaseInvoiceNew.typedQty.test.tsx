import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  grn: {
    data: {
      grn: { id: 'grn-1', grn_number: 'TC-GRN-2612-001', supplier_id: 'sup-1', currency: 'MYR', exchange_rate: 1, received_at: '2026-12-20' },
      items: [{
        id: 'gi-1', material_kind: 'mfg_product', item_code: 'RN-TILE', material_name: 'Floor tile', item_group: 'others', variants: null,
        qty_accepted: 12, invoiced_qty: 0, returned_qty: 0, unit_price_sen: 1000, po_unit_price_sen: 1000, source_po_id: null, source_po_number: null,
      }],
    },
    isLoading: false, isError: false,
  },
  idle: { data: [], isLoading: false },
  none: { data: undefined, isLoading: false },
  accounts: { data: { accounts: [] } },
  mutation: { mutateAsync: () => Promise.resolve(), isPending: false },
}));
vi.mock('../../vendor/scm/lib/grn-queries', () => ({ useGrnDetail: () => h.grn, useGrnDetails: () => [] }));
vi.mock('../../vendor/scm/lib/purchase-invoice-queries', () => ({
  useCreatePurchaseInvoice: () => h.mutation, usePostPurchaseInvoice: () => h.mutation, usePurchaseInvoiceDetail: () => h.none,
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({ useSuppliers: () => h.idle, useSupplierDetail: () => h.none }));
vi.mock('../../vendor/scm/lib/mfg-products-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/mfg-products-queries')>()),
  useMfgProducts: () => h.idle, useMaintenanceConfig: () => h.none, useSpecialAddons: () => h.idle,
}));
vi.mock('../../vendor/scm/lib/currencies-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/currencies-queries')>()),
  useActiveCurrencies: () => h.idle,
}));
vi.mock('../../vendor/scm/lib/accounting-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/accounting-queries')>()),
  useAccounts: () => h.accounts,
}));
const notify = vi.fn();
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => notify }));

import { PurchaseInvoiceNew } from './PurchaseInvoiceNew';

afterEach(cleanup);

const open = () => render(<MemoryRouter initialEntries={['/scm/purchase-invoices/new?grnId=grn-1']}><PurchaseInvoiceNew /></MemoryRouter>);
const type = (box: HTMLInputElement, value: string) => { fireEvent.focus(box); fireEvent.change(box, { target: { value } }); fireEvent.blur(box); };
const create = () => screen.getByRole('button', { name: /Create Purchase Invoice/ }) as HTMLButtonElement;

describe('New Purchase Invoice keeps the quantity typed', () => {
  it('6.5 stays 6.5 with "Whole numbers only"; 20 of 12 says how many are left; Create waits until fixed', () => {
    open();
    const box = screen.getByLabelText('Line 1 qty') as HTMLInputElement;
    expect(box.value).toBe('12');
    type(box, '6.5');
    expect(box.value).toBe('6.5');
    expect(screen.getByText('Whole numbers only: an invoice line counts pieces.')).toBeTruthy();
    expect(create().disabled).toBe(true);
    type(box, '20');
    expect(screen.getByText('Only 12 left to bill on this line.')).toBeTruthy();
    expect(create().disabled).toBe(true);
    type(box, '6');
    expect(screen.queryByText(/Whole numbers only|left to bill/)).toBeNull();
    expect(create().disabled).toBe(false);
  });
});
