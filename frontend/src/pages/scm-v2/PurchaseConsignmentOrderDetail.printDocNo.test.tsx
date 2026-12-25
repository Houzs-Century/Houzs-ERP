import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { PurchaseConsignmentOrderDetail } from './PurchaseConsignmentOrderDetail';

const h = vi.hoisted(() => ({
  deliver: null as null | ((a: string) => unknown),
  genMock: vi.fn(),
  pdfB64: vi.fn(async () => 'UERG'),
  fetchMock: vi.fn(async () => ({ sent: true, to: 'buy@acme.test', result: null })),
  notify: vi.fn(),
}));

const PCO = {
  id: 'P1',
  pc_number: '2990-PCR-2610-001',
  status: 'SUBMITTED',
  has_children: false,
  supplier_id: 'S1',
  supplier: { id: 'S1', name: 'ACME Supplies', code: 'ACM', email: 'buy@acme.test', email2: 'ops@acme.test' },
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
const WAREHOUSES = { data: [{ id: 'W1', code: '2990S MINI PUCHONG', location: '1, Jalan Test', postcode: '47100', city: 'Puchong', state: 'Selangor', is_active: true }] };
const NO_MAINT = { data: undefined };

vi.mock('./ConsignmentSoldSection', () => ({ ConsignmentSoldSection: () => null }));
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
  useNotify: () => h.notify,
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
  purchaseOrderPdfBase64: h.pdfB64,
}));
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({
  authedFetch: h.fetchMock,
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
    expect(header.delivery_address).toBe('1, Jalan Test, 47100 Puchong, Selangor');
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

  it('emails the PC Order to the supplier with the PDF attached', async () => {
    render(
      <MemoryRouter initialEntries={['/scm/pc-orders/P1']}>
        <Routes>
          <Route path="/scm/pc-orders/:id" element={<PurchaseConsignmentOrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText('Send to supplier'));
    await waitFor(() => expect(h.fetchMock).toHaveBeenCalledTimes(1));
    const [header, , opts] = h.pdfB64.mock.calls[0]! as unknown as [{ po_number: string }, unknown, { docTitle: string }];
    expect(header.po_number).toBe('2990-PCR-2610-001');
    expect(opts.docTitle).toBe('PURCHASE CONSIGNMENT ORDER');
    const [path, init] = h.fetchMock.mock.calls[0]! as unknown as [string, { method: string; body: string }];
    expect(path).toBe('/purchase-consignment-orders/P1/send-to-supplier');
    expect(JSON.parse(init.body)).toEqual({ pdfBase64: 'UERG' });
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sent to supplier' })));
  });

  it('shows the failure when the send is refused', async () => {
    h.fetchMock.mockRejectedValueOnce(new Error('This PC Order was just emailed to the supplier.'));
    render(
      <MemoryRouter initialEntries={['/scm/pc-orders/P1']}>
        <Routes>
          <Route path="/scm/pc-orders/:id" element={<PurchaseConsignmentOrderDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByText('Send to supplier'));
    await waitFor(() => expect(h.notify).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Send failed', body: 'This PC Order was just emailed to the supplier.', tone: 'error',
    })));
  });
});
