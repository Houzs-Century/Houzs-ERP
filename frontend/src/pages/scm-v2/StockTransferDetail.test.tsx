import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, test, vi } from 'vitest';

type SaveCall = { id: string; notes: string; items?: Array<{ itemCode: string; variantKey?: string; qty: number; rackId?: string | null }> };
const saves: SaveCall[] = [];
const acks: string[] = [];
const reopens: Array<{ id: string; reason: string }> = [];
const prompts: Array<{ title: string; confirmLabel?: string; cancelLabel?: string }> = [];
let caps: string[] = [];

const KEY = 'fabriccode=brownie-01|seatheight=28|legheight=default';
const DETAIL: { transfer: Record<string, unknown>; lines: Array<Record<string, unknown>>; stockNotBack: boolean } = {
  transfer: {
    id: 'st-1', transfer_no: '2990-ST-2612-001', status: 'POSTED',
    from_warehouse_id: 'w-pj', to_warehouse_id: 'w-kl', transfer_date: '2026-12-01',
    notes: null, posted_at: '2026-12-01T02:00:00Z', cancelled_at: null, created_at: '2026-12-01T02:00:00Z',
    from_warehouse: { id: 'w-pj', code: 'PJ SHOWROOM', name: 'PJ' }, to_warehouse: { id: 'w-kl', code: 'KL WAREHOUSE', name: 'KL' },
  },
  lines: [
    { id: 'l1', stock_transfer_id: 'st-1', item_code: 'XAMMAR-2A(RHF)', product_name: 'XAMMAR 2A RHF', variant_key: KEY, qty: 1, notes: null, rack_id: 'r-a', rack_label: 'A1.1', created_at: '2026-12-01T02:00:00Z' },
    { id: 'l2', stock_transfer_id: 'st-1', item_code: 'XAMMAR-L(LHF)', product_name: 'XAMMAR L LHF', variant_key: KEY, qty: 1, notes: null, rack_id: null, rack_label: null, created_at: '2026-12-01T02:00:01Z' },
  ],
  stockNotBack: false,
};

vi.mock('../../vendor/scm/lib/stock-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/stock-queries')>()),
  useStockTransferDetail: () => ({ data: DETAIL, isPending: false, error: null, refetch: vi.fn() }),
  useInventoryBuckets: () => ({ data: [], isLoading: false }),
  useCancelStockTransfer: () => ({ isPending: false, mutate: vi.fn() }),
  useUpdateStockTransferNotes: () => ({ isPending: false, mutate: (vars: SaveCall) => { saves.push(vars); } }),
  useReopenStockTransfer: () => ({ isPending: false, mutate: (vars: { id: string; reason: string }) => { reopens.push(vars); } }),
  useAcknowledgeStockTransfer: () => ({ isPending: false, mutate: (id: string) => { acks.push(id); } }),
}));
vi.mock('../../auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 88, permissions: [], position_capabilities: caps } }),
}));
vi.mock('../../vendor/scm/lib/inventory-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/inventory-queries')>()),
  useWarehouses: () => ({ data: [{ id: 'w-pj', code: 'PJ SHOWROOM' }, { id: 'w-kl', code: 'KL WAREHOUSE' }], isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/mfg-products-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/mfg-products-queries')>()),
  useMfgProducts: () => ({ data: [], isLoading: false }),
}));
vi.mock('../../vendor/scm/components/LineRackSelect', () => ({
  LineRackSelect: ({ value, onChange, ariaLabel }: { value: string | null; onChange: (v: string | null) => void; ariaLabel: string }) => (
    <select aria-label={ariaLabel} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">No rack</option>
      <option value="r-a">A1.1</option>
      <option value="r-b">B2.1</option>
    </select>
  ),
}));
vi.mock('../../vendor/scm/components/NotifyDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/components/NotifyDialog')>()),
  useNotify: () => vi.fn(),
}));
vi.mock('../../vendor/scm/components/PromptDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/components/PromptDialog')>()),
  usePrompt: () => async (opts: (typeof prompts)[number]) => { prompts.push(opts); return ' Cancelled by mistake '; },
}));
vi.mock('./StockTransferPodSection', () => ({ StockTransferPodSection: () => null }));

import { ConfirmProvider } from '../../vendor/scm/components/ConfirmDialog';
import { StockTransferDetail } from './StockTransferDetail';

afterEach(() => {
  saves.length = 0;
  acks.length = 0;
  reopens.length = 0;
  prompts.length = 0;
  DETAIL.stockNotBack = false;
  caps = [];
  Object.assign(DETAIL.transfer, { status: 'POSTED', cancelled_at: null, ack_required: undefined, acknowledged_at: undefined, acknowledged_by_name: undefined });
});

const renderAt = (url: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}>
  <ConfirmProvider>
    <MemoryRouter initialEntries={[url]}>
      <Routes><Route path="/scm/stock-transfers/:id" element={<StockTransferDetail />} /></Routes>
    </MemoryRouter>
  </ConfirmProvider>
  </QueryClientProvider>,
);

