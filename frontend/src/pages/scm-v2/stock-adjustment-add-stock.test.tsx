import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const create = vi.fn(async (_body: unknown) => ({ id: 'sa-1', adjustmentNo: 'HC-SA-2612-001' }));

vi.mock('../../vendor/scm/lib/grn-line-rack', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/grn-line-rack')>()),
  useGrnRackOptions: () => ({ racks: [], options: [], labelById: new Map<string, string>(), isLoading: false }),
}));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 1 }, can: () => false }) }));
vi.mock('../../vendor/scm/lib/dead-stock-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/dead-stock-queries')>()),
  fetchLastCost: async () => ({ unitCostSen: null, basis: null }),
}));
vi.mock('../../vendor/scm/lib/stock-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/stock-queries')>()),
  useInventoryBuckets: () => ({ data: [], isLoading: false }),
  useInventoryProductBreakdown: (code: string | null) => ({
    data: { balances: code ? [{ warehouse_id: 'w1', item_code: code, qty: 4 }] : [] }, isLoading: false,
  }),
  useStockAdjustment: () => ({ isPending: false, mutateAsync: create }),
  useUpdateStockAdjustment: () => ({ isPending: false, mutateAsync: async () => ({}) }),
}));
vi.mock('../../vendor/scm/lib/inventory-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/inventory-queries')>()),
  useWarehouses: () => ({ data: [{ id: 'w1', code: 'WH-A' }], isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/mfg-products-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/mfg-products-queries')>()),
  useMfgProducts: () => ({
    data: [
      { id: 1, code: '9028-1A(LHF)', name: '9028 1 SEATER LHF', category: 'SOFA' },
      { id: 2, code: '9028-CNR', name: '9028 CORNER', category: 'SOFA' },
      { id: 3, code: '9028-L(RHF)', name: '9028 L RHF', category: 'SOFA' },
      { id: 4, code: '5119-1NA', name: '5119 1 SEATER', category: 'SOFA' },
      { id: 5, code: '9028-HB', name: '9028 HEADBOARD', category: 'BEDFRAME' },
    ],
    isLoading: false,
  }),
  useMaintenanceConfig: () => ({
    data: { data: { divanHeights: [], gaps: [], legHeights: [], sofaSizes: ['30"'], sofaLegHeights: [{ value: '4"', priceSen: 0 }] } },
    isLoading: false,
  }),
  useSpecialAddons: () => ({
    data: [{ code: 'NO-ARM', label: 'No armrest', active: true, sortOrder: 1, categories: ['SOFA'], sellingPriceSen: 0, optionGroups: [] }],
    isLoading: false,
  }),
}));
vi.mock('../../vendor/scm/lib/fabric-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/fabric-queries')>()),
  useFabricTrackingsLite: () => ({
    data: [{ id: 'f1', fabric_code: 'PC151-01', supplier_code: null, fabric_description: 'Grey', series: null, is_active: true }],
    isLoading: false,
  }),
}));
vi.mock('../../vendor/scm/components/NotifyDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/components/NotifyDialog')>()),
  useNotify: () => async (n: { title: string; body?: string }) => { throw new Error(`${n.title} ${n.body ?? ''}`); },
}));
vi.mock('../../vendor/scm/components/ConfirmDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/components/ConfirmDialog')>()),
  useConfirm: () => async () => true,
}));

import { StockAdjustmentNew } from './StockAdjustmentNew';

const draw = () => render(
  <MemoryRouter initialEntries={['/scm/stock-adjustments/new?mode=addstock&wh=w1']}>
    <Routes>
      <Route path="/scm/stock-adjustments/new" element={<StockAdjustmentNew />} />
    </Routes>
  </MemoryRouter>,
);

const skuBoxes = () => screen.getAllByLabelText(/^SKU for /) as HTMLInputElement[];

const tickThree = (box: HTMLInputElement) => {
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: '9028' } });
  const list = screen.getByRole('listbox');
  for (const code of ['9028-1A(LHF)', '9028-CNR', '9028-L(RHF)']) fireEvent.mouseDown(within(list).getByLabelText(`Tick ${code}`));
  fireEvent.click(within(list).getByText('Add 3 lines'));
};

beforeEach(() => { create.mockClear(); window.localStorage.clear(); });

describe('Add stock: several SKUs at once', () => {
  test('ticked SKUs each become a line; a plain row stays a single pick', () => {
    draw();
    tickThree(skuBoxes()[0]!);
    expect(skuBoxes().map((b) => b.value)).toEqual(['9028-1A(LHF)', '9028-CNR', '9028-L(RHF)']);

    const box = skuBoxes()[1]!;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '5119' } });
    fireEvent.mouseDown(within(screen.getByRole('listbox')).getByText('5119-1NA'));
    expect(skuBoxes().map((b) => b.value)).toEqual(['9028-1A(LHF)', '5119-1NA', '9028-L(RHF)']);
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  test('ticked from a sofa set row, they fill the set\'s empty rows first and only the rest become new lines in the set', () => {
    draw();
    fireEvent.click(screen.getByText('Add sofa set'));
    tickThree(skuBoxes()[1]!);
    expect(skuBoxes().map((b) => b.value)).toEqual(['', '9028-1A(LHF)', '9028-CNR', '9028-L(RHF)']);
    const sets = (screen.getAllByLabelText(/^Sofa set for /) as HTMLSelectElement[]).map((s) => s.value);
    expect(sets).toEqual(['Set A', 'Set A', 'Set A']);
    expect(screen.getByText(/^Set A variants/).textContent).toBe('Set A variants · 3 lines · 9028-1A(LHF), 9028-CNR, 9028-L(RHF)');
    expect(screen.getAllByText('Set A · 3 pcs')).toHaveLength(3);
  });
});

