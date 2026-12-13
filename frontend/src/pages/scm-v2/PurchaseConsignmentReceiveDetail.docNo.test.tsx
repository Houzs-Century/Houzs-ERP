import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { PurchaseConsignmentReceiveDetail } from './PurchaseConsignmentReceiveDetail';

const h = vi.hoisted(() => ({
  deliver: null as null | ((a: string) => unknown),
  genMock: vi.fn(),
  check: vi.fn(),
  prompt: vi.fn(),
  notify: vi.fn(),
  cancel: vi.fn(),
}));

const PCR = {
  id: 'R1',
  receive_number: '2990-PCR-2610-001',
  status: 'POSTED',
  has_children: false,
  supplier_id: 'S1',
  supplier: { id: 'S1', name: 'ACME Supplies', code: 'ACM' },
  received_at: '2026-10-07',
  delivery_note_ref: null,
  notes: null,
  posted_at: '2026-10-07',
  currency: 'MYR',
  total_sen: 0,
};
const DETAIL = { data: { grn: PCR, items: [] }, isPending: false, isError: false };
const SUPPLIER_DETAIL = { data: { supplier: null, bindings: [] } };
const EMPTY = { data: [] };
const NO_MAINT = { data: undefined };

vi.mock('./ConsignmentSoldSection', () => ({ ConsignmentSoldSection: () => null }));
vi.mock('../../vendor/scm/lib/consignment-sold-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/consignment-sold-queries')>()),
  usePcDocSold: () => ({ data: undefined, isLoading: false }),
  usePcReceiveAssigned: () => ({ data: undefined, isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/purchase-consignment-receive-queries', () => ({
  usePurchaseConsignmentReceiveDetail: () => DETAIL,
  useUpdatePurchaseConsignmentReceiveHeader: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdatePurchaseConsignmentReceiveItem: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeletePurchaseConsignmentReceiveItem: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCancelPurchaseConsignmentReceive: () => ({ mutate: h.cancel, mutateAsync: vi.fn(), isPending: false }),
  checkPcReceiveCancel: h.check,
}));
vi.mock('../../vendor/scm/lib/suppliers-queries', () => ({
  useSuppliers: () => EMPTY,
  useSupplierDetail: () => SUPPLIER_DETAIL,
}));
vi.mock('../../vendor/scm/lib/mfg-products-queries', () => ({
  useMaintenanceConfig: () => NO_MAINT,
}));
vi.mock('../../vendor/scm/lib/fabric-queries', () => ({
  useFabricTrackings: () => EMPTY,
}));
vi.mock('../../vendor/scm/lib/inventory-queries', () => ({
  useWarehouses: () => EMPTY,
}));
vi.mock('../../vendor/scm/components/ConfirmDialog', () => ({
  useConfirm: () => async () => true,
  usePrompt: () => h.prompt,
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
vi.mock('../../vendor/scm/lib/grn-pdf', () => ({
  generateGrnPdf: h.genMock,
}));

describe('PurchaseConsignmentReceiveDetail — document number', () => {
  it('shows receive_number in the title and prints it on the PDF', async () => {
    render(
      <MemoryRouter initialEntries={['/scm/purchase-consignment-receives/R1']}>
        <Routes>
          <Route path="/scm/purchase-consignment-receives/:id" element={<PurchaseConsignmentReceiveDetail />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText(/2990-PCR-2610-001 — ACME Supplies/)).toBeTruthy();
    expect(screen.queryByText(/undefined/)).toBeNull();
    await h.deliver!('save');
    expect(h.genMock).toHaveBeenCalledTimes(1);
    const [header, , opts] = h.genMock.mock.calls[0]!;
    expect(header.grn_number).toBe('2990-PCR-2610-001');
    expect(opts).toMatchObject({ docTitle: 'CONSIGNMENT RECEIVE', docNoLabel: 'Receive No', action: 'save' });
  });
});

describe('PurchaseConsignmentReceiveDetail — cancel', () => {
  const open = () => render(
    <MemoryRouter initialEntries={['/scm/purchase-consignment-receives/R1']}>
      <Routes>
        <Route path="/scm/purchase-consignment-receives/:id" element={<PurchaseConsignmentReceiveDetail />} />
      </Routes>
    </MemoryRouter>,
  );

  it('a sold receive shows why it cannot be cancelled and never asks for a reason', async () => {
    h.check.mockResolvedValueOnce({ ok: false, error: 'pc_receive_sold', message: '1 unit(s) of this PC Receive were sold on 2990-DO-3. A sold receipt cannot be cancelled.' });
    open();
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel$/ }));
    await waitFor(() => expect(h.notify).toHaveBeenCalled());
    expect(h.notify.mock.calls.at(-1)![0]).toMatchObject({ body: expect.stringContaining('2990-DO-3'), tone: 'error' });
    expect(h.prompt).not.toHaveBeenCalled();
    expect(h.cancel).not.toHaveBeenCalled();
  });

  it('a free receive asks for the reason and sends it', async () => {
    h.check.mockResolvedValueOnce({ ok: true });
    h.prompt.mockResolvedValueOnce('duplicate receipt');
    open();
    fireEvent.click(await screen.findByRole('button', { name: /^Cancel$/ }));
    await waitFor(() => expect(h.cancel).toHaveBeenCalled());
    expect(h.cancel.mock.calls[0]![0]).toEqual({ id: 'R1', reason: 'duplicate receipt' });
  });
});
