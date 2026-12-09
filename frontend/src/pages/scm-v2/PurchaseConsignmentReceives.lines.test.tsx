import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  sold: [] as Array<Record<string, unknown>>,
  assigned: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../vendor/scm/lib/purchase-consignment-receive-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/purchase-consignment-receive-queries')>()),
  usePurchaseConsignmentReceives: () => ({
    data: { grns: [{
      id: 'pcr-4', receive_number: '2990-PCR-2612-004', status: 'POSTED', received_at: '2026-12-08', currency: 'MYR', total_sen: 70000,
      delivery_note_ref: null, supplier: { id: 's1', code: '400-H004', name: 'HOOKKA' },
      purchase_consignment_order: { id: 'pco-1', pc_number: '2990-PCO-2612-001' },
    }] },
    isLoading: false, error: null,
  }),
  usePurchaseConsignmentReceiveDetail: () => ({
    data: { items: [
      { id: 'line-regal', item_code: 'REGAL-(K)', qty_received: 1, unit_price_sen: 70000, line_total_sen: 70000 },
      { id: 'line-other', item_code: 'FENRIR-(K)', qty_received: 1, unit_price_sen: 50000, line_total_sen: 50000 },
    ] },
    isLoading: false, error: null,
  }),
  useCancelPurchaseConsignmentReceive: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../vendor/scm/lib/consignment-sold-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/consignment-sold-queries')>()),
  useConsignmentSoldRows: () => ({ data: { rows: h.sold } }),
  usePcReceiveAssigned: () => ({ data: { assigned: h.assigned } }),
}));
vi.mock('../../vendor/scm/components/ConfirmDialog', () => ({ useConfirm: () => async () => true, usePrompt: () => async () => '' }));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));
vi.mock('../../vendor/scm/components/ChoiceDialog', () => ({ useChoice: () => async () => 'one' }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => true, pageAccess: () => 'edit' }) }));
vi.mock('../../components/scm-v2/PrintChainProvider', () => ({ usePrintDocument: () => vi.fn() }));

import { PurchaseConsignmentReceives } from './PurchaseConsignmentReceives';
import { ToastProvider } from '../../hooks/useToast';

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={['/scm/purchase-consignment-receives']}>
      <ToastProvider><PurchaseConsignmentReceives /></ToastProvider>
    </MemoryRouter>
  </QueryClientProvider>,
);

afterEach(() => { cleanup(); h.sold = []; h.assigned = []; });

describe('PC Receive list, expanded lines (2990-PCR-2612-004)', () => {
  it('names the PC Order each line came from, linked, under "Transfer From (PCO)"', () => {
    mount();
    fireEvent.click(screen.getAllByLabelText('Expand row')[0]!);
    expect(screen.getAllByText('Transfer From (PCO)').length).toBeGreaterThan(0);
    const links = screen.getAllByRole('link', { name: '2990-PCO-2612-001' });
    expect(links[0]!.getAttribute('href')).toBe('/scm/purchase-consignment-orders/pco-1');
  });

  it('Sold To: the SO a DO shipped to, and an assigned SO not yet shipped marked "(assigned)"', () => {
    h.sold = [{ receiveItemId: 'line-regal', receiveId: 'pcr-4', soDocNo: '2990-SO-2612-005', qtySold: 1, qtyToBill: 1, shippedAt: '2026-12-09' }];
    h.assigned = [{ receiveItemId: 'line-other', soDocNo: '2990-SO-2612-009', soItemId: 'x', qty: 1 }];
    mount();
    fireEvent.click(screen.getAllByLabelText('Expand row')[0]!);
    expect(screen.getAllByText('2990-SO-2612-005').length).toBeGreaterThan(0);
    expect(screen.getByText('2990-SO-2612-009 (assigned)')).toBeTruthy();
  });
});