const tick = (box: HTMLInputElement, text: string, codes: string[]) => {
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: text } });
  const list = screen.getByRole('listbox');
  for (const code of codes) fireEvent.mouseDown(within(list).getByLabelText(`Tick ${code}`));
  fireEvent.click(within(list).getByText(`Add ${codes.length} line${codes.length === 1 ? '' : 's'}`));
};

describe('Add stock: multi-select keeps each line honest (review of #6571)', () => {
  test('lines added from a write-off line keep its minus sign', () => {
    draw();
    const qty = screen.getByLabelText('Qty for line') as HTMLInputElement;
    fireEvent.focus(qty);
    fireEvent.change(qty, { target: { value: '-2' } });
    fireEvent.blur(qty);
    tick(skuBoxes()[0]!, '9028', ['9028-1A(LHF)', '9028-CNR', '9028-L(RHF)']);
    expect((screen.getAllByLabelText(/^Qty for 9028/) as HTMLInputElement[]).map((q) => q.value)).toEqual(['-2', '-2', '-2']);
  });

  test('set rows filled from a write-off line take its minus sign too, so one set never adds and writes off at once', () => {
    draw();
    fireEvent.click(screen.getByText('Add sofa set'));
    const qty = screen.getAllByLabelText('Qty for line')[1] as HTMLInputElement;
    fireEvent.focus(qty);
    fireEvent.change(qty, { target: { value: '-2' } });
    fireEvent.blur(qty);
    tick(skuBoxes()[1]!, '9028', ['9028-1A(LHF)', '9028-CNR', '9028-L(RHF)']);
    expect((screen.getAllByLabelText(/^Qty for 9028/) as HTMLInputElement[]).map((q) => q.value)).toEqual(['-2', '-2', '-2']);
  });

  test('in a sofa set only sofa SKUs join it; a bedframe pick becomes a plain line after the set', () => {
    draw();
    fireEvent.click(screen.getByText('Add sofa set'));
    tick(skuBoxes()[1]!, '9028', ['9028-1A(LHF)', '9028-HB', '9028-CNR']);
    expect(skuBoxes().map((b) => b.value)).toEqual(['', '9028-1A(LHF)', '9028-CNR', '9028-HB']);
    expect(screen.getByText(/^Set A variants/).textContent).toBe('Set A variants · 2 lines · 9028-1A(LHF), 9028-CNR');
    expect(screen.queryByLabelText('Sofa set for 9028-HB')).toBeNull();
  });

  test('a re-key line offers single pick only, and its paired line follows the pick', () => {
    draw();
    fireEvent.click(screen.getByText('Re-key variant'));
    const [out] = skuBoxes();
    fireEvent.focus(out!);
    fireEvent.change(out!, { target: { value: '9028' } });
    const list = screen.getByRole('listbox');
    expect(within(list).queryAllByRole('checkbox')).toHaveLength(0);
    fireEvent.mouseDown(within(list).getByText('9028-CNR'));
    expect(skuBoxes().map((b) => b.value)).toEqual(['9028-CNR', '9028-CNR']);
  });
});

describe('Add stock: one variant block per sofa set', () => {
  test('set once, every line of the set carries it; Special Orders start collapsed', async () => {
    draw();
    fireEvent.click(screen.getByText('Add sofa set'));
    tickThree(skuBoxes()[1]!);

    expect(screen.getAllByText(/^Set A variants/)).toHaveLength(1);
    expect(screen.getAllByLabelText('Fabric / Colour')).toHaveLength(1);
    expect(screen.getAllByText('Special Orders')).toHaveLength(1);
    expect(screen.queryByText('No armrest')).toBeNull();
    expect(screen.getAllByLabelText(/^Balance for 9028/).map((b) => b.textContent)).toEqual(['4 → 5', '4 → 5', '4 → 5']);

    fireEvent.change(screen.getByLabelText('Fabric / Colour'), { target: { value: 'PC151-01' } });
    fireEvent.change(screen.getByLabelText('Seat Size'), { target: { value: '30"' } });
    fireEvent.change(screen.getByLabelText('Leg Height'), { target: { value: '4"' } });
    fireEvent.click(screen.getByText('Special Orders'));
    fireEvent.click(screen.getByLabelText('No armrest'));
    fireEvent.change(screen.getByLabelText('Original batch or PO for Set A'), { target: { value: 'HC-PO-009364' } });

    await act(async () => { fireEvent.click(screen.getByText('Save Adjustment')); });
    expect(create).toHaveBeenCalledTimes(1);
    const body = create.mock.calls[0]![0] as { lines: Array<Record<string, unknown>> };
    expect(body.lines.map((l) => l.itemCode)).toEqual(['9028-1A(LHF)', '9028-CNR', '9028-L(RHF)']);
    for (const l of body.lines) {
      expect(l).toMatchObject({ setGroup: 'Set A', giveDs: true, sourceBatchNo: 'HC-PO-009364' });
      expect(l.variants).toMatchObject({ fabricCode: 'PC151-01', seatHeight: '30"', legHeight: '4"', specials: ['NO-ARM'] });
    }
  });
});

describe('Special Orders checkboxes on the line table', () => {
  test('the 30px line-control height reaches only the line row\'s own checkbox, so a Special Orders box stays on its label', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'StockTransferNew.module.css'), 'utf8');
    const rule = css.slice(0, css.indexOf('{ height: 30px', css.indexOf('.aligned td')));
    expect(rule).toContain(":is(input:not([type='checkbox']), select)");
    expect(rule).toContain("tr[data-cw-row] > td > input[type='checkbox']");
    expect(css).not.toMatch(/\.aligned td :is\(input, select\)/);
  });
});
