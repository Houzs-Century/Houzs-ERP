
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { StockAdjustmentDoc } from '../../vendor/scm/lib/stock-queries';

const DOC: StockAdjustmentDoc = {
  id: 'sa-1',
  adjustment_no: 'HC-SA-2610-001',
  warehouse_id: 'w1',
  notes: 'Water damage',
  created_by: null,
  created_at: '2026-10-07T03:00:00Z',
  updated_at: '2026-10-07T03:00:00Z',
  lines: [
    { id: 'l1', line_no: 1, item_code: 'CH-1', product_name: 'Chair', item_group: null, variants: null, description2: null,
      variant_key: '', batch_no: null, qty: -3, reason_code: 'DAMAGE', notes: 'leg broken' },
    { id: 'l2', line_no: 2, item_code: 'CH-2', product_name: 'Stool', item_group: null, variants: null, description2: null,
      variant_key: '', batch_no: null, qty: 2, reason_code: 'FOUND', notes: null },
  ],
};

let shown: StockAdjustmentDoc = DOC;
let listed: StockAdjustmentDoc[] = [DOC];
const statusCalls: Array<{ action: string; id: string; reason: string }> = [];
const prompts: Array<{ title: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }> = [];

let failNextUpdate: Error | null = null;
const updateCalls: Array<{ notes?: string | null; expectedUpdatedAt?: string; lines?: Array<{ itemCode: string; qty: number; variantKey?: string | null }> }> = [];
vi.mock('../../vendor/scm/lib/grn-line-rack', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/grn-line-rack')>()),
  useGrnRackOptions: () => ({ racks: [], options: [], labelById: new Map<string, string>(), isLoading: false }),
}));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 1 }, can: () => false }) }));
vi.mock('../../vendor/scm/lib/stock-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/stock-queries')>()),
  useStockAdjustments: () => ({ data: listed, isLoading: false, error: null }),
  useStockAdjustmentDoc: () => ({ data: shown, isLoading: false, isPending: false, error: null }),
  useAdjustmentStatusChange: (action: string) => ({
    isPending: false,
    mutate: (vars: { id: string; reason: string }) => { statusCalls.push({ action, ...vars }); },
  }),
  useInventoryBuckets: () => ({ data: [], isLoading: false }),
  useInventoryProductBreakdown: (itemCode: string | null) => ({
    data: { balances: itemCode ? [{ warehouse_id: 'w1', item_code: itemCode, qty: 0 }] : [] },
    isLoading: false,
  }),
  useStockAdjustment: () => ({ isPending: false, mutateAsync: async () => ({ id: 'x', adjustmentNo: 'x' }) }),
  useUpdateStockAdjustment: () => ({
    isPending: false,
    mutateAsync: async (vars: (typeof updateCalls)[number]) => {
      updateCalls.push(vars);
      if (failNextUpdate) { const e = failNextUpdate; failNextUpdate = null; throw e; }
      return {};
    },
  }),
}));
vi.mock('../../vendor/scm/lib/inventory-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/inventory-queries')>()),
  useWarehouses: () => ({ data: [{ id: 'w1', code: 'WH-A', name: 'Warehouse A' }], isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/mfg-products-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/mfg-products-queries')>()),
  useMfgProducts: () => ({ data: [{ id: 1, code: 'CH-1', name: 'Chair', category: 'ACCESSORY' }], isLoading: false }),
  useMaintenanceConfig: () => ({ data: null, isLoading: false }),
  useSpecialAddons: () => ({ data: [], isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/fabric-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/fabric-queries')>()),
  useFabricTrackingsLite: () => ({ data: [], isLoading: false }),
}));
vi.mock('../../hooks/useStaffLookup', () => ({
  useStaffLookup: () => ({ actorNameOf: () => 'Sim' }),
}));
const notify = vi.fn(async () => undefined);
vi.mock('../../vendor/scm/components/NotifyDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/components/NotifyDialog')>()),
  useNotify: () => notify,
}));
vi.mock('../../vendor/scm/components/ConfirmDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/components/ConfirmDialog')>()),
  useConfirm: () => async () => true,
  usePrompt: () => async (opts: { title: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }) => {
    prompts.push(opts);
    return 'Keyed into the wrong warehouse';
  },
}));
vi.mock('../../vendor/scm/lib/authed-fetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/authed-fetch')>()),
  authedFetch: async () => ({ warehouse: 'Warehouse A', moves: [], soLosing: [], refusal: null }),
}));

import { StockAdjustments } from './StockAdjustments';
import { StockAdjustmentDetail } from './StockAdjustmentDetail';
import { StockAdjustmentEdit } from './StockAdjustmentNew';

afterEach(() => {
  shown = DOC;
  listed = [DOC];
  statusCalls.length = 0;
  prompts.length = 0;
  updateCalls.length = 0;
  notify.mockClear();
  localStorage.clear();
});

const draw = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/scm/stock-adjustments" element={<StockAdjustments />} />
      <Route path="/scm/stock-adjustments/:id" element={<StockAdjustmentDetail />} />
      <Route path="/scm/stock-adjustments/:id/edit" element={<StockAdjustmentEdit />} />
    </Routes>
  </MemoryRouter>,
);

