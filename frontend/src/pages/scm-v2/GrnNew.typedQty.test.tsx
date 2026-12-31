import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => {
  const idle = { data: [], isLoading: false };
  return {
    po: {
      data: {
        purchaseOrder: { id: 'po-1', po_number: 'TC-PO-2612-001', supplier_id: 'sup-1', supplier: { name: 'Tile Supplier', code: 'S-1' }, currency: 'MYR', purchase_location_id: 'wh-1' },
        items: [{ id: 'poi-1', material_kind: 'mfg_product', item_code: 'RN-TILE', material_name: 'Floor tile', supplier_sku: null, item_group: 'others', variants: null, qty: 12, received_qty: 0, unit_price_sen: 1000, discount_sen: 2400 }],
      },
      isLoading: false,
    },
    idle,
    none: { data: undefined, isLoading: false },
    warehouses: { data: [{ id: 'wh-1', code: 'KL', name: 'KL', is_default: true }], isLoading: false },
  };
});
const createGrn = vi.fn();
const mutation = { mutateAsync: createGrn, isPending: false };
const post = { mutateAsync: vi.fn(), isPending: false };

vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({
  usePurchaseOrders: () => h.idle,
  usePurchaseOrderDetail: () => h.po,
  useSuppliers: () => h.idle,
  useSupplierDetail: () => h.none,
}));
vi.mock('../../vendor/scm/lib/grn-queries', () => ({
  useCreateGrn: () => mutation,
  usePostGrn: () => post,
}));
vi.mock('../../vendor/scm/lib/currencies-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/currencies-queries')>()),
  useActiveCurrencies: () => h.idle,
}));
vi.mock('../../vendor/scm/lib/mfg-products-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/mfg-products-queries')>()),
  useMfgProducts: () => h.idle,
  useMaintenanceConfig: () => h.none,
  useSpecialAddons: () => h.idle,
}));
vi.mock('../../vendor/scm/lib/inventory-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/inventory-queries')>()),
  useWarehouses: () => h.warehouses,
}));
vi.mock('../../vendor/scm/lib/warehouse-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/warehouse-queries')>()),
  useRacks: () => h.idle,
}));
vi.mock('../../auth/AuthContext', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../auth/AuthContext')>()),
  useAuth: () => ({ user: { id: 7, permissions: ['*'] } }),
}));
const notify = vi.fn();
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => notify }));

import { GrnNew } from './GrnNew';

beforeEach(() => { createGrn.mockResolvedValue({ id: 'grn-1', grnNumber: 'TC-GRN-2612-001' }); });
afterEach(() => { cleanup(); createGrn.mockReset(); });

const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={['/scm/grns/new?poId=po-1']}><GrnNew /></MemoryRouter>
  </QueryClientProvider>,
);

describe('New Goods Receipt keeps the quantity typed', () => {
  it('15 on a line of 12 stays 15, red with the reason, and Create waits', () => {
    open();
    const box = screen.getByLabelText('Received qty for line 1') as HTMLInputElement;
    expect(box.value).toBe('12');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '15' } });
    fireEvent.blur(box);
    expect(box.value).toBe('15');
    expect(screen.getAllByText('Only 12 left to receive on this PO.').length).toBeGreaterThan(0);
    const create = screen.getByRole('button', { name: /Create Goods Receipt/ }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    expect((screen.getByRole('button', { name: /Save as Draft/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('button', { name: /Can't save — 1 thing to fix/ })).toBeTruthy();
    fireEvent.click(create);
    expect(createGrn).not.toHaveBeenCalled();
  });

  it('5.5 stays 5.5 with "Whole numbers only"; 10 is fine', () => {
    open();
    const box = screen.getByLabelText('Received qty for line 1') as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '5.5' } });
    fireEvent.blur(box);
    expect(box.value).toBe('5.5');
    expect(screen.getAllByText('Whole numbers only: a goods receipt counts pieces.').length).toBeGreaterThan(0);
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '10' } });
    fireEvent.blur(box);
    expect(screen.queryByText(/Only 12 left|Whole numbers only/)).toBeNull();
    expect((screen.getByRole('button', { name: /Create Goods Receipt/ }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('New Goods Receipt brings the PO discount along (HC-0311)', () => {
  const receive = (qty: string) => {
    const box = screen.getByLabelText('Received qty for line 1');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: qty } });
    fireEvent.blur(box);
  };
  const savedLine = async () => {
    fireEvent.click(screen.getByRole('button', { name: /Save as Draft/ }));
    await vi.waitFor(() => { expect(createGrn).toHaveBeenCalledTimes(1); });
    return (createGrn.mock.calls[0]![0] as { items: unknown[] }).items[0];
  };

  it('the whole line takes the whole discount', async () => {
    open();
    expect(await savedLine()).toMatchObject({ qtyReceived: 12, unitPriceSen: 1000, discountSen: 2400 });
  });

  it('half the line takes half the discount', async () => {
    open();
    receive('6');
    expect(await savedLine()).toMatchObject({ qtyReceived: 6, discountSen: 1200 });
  });

  it('a discount cleared by hand stays cleared when the quantity is retyped', async () => {
    open();
    const discount = screen.getByPlaceholderText(/or 25%/);
    fireEvent.focus(discount);
    fireEvent.change(discount, { target: { value: '' } });
    fireEvent.blur(discount);
    receive('');
    receive('6');
    expect(await savedLine()).toMatchObject({ qtyReceived: 6, discountSen: 0 });
  });

  it('a discount typed by hand stays when the quantity changes', async () => {
    open();
    const discount = screen.getByPlaceholderText(/or 25%/);
    fireEvent.focus(discount);
    fireEvent.change(discount, { target: { value: '5' } });
    fireEvent.blur(discount);
    receive('6');
    expect(await savedLine()).toMatchObject({ qtyReceived: 6, discountSen: 500 });
  });
});
