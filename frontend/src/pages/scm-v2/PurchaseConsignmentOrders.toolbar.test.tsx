import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  rendered: [] as Array<{ doc: string; key: string; action: string }>,
  combined: [] as Array<{ count: number; docTitle?: string; locations: Array<string | null | undefined> }>,
}));

vi.mock('../../vendor/scm/lib/purchase-consignment-order-queries', async (orig) => ({
  ...(await orig<typeof import('../../vendor/scm/lib/purchase-consignment-order-queries')>()),
  usePurchaseConsignmentOrders: () => ({ data: h.rows, isLoading: false, error: null }),
  usePurchaseConsignmentOrderDetail: () => ({ data: { items: [] }, isLoading: false, isError: false, error: null }),
  useCancelPurchaseConsignmentOrder: () => ({ mutate: vi.fn(), isPending: false }),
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
  fetchPrintBundle: async (t: { key: string }) => ({ header: { po_number: t.key, purchase_location_name: `WH-${t.key}` }, items: [] }),
  renderPrintBundle: async (t: { doc: string; key: string }, _b: unknown, action: string) => { h.rendered.push({ doc: t.doc, key: t.key, action }); },
}));
vi.mock('../../vendor/scm/lib/purchase-order-pdf', () => ({
  generateCombinedPurchaseOrderPdf: async (
    pos: Array<{ purchaseLocation?: string | null }>, opts: { docTitle?: string },
  ) => { h.combined.push({ count: pos.length, docTitle: opts.docTitle, locations: pos.map((p) => p.purchaseLocation) }); },
}));

import { PurchaseConsignmentOrders } from './PurchaseConsignmentOrders';
import { PCO_PDF_TITLE } from '../../lib/pcOrderBatchPrint';
import { ToastProvider } from '../../hooks/useToast';

const pco = (id: string, no: string) => ({
  id, pc_number: no, supplier_id: 's1', status: 'SUBMITTED', po_date: '2026-10-07', expected_at: '2026-10-30',
  currency: 'MYR', subtotal_sen: 100000, tax_sen: 0, total_sen: 100000, notes: null, submitted_at: null,
  received_at: null, cancelled_at: null, purchase_location_id: null, purchase_location: null,
  created_at: '', created_by: '', updated_at: '',
  supplier: { id: 's1', code: '400-H004', name: 'HOOKKA INDUSTRIES SDN. BHD.' },
  items: [],
});

const mount = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={['/scm/purchase-consignment-orders']}>
      <ToastProvider>
        <PurchaseConsignmentOrders />
      </ToastProvider>
    </MemoryRouter>
  </QueryClientProvider>,
);

afterEach(() => { cleanup(); localStorage.clear(); h.rendered.length = 0; h.combined.length = 0; });

describe('Print all on the Purchase Consignment Order list', () => {
  it('shows no toolbar until a row is ticked', () => {
    h.rows = [pco('o1', '2990-PCO-2612-001')];
    mount();
    expect(screen.queryByText(/Print all/)).toBeNull();
  });

  it('one ticked order offers Print all (1) and the preview names its P/CO number', async () => {
    h.rows = [pco('o1', '2990-PCO-2612-001'), pco('o2', '2990-PCO-2612-002')];
    mount();
    const boxes = screen.getAllByRole('checkbox');
    fireEvent.click(boxes[boxes.length - 1]!);
    fireEvent.click(screen.getByText('Print all (1)'));
    expect(await screen.findAllByText(/2990-PCO-2612-002/)).not.toHaveLength(0);
    fireEvent.click(await screen.findByRole('button', { name: /print now/i }));
    await waitFor(() => expect(h.rendered).toEqual([{ doc: 'pco', key: 'o2', action: 'print' }]));
  });

  it('two ticked orders list both numbers and print as one combined PDF with each purchase location', async () => {
    h.rows = [pco('o1', '2990-PCO-2612-001'), pco('o2', '2990-PCO-2612-002')];
    mount();
    const boxes = screen.getAllByRole('checkbox');
    fireEvent.click(boxes[boxes.length - 1]!);
    fireEvent.click(boxes[boxes.length - 2]!);
    fireEvent.click(screen.getByText('Print all (2)'));
    expect((await screen.findAllByText(/2990-PCO-2612-001/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2990-PCO-2612-002/).length).toBeGreaterThan(0);
    fireEvent.click(await screen.findByRole('button', { name: /print now/i }));
    await waitFor(() => expect(h.combined).toEqual([{ count: 2, docTitle: PCO_PDF_TITLE, locations: ['WH-o1', 'WH-o2'] }]));
  });

  it('View full PDF keeps the ticks and the preview, so Print now still works after it', async () => {
    h.rows = [pco('o1', '2990-PCO-2612-001')];
    mount();
    const boxes = screen.getAllByRole('checkbox');
    fireEvent.click(boxes[boxes.length - 1]!);
    fireEvent.click(screen.getByText('Print all (1)'));
    fireEvent.click(await screen.findByRole('button', { name: /view full pdf/i }));
    await waitFor(() => expect(h.rendered).toEqual([{ doc: 'pco', key: 'o1', action: 'preview' }]));
    fireEvent.click(await screen.findByRole('button', { name: /print now/i }));
    await waitFor(() => expect(h.rendered).toHaveLength(2));
    expect(h.rendered[1]).toEqual({ doc: 'pco', key: 'o1', action: 'print' });
  });
});