describe('Stock adjustment is a document (BUG-66)', () => {
  test('the list shows the document number and opens it', () => {
    draw('/scm/stock-adjustments');
    const cell = screen.getByText('HC-SA-2610-001');
    fireEvent.click(cell);
    expect(screen.getByRole('heading', { name: 'HC-SA-2610-001' })).toBeTruthy();
  });

  test('the totals above the list leave out a cancelled adjustment (HC-0294)', () => {
    const kept = { ...DOC, id: 'sa-2', adjustment_no: 'HC-SA-2610-002', lines: DOC.lines.map((l) => ({ ...l, id: `${l.id}-b`, qty: 7 })) };
    listed = [kept, { ...DOC, status: 'CANCELLED' }];
    draw('/scm/stock-adjustments');
    const net = screen.getByText('Net qty delta').parentElement?.parentElement;
    expect(net?.textContent).toContain('+14');
    expect(screen.getByText('HC-SA-2610-001')).toBeTruthy();
  });

  test('the detail page shows every line, with History and Edit', () => {
    draw('/scm/stock-adjustments/sa-1');
    expect(screen.getByText('leg broken')).toBeTruthy();
    expect(screen.getByText('Stool')).toBeTruthy();
    expect(screen.getByText('Water damage')).toBeTruthy();
    expect(screen.getByRole('button', { name: /History/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }));
    expect(screen.getByRole('heading', { name: 'Edit HC-SA-2610-001' })).toBeTruthy();
  });

  test('a confirmed adjustment offers a red Cancel that asks for a reason (HC-0294)', async () => {
    draw('/scm/stock-adjustments/sa-1');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await vi.waitFor(() => expect(statusCalls).toEqual([{ action: 'cancel', id: 'sa-1', reason: 'Keyed into the wrong warehouse' }]));
    expect(prompts[0]).toMatchObject({ title: 'Cancel HC-SA-2610-001?', confirmLabel: 'Cancel', cancelLabel: 'Keep it', danger: true });
    expect(screen.queryByRole('button', { name: 'Reopen' })).toBeNull();
  });

  test('a cancelled adjustment shows why, hides Edit and offers Reopen (HC-0294)', async () => {
    shown = { ...DOC, status: 'CANCELLED', cancelled_at: '2026-10-08T03:00:00Z', cancelled_by: null, cancel_reason: 'Wrong warehouse' };
    draw('/scm/stock-adjustments/sa-1');
    expect(screen.getByText('Reason: Wrong warehouse')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Edit/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Reopen/ }));
    await vi.waitFor(() => expect(statusCalls).toEqual([{ action: 'reopen', id: 'sa-1', reason: 'Keyed into the wrong warehouse' }]));
    expect(prompts[0]).toMatchObject({ title: 'Reopen HC-SA-2610-001?', confirmLabel: 'Reopen', cancelLabel: 'Keep cancelled' });
  });

  test('edit is seeded from the saved lines, keeps the warehouse fixed, and sends the full new line list', async () => {
    draw('/scm/stock-adjustments/sa-1/edit');
    expect((screen.getByLabelText(/^Warehouse \*/) as HTMLSelectElement).disabled).toBe(true);
    const qty = document.querySelector('tbody input[aria-label="Qty for CH-1"]') as HTMLInputElement;
    expect(qty.value).toBe('-3');

    const takeFrom = screen.getByLabelText(/Take from for CH-1/) as HTMLSelectElement;
    expect(within(takeFrom).getByText(/3 PCS/)).toBeTruthy();
    expect(takeFrom.value).toBe(JSON.stringify(['', null]));

    fireEvent.focus(qty);
    fireEvent.change(qty, { target: { value: '-2' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await screen.findByRole('dialog');

    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]!.lines!.map((l) => [l.itemCode, l.qty])).toEqual([['CH-1', -2], ['CH-2', 2]]);
    expect(updateCalls[0]!.expectedUpdatedAt).toBe('2026-10-07T03:00:00Z');
    expect(within(screen.getByRole('dialog')).getByText('HC-SA-2610-001 updated')).toBeTruthy();
  });

  test('a save that lost the race to another save asks for a reload and stays on the form', async () => {
    failNextUpdate = Object.assign(new Error('That clashes with something already in the system.'), {
      status: 409,
      body: JSON.stringify({ error: 'stale_document', message: 'Someone else changed this stock adjustment.' }),
    });
    draw('/scm/stock-adjustments/sa-1/edit');
    const qty = document.querySelector('tbody input[aria-label="Qty for CH-1"]') as HTMLInputElement;
    fireEvent.focus(qty);
    fireEvent.change(qty, { target: { value: '-2' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Changes/ }));
    await vi.waitFor(() => expect(notify).toHaveBeenCalled());
    const said = (notify.mock.calls[0] as unknown as [{ title: string; body: string }])[0];
    expect(said.title).toBe('HC-SA-2610-001 was changed by someone else');
    expect(said.body).toMatch(/Reload the page/);
    expect(screen.getByRole('button', { name: /Save Changes/ })).toBeTruthy();
  });
});
