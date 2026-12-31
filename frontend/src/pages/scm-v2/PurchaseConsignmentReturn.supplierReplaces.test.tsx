import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  create: vi.fn(async () => ({ id: 'pct-1', returnNumber: '2990-PCT-1' })),
  post: vi.fn(async () => ({})),
  updateHeader: vi.fn(async () => ({})),
  notify: vi.fn(async () => undefined),
  supplierReplaces: false,
}));

const RECEIVE = {
  data: {
    grn: { id: 'pcr-1', grn_number: '2990-PCR-1', supplier_id: 'sup-1', supplier: { name: 'Showroom Supplier' } },
    items: [{ id: 'ri-1', material_kind: 'mfg_product', item_code: 'BED-A', material_name: 'Bed A', item_group: null, variants: null, qty_accepted: 2, qty_rejected: 2, unit_price_sen: 0 }],
  },
};
const NONE = { data: undefined };
const EMPTY = { data: [] };

vi.mock('../../vendor/scm/lib/purchase-consignment-return-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/purchase-consignment-return-queries')>()),
  useCreatePurchaseConsignmentReturn: () => ({ mutateAsync: h.create, isPending: false }),
  usePostPurchaseConsignmentReturn: () => ({ mutateAsync: h.post, isPending: false }),
  useUpdatePurchaseConsignmentReturnHeader: () => ({ mutateAsync: h.updateHeader, isPending: false }),
  usePurchaseConsignmentReturnDetail: () => ({
    data: {
      purchaseReturn: { id: 'pct-1', return_number: '2990-PCT-1', status: 'POSTED', supplier_id: 'sup-1', supplier: { name: 'Showroom Supplier' }, return_date: '2026-12-21', supplier_replaces: h.supplierReplaces },
      items: [],
    },
    isPending: false, isError: false,
  }),
}));
vi.mock('../../vendor/scm/lib/purchase-consignment-receive-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/purchase-consignment-receive-queries')>()),
  usePurchaseConsignmentReceiveDetail: (id: string | null) => (id ? RECEIVE : NONE),
}));
vi.mock('../../vendor/scm/lib/purchase-consignment-order-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/purchase-consignment-order-queries')>()),
  usePurchaseConsignmentOrderDetail: () => NONE,
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/suppliers-queries')>()),
  useSuppliers: () => EMPTY,
  useSupplierDetail: () => ({ data: { supplier: null, bindings: [] } }),
}));
vi.mock('../../vendor/scm/lib/mfg-products-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/mfg-products-queries')>()),
  useMfgProducts: () => EMPTY,
  useMaintenanceConfig: () => NONE,
}));
vi.mock('../../vendor/scm/lib/fabric-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/fabric-queries')>()),
  useFabricTrackings: () => EMPTY,
}));
vi.mock('../../vendor/scm/components/NotifyDialog', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/components/NotifyDialog')>()),
  useNotify: () => h.notify,
}));
vi.mock('../../vendor/scm/components/ConfirmDialog', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/components/ConfirmDialog')>()),
  useConfirm: () => async () => true,
}));
vi.mock('../../components/scm-v2/ConsignmentRelationshipMap', () => ({ ConsignmentRelationshipMapButton: () => null }));

import { PurchaseConsignmentReturnNew } from './PurchaseConsignmentReturnNew';
import { PurchaseConsignmentReturnDetail } from './PurchaseConsignmentReturnDetail';

const renderAt = (url: string) => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/scm/purchase-consignment-returns/new" element={<PurchaseConsignmentReturnNew />} />
        <Route path="/scm/purchase-consignment-returns/:id" element={<PurchaseConsignmentReturnDetail />} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);

const NEW = '/scm/purchase-consignment-returns/new?fromPcReceive=pcr-1';
const DETAIL = '/scm/purchase-consignment-returns/pct-1';
const answer = () => screen.getByLabelText(/Supplier sends a replacement\?/) as HTMLSelectElement;
const save = () => fireEvent.click(screen.getByRole('button', { name: /Create Purchase Consignment Return/ }));

afterEach(() => {
  cleanup();
  for (const f of [h.create, h.post, h.updateHeader, h.notify]) f.mockClear();
  h.supplierReplaces = false;
});

describe('New Purchase Consignment Return asks whether a replacement is coming', () => {
  it('starts at No and sends it', async () => {
    renderAt(NEW);
    expect(answer().value).toBe('no');
    save();
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ supplierReplaces: false }));
  });

  it('sends Yes when it is picked', async () => {
    renderAt(NEW);
    fireEvent.change(answer(), { target: { value: 'yes' } });
    save();
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ supplierReplaces: true }));
  });
});

describe('Purchase Consignment Return detail', () => {
  it('shows the stored answer', () => {
    renderAt(DETAIL);
    expect(screen.getByText(/No — the PC Order stays received/)).toBeTruthy();
    cleanup();
    h.supplierReplaces = true;
    renderAt(DETAIL);
    expect(screen.getByText(/Yes — the PC Order re-opens for it/)).toBeTruthy();
  });

  it('sends the answer only when it was changed', async () => {
    renderAt(`${DETAIL}?edit=1`);
    fireEvent.change(answer(), { target: { value: 'yes' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
    await waitFor(() => expect(h.updateHeader).toHaveBeenCalledTimes(1));
    expect(h.updateHeader).toHaveBeenCalledWith(expect.objectContaining({ id: 'pct-1', supplierReplaces: true }));
    cleanup();
    h.updateHeader.mockClear();
    renderAt(`${DETAIL}?edit=1`);
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Display change' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save$/ }));
    await waitFor(() => expect(h.updateHeader).toHaveBeenCalledTimes(1));
    expect(h.updateHeader.mock.calls[0]).not.toEqual([expect.objectContaining({ supplierReplaces: expect.anything() })]);
  });
});