const PLAIN = 'Fabric BROWNIE-01 · Seat height 28" · Leg height Default';

describe('StockTransferDetail', () => {
  test('a holder of the acknowledge capability confirms a waiting transfer with one press', () => {
    caps = ['scm.transfer.acknowledge'];
    Object.assign(DETAIL.transfer, { ack_required: true, acknowledged_at: null });
    renderAt('/scm/stock-transfers/st-1');
    expect(screen.getByTestId('transfer-ack-state').textContent).toMatch(/Waiting for the receiving warehouse/);
    fireEvent.click(screen.getByRole('button', { name: /Acknowledge receipt/ }));
    expect(acks).toEqual(['st-1']);
  });

  test('without the capability the waiting transfer shows its state and no acknowledge button', () => {
    Object.assign(DETAIL.transfer, { ack_required: true, acknowledged_at: null });
    renderAt('/scm/stock-transfers/st-1');
    expect(screen.getByTestId('transfer-ack-state')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Acknowledge receipt/ })).toBeNull();
  });

  test('an acknowledged transfer names who confirmed it and offers no second press', () => {
    caps = ['scm.transfer.acknowledge'];
    Object.assign(DETAIL.transfer, { ack_required: true, acknowledged_at: '2026-12-01T03:00:00Z', acknowledged_by_name: 'Test Receiver' });
    renderAt('/scm/stock-transfers/st-1');
    expect(screen.getByTestId('transfer-ack-state').textContent).toMatch(/Receipt acknowledged by Test Receiver/);
    expect(screen.queryByRole('button', { name: /Acknowledge receipt/ })).toBeNull();
  });

  test('a transfer made before acknowledgement existed shows no receipt line', () => {
    caps = ['scm.transfer.acknowledge'];
    renderAt('/scm/stock-transfers/st-1');
    expect(screen.queryByTestId('transfer-ack-state')).toBeNull();
    expect(screen.queryByRole('button', { name: /Acknowledge receipt/ })).toBeNull();
  });

  test('a posted transfer shows each line\'s variant in plain words and its rack at the destination', () => {
    renderAt('/scm/stock-transfers/st-1');
    expect(screen.getAllByText(PLAIN)).toHaveLength(2);
    expect(screen.getByText('A1.1')).toBeTruthy();
    expect(screen.getByText('No rack')).toBeTruthy();
    expect(screen.queryByText(/fabriccode/)).toBeNull();
  });

  test('a cancelled transfer offers Reopen, which asks for a reason (HC-0294)', async () => {
    Object.assign(DETAIL.transfer, { status: 'CANCELLED', cancelled_at: '2026-12-02T02:00:00Z' });
    renderAt('/scm/stock-transfers/st-1');
    fireEvent.click(screen.getByRole('button', { name: /Reopen/ }));
    await vi.waitFor(() => expect(reopens).toEqual([{ id: 'st-1', reason: 'Cancelled by mistake' }]));
    expect(prompts[0]).toMatchObject({ title: 'Reopen 2990-ST-2612-001?', confirmLabel: 'Reopen', cancelLabel: 'Keep cancelled' });
  });

  test('Reopen is not offered on a posted transfer, nor while the cancelled stock has not come back (HC-0294)', () => {
    const first = renderAt('/scm/stock-transfers/st-1');
    expect(screen.queryByRole('button', { name: /Reopen/ })).toBeNull();
    first.unmount();
    DETAIL.stockNotBack = true;
    Object.assign(DETAIL.transfer, { status: 'CANCELLED', cancelled_at: '2026-12-02T02:00:00Z' });
    renderAt('/scm/stock-transfers/st-1');
    expect(screen.queryByRole('button', { name: /Reopen/ })).toBeNull();
  });

  test('in edit, the bucket select shows the saved bucket although the source now holds none of it', () => {
    renderAt('/scm/stock-transfers/st-1?edit=1');
    const bucketSelects = [...document.querySelectorAll('select')].filter((s) => [...s.options].some((o) => o.value === KEY));
    expect(bucketSelects).toHaveLength(2);
    for (const s of bucketSelects) {
      expect(s.value).toBe(KEY);
      expect(s.options[s.selectedIndex]!.textContent).toBe(`${PLAIN} — 1 avail`);
    }
  });

  test('changing only a rack saves the same lines with the new rack', () => {
    renderAt('/scm/stock-transfers/st-1?edit=1');
    fireEvent.change(screen.getByLabelText('Rack at the destination for XAMMAR-L(LHF)'), { target: { value: 'r-b' } });
    fireEvent.click(screen.getByRole('button', { name: /Save/ }));
    expect(saves).toHaveLength(1);
    expect(saves[0]!.items).toEqual([
      expect.objectContaining({ itemCode: 'XAMMAR-2A(RHF)', variantKey: KEY, qty: 1, rackId: 'r-a' }),
      expect.objectContaining({ itemCode: 'XAMMAR-L(LHF)', variantKey: KEY, qty: 1, rackId: 'r-b' }),
    ]);
  });
});
