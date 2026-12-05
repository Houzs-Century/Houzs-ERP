import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { PurchaseConsignmentOrderDetail } from './PurchaseConsignmentOrderDetail';

const h = vi.hoisted(() => ({
  deliver: null as null | ((a: string) => unknown),
  genMock: vi.fn(),
}));

const PCO = {
  id: 'P1',
  pc_number: '2990-PCR-2610-001',
  status: 'SUBMITTED',
  has_children: false,
  supplier_id: 'S1',
  supplier: { id: 'S1', name: 'ACME Supplies', code: 'ACM' },
  purchase_location_id: 'W1',
  po_date: '2026-10-07',
  expected_at: null,
  currency: 'MYR',
  notes: 'Deliver before noon',
  total_sen: 0,
};
const DETAIL = { data: { purchaseOrder: PCO, items: [] }, isPending: false, isError: false };
const SUPPLIER_DETAIL = { data: { supplier: null, bindings: [] } };
const EMPTY = { data: [] };
const WAREHOUSES = { data: [{ id: 'W1', code: '2990S MINI PUCHONG', is_active: true }] };
const NO_MAINT = { data: undefined };

vi.mock('../../vendor/scm/lib/purchase-consignment-order-queries', () => ({
  usePurchaseConsignmentOrderDetail: () => DETAIL,
  useUpdatePurchaseConsignmentOrderHeader: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useAddPurchaseConsignmentOrderItem: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdatePurchaseConsignmentOrderItem: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeletePurchaseConsignmentOrderItem: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCancelPurchaseConsignmentOrder: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({
  useSuppliers: () => EMPTY,
  useSupplierDetail: () => SUPPLIER_DETAIL,
}));
vi.mock('../../vendor/scm/lib/mfg-products-queries', () => ({
  useMaintenanceConfig: () => NO_MAINT,
  useMfgProducts: () => EMPTY,
}));
vi.mock('../../vendor/scm/lib/fabric-queries', () => ({
  useFabricTrackingsLite: () => EMPTY,
}));
vi.mock('../../vendor/scm/lib/inventory-queries', () => ({
  useWarehouses: () => WAREHOUSES,
}));
vi.mock('../../vendor/scm/components/ConfirmDialog', () => ({
  useConfirm: () => async () => true,
  usePrompt: () => async () => 'test reason',
}));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({
  useNotify: () => vi.fn(),
}));
vi.mock('../../components/scm-v2/ConsignmentRelationshipMap', () => ({
  ConsignmentRelationshipMapButton: () => null,
}));
vi.mock('../../components/scm-v2/PrintPreviewModal', () => ({
  PrintPreviewModal: () => null,
  usePrintPreview: (deliver: (a: string) => unknown) => {
    h.deliver = deliver;
    return { open: false, openPreview: vi.fn(), close: vi.fn(), handlers: {} };
  },
}));
vi.mock('./DocumentHistoryDrawer', () => ({
  DocumentHistoryDrawer: (p: { doc: string; id: string; label: string }) => <div data-testid="history">{`${p.doc}|${p.id}|${p.label}`}</div>,
}));
vi.mock('../../vendor/scm/lib/purchase-order-pdf', () => ({
  generatePurchaseOrderPdf: h.genMock,
}));

describe('PurchaseConsignmentOrderDetail — Print PDF', () => {
  it('prints the PCO number and its Purchase Location', async () => {
    render(
      <MemoryRouter initialEntries={['/scm/pc-orders/P1']}>
        <Routes>
          <Route path="/scm/pc-orders/:id" element={<PurchaseConsignmentOrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByText(/Print PDF/);
    await h.deliver!('save');
    expect(h.genMock).toHaveBeenCalledTimes(1);
    const [header, , opts] = h.genMock.mock.calls[0]!;
    expect(header.po_number).toBe('2990-PCR-2610-001');
    expect(opts).toMatchObject({ docTitle: 'PURCHASE CONSIGNMENT ORDER', purchaseLocation: '2990S MINI PUCHONG', action: 'save' });
  });

  it('shows Notes on an open order, and no Cancel reason cell (DEV-72 dropped Notes once)', async () => {
    render(
      <MemoryRouter initialEntries={['/scm/pc-orders/P1']}>
        <Routes>
          <Route path="/scm/pc-orders/:id" element={<PurchaseConsignmentOrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Deliver before noon')).toBeTruthy();
    expect(screen.queryByText(/Cancel reason/i)).toBeNull();
  });

  it('opens the History trail for this PC Order', async () => {
    render(
      <MemoryRouter initialEntries={['/scm/pc-orders/P1']}>
        <Routes>
          <Route path="/scm/pc-orders/:id" element={<PurchaseConsignmentOrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText('History'));
    expect(screen.getByTestId('history').textContent).toBe('PC_ORDER|P1|2990-PCR-2610-001');
  });
});
