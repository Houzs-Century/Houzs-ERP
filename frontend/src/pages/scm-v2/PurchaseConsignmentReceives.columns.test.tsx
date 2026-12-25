import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../vendor/scm/lib/purchase-consignment-receive-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/purchase-consignment-receive-queries')>()),
  usePurchaseConsignmentReceives: () => ({
    data: { grns: [{
      id: 'pcr-1', receive_number: '2990-PCR-2612-025', status: 'SUBMITTED', received_at: '2026-12-18', currency: 'MYR', total_sen: 208000,
      delivery_note_ref: 'CGN-2612-006', supplier: { id: 's1', code: '400-H004', name: 'HOOKKA' },
      purchase_consignment_order: { id: 'pco-1', pc_number: '2990-PCO-2611-012' },
      warehouse: { id: 'wh-1', code: 'BALAKONG WH DISPLAY' },
      return_numbers: ['2990-PCT-2612-001'],
    }, {
      id: 'pcr-2', receive_number: '2990-PCR-2612-026', status: 'SUBMITTED', received_at: '2026-12-16', currency: 'MYR', total_sen: 0,
      delivery_note_ref: null, supplier: { id: 's1', code: '400-H004', name: 'HOOKKA' },
      purchase_consignment_order: null, warehouse: null, return_numbers: [],
    }] },
    isLoading: false, error: null,
  }),
  usePurchaseConsignmentReceiveDetail: () => ({ data: { items: [] }, isLoading: false, error: null }),
  useCancelPurchaseConsignmentReceive: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../vendor/scm/lib/consignment-sold-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/consignment-sold-queries')>()),
  useConsignmentSoldRows: () => ({ data: { rows: [] } }),
  usePcReceiveAssigned: () => ({ data: { assigned: [] } }),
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

afterEach(() => cleanup());

describe('PC Receive list — Receive Into and PC Return No. columns', () => {
  it('shows the warehouse each Receive went into, under "Receive Into"', () => {
    mount();
    expect(screen.getAllByText('Receive Into').length).toBeGreaterThan(0);
    expect(screen.getByText('BALAKONG WH DISPLAY')).toBeTruthy();
  });

  it('shows the Purchase Consignment Return number, under "PC Return No."', () => {
    mount();
    expect(screen.getAllByText('PC Return No.').length).toBeGreaterThan(0);
    expect(screen.getByText('2990-PCT-2612-001')).toBeTruthy();
  });
});
