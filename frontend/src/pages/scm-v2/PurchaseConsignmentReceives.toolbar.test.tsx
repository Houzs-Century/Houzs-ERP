import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  rendered: [] as Array<{ doc: string; key: string; action: string }>,
  combined: [] as Array<{ count: number; docTitle?: string }>,
}));

vi.mock('../../vendor/scm/lib/purchase-consignment-receive-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/purchase-consignment-receive-queries')>()),
  usePurchaseConsignmentReceives: () => ({ data: { grns: h.rows }, isLoading: false, error: null }),
  usePurchaseConsignmentReceiveDetail: () => ({ data: { items: [] }, isLoading: false, error: null }),
  useCancelPurchaseConsignmentReceive: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../vendor/scm/lib/consignment-sold-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/consignment-sold-queries')>()),
  useConsignmentSoldRows: () => ({ data: { rows: [] } }),
}));
vi.mock('../../vendor/scm/components/ConfirmDialog', () => ({ useConfirm: () => async () => true, usePrompt: () => async () => '' }));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => vi.fn() }));
vi.mock('../../vendor/scm/components/ChoiceDialog', () => ({ useChoice: () => async () => 'one' }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ can: () => true, pageAccess: () => 'edit' }) }));
vi.mock('../../components/scm-v2/PrintChainProvider', () => ({ usePrintDocument: () => vi.fn() }));
vi.mock('../../lib/printDocumentPdf', () => ({
  fetchPrintBundle: async (t: { key: string }) => ({ header: { grn_number: t.key }, items: [] }),
  renderPrintBundle: async (t: { doc: string; key: string }, _b: unknown, action: string) => { h.rendered.push({ doc: t.doc, key: t.key, action }); },
}));
vi.mock('../../vendor/scm/lib/grn-pdf', () => ({
  generateCombinedGrnPdf: async (docs: unknown[], opts: { docTitle?: string }) => { h.combined.push({ count: docs.length, docTitle: opts.docTitle }); },
}));

import { PurchaseConsignmentReceives } from './PurchaseConsignmentReceives';
import { PCR_PDF_TITLE } from '../../lib/pcReceiveBatchPrint';
import { ToastProvider } from '../../hooks/useToast';

const pcr = (id: string, no: string) => ({
  id, receive_number: no, status: 'POSTED', received_at: '2026-12-08', currency: 'MYR', total_sen: 70000,
  supplier: { id: 's1', code: '400-H004', name: 'HOOKKA INDUSTRIES SDN. BHD.' }, purchase_consignment_order: null, items: [],
});

function Where() { return <div data-testid="where">{useLocation().pathname}</div>; }

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={['/scm/purchase-consignment-receives']}>
      <ToastProvider>
        <Routes>
          <Route path="/scm/purchase-consignment-receives" element={<PurchaseConsignmentReceives />} />
          <Route path="*" element={<Where />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>
  </QueryClientProvider>,
);

afterEach(() => { cleanup(); localStorage.clear(); h.rendered.length = 0; h.combined.length = 0; });

describe('PC Receive list toolbar matches the GRN list', () => {
  it('Transfer from Purchase Consignment Order opens the order picker, as Transfer from Purchase Order does on GRNs', () => {
    h.rows = [pcr('r1', '2990-PCR-2612-004')];
    mount();
    fireEvent.click(screen.getByText('Transfer from Purchase Consignment Order'));
    expect(screen.getByTestId('where').textContent).toBe('/scm/purchase-consignment-receives/from-pc-order');
  });

  it('a selection offers Print all next to Transfer to Purchase Invoice', () => {
    h.rows = [pcr('r1', '2990-PCR-2612-004'), pcr('r2', '2990-PCR-2612-003')];
    mount();
    const boxes = screen.getAllByRole('checkbox');
    fireEvent.click(boxes[boxes.length - 1]!);
    expect(screen.getByText('Print all (1)')).toBeTruthy();
  });
});

describe('Print all on the PC Receive list', () => {
  it('one picked receive prints as its own PC Receive PDF through the preview', async () => {
    h.rows = [pcr('r1', '2990-PCR-2612-004'), pcr('r2', '2990-PCR-2612-003')];
    mount();
    const boxes = screen.getAllByRole('checkbox');
    fireEvent.click(boxes[boxes.length - 1]!);
    fireEvent.click(screen.getByText('Print all (1)'));
    fireEvent.click(await screen.findByRole('button', { name: /print now/i }));
    await waitFor(() => expect(h.rendered).toEqual([{ doc: 'pcr', key: 'r2', action: 'print' }]));
  });
  it('several picked receives print as one combined PDF titled Consignment Receive', async () => {
    h.rows = [pcr('r1', '2990-PCR-2612-004'), pcr('r2', '2990-PCR-2612-003')];
    mount();
    const boxes = screen.getAllByRole('checkbox');
    fireEvent.click(boxes[boxes.length - 1]!);
    fireEvent.click(boxes[boxes.length - 2]!);
    fireEvent.click(screen.getByText('Print all (2)'));
    fireEvent.click(await screen.findByRole('button', { name: /print now/i }));
    await waitFor(() => expect(h.combined).toEqual([{ count: 2, docTitle: PCR_PDF_TITLE }]));
  });
});
