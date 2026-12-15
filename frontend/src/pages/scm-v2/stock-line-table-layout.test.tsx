/* Stock Transfer / Stock Adjustment line tables (owner 2026-10-06):
   - the SO column widths in SalesOrderDetail.module.css are keyed by POSITION
     (SO col 2 = Qty, 56px); Transfer's col 2 is the variant bucket and
     Adjustment's is the product name, both cut to 56px. These tables opt out
     with `tableOwnWidths`.
   - `.actionsCell` is display:inline-flex; put on a <td> it stops being a table
     cell and its bottom rule breaks off from the row. It must wrap the buttons
     inside a plain <td>, as every other line table does.
   - two buckets often differ only at the END of their label, which a closed
     select cuts off, so the picked bucket is also printed in full below it. */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, test, vi } from 'vitest';
import styles from './SalesOrderDetail.module.css';
import lineStyles from './StockTransferNew.module.css';

const LONG = 'fabriccode=pc151-01|gap=12"|divanheight=10"|special=hb fully covered instead of divan';

vi.mock('../../vendor/scm/lib/grn-line-rack', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/grn-line-rack')>()),
  useGrnRackOptions: () => ({ racks: [], options: [], labelById: new Map<string, string>(), isLoading: false }),
}));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 1 }, can: () => false }) }));
vi.mock('../../vendor/scm/lib/stock-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/stock-queries')>()),
  useInventoryBuckets: (itemCode: string | null, warehouseId: string | null) => ({
    data: itemCode && warehouseId ? [
      { warehouse_id: warehouseId, variant_key: 'fabriccode=pc151-01|gap=12"|divanheight=10"', batch_no: null, product_name: 'Bed', qty: 1 },
      { warehouse_id: warehouseId, variant_key: LONG, batch_no: null, product_name: 'Bed', qty: 1 },
    ] : [],
    isLoading: false,
  }),
  useInventoryProductBreakdown: () => ({ data: { balances: [] }, isLoading: false }),
  useCreateStockTransfer: () => ({ isPending: false, mutate: () => undefined }),
  useStockAdjustment: () => ({ isPending: false, mutate: () => undefined, mutateAsync: async () => ({}) }),
  useUpdateStockAdjustment: () => ({ isPending: false, mutateAsync: async () => ({}) }),
}));
vi.mock('../../vendor/scm/lib/inventory-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/inventory-queries')>()),
  useWarehouses: () => ({ data: [{ id: 'w1', code: 'WH-A' }, { id: 'w2', code: 'WH-B' }], isLoading: false }),
}));
vi.mock('../../vendor/scm/lib/mfg-products-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/mfg-products-queries')>()),
  useMfgProducts: () => ({ data: [{ id: 1, code: '1025-(SS)', name: '1025 BEDFRAME', category: 'ACCESSORY' }], isLoading: false }),
  useMaintenanceConfig: () => ({ data: null, isLoading: false }),
  useSpecialAddons: () => ({ data: [], isLoading: false }),
}));

vi.mock('../../vendor/scm/lib/fabric-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/fabric-queries')>()),
  useFabricTrackingsLite: () => ({ data: [], isLoading: false }),
}));
vi.mock('../../vendor/scm/components/NotifyDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/components/NotifyDialog')>()),
  useNotify: () => async () => undefined,
}));
vi.mock('../../vendor/scm/components/ConfirmDialog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/components/ConfirmDialog')>()),
  useConfirm: () => async () => true,
}));

import { StockTransferNew } from './StockTransferNew';
import { StockAdjustmentNew } from './StockAdjustmentNew';

const draw = (el: React.ReactElement) => render(
  <MemoryRouter initialEntries={['/x']}><Routes><Route path="/x" element={el} /></Routes></MemoryRouter>,
);

const assertLayout = () => {
  const table = document.querySelector('table')!;
  expect(table.classList.contains(styles.tableOwnWidths!)).toBe(true);
  expect(document.querySelectorAll(`td.${styles.actionsCell}`)).toHaveLength(0);
  expect(document.querySelectorAll(`td > .${styles.actionsCell}`).length).toBeGreaterThan(0);
};

afterEach(() => { window.localStorage.clear(); vi.restoreAllMocks(); });

describe('stock line tables', () => {
  test('Stock Transfer: own widths, actions inside the cell, picked bucket shown in full', () => {
    draw(<StockTransferNew />);
    assertLayout();
    const [from] = screen.getAllByRole('combobox') as HTMLSelectElement[];
    fireEvent.change(from!, { target: { value: 'w1' } });
    fireEvent.change(screen.getByPlaceholderText('Type code…'), { target: { value: '1025-(SS)' } });
    const bucket = Array.from(document.querySelectorAll('tbody select'))[0] as HTMLSelectElement;
    fireEvent.change(bucket, { target: { value: LONG } });
    expect(screen.getByText('Fabric PC151-01 · Gap 12" · Divan height 10" · Special orders HB FULLY COVERED INSTEAD OF DIVAN'))
      .toBeTruthy();
  });

  test('Stock Transfer: header fields and line controls share one line (owner 2026-12-07)', () => {
    draw(<StockTransferNew />);
    const toLabel = screen.getByText('To Warehouse *');
    expect(toLabel.querySelector('svg')!.classList.contains(lineStyles.inlineIcon!)).toBe(true);
    expect(toLabel.closest(`.${lineStyles.headerGrid}`)).toBeTruthy();
    const table = document.querySelector('table')!;
    expect(table.classList.contains(lineStyles.aligned!)).toBe(true);
    const cells = Array.from(table.querySelectorAll('tbody tr:first-child > td'));
    expect(cells[2]!.classList.contains(lineStyles.textCell!)).toBe(true);
    expect(cells[7]!.querySelector(`.${lineStyles.actionCell}`)).toBeTruthy();
  });

  test('Stock Transfer: default widths, kept widths applied, a drag is kept, Reset clears it', () => {
    const colWidths = () => Array.from(document.querySelectorAll<HTMLElement>('table col')).map((c) => c.style.width);
    draw(<StockTransferNew />);
    expect(colWidths()).toEqual(['200px', '', '90px', '90px', '170px', '110px', '260px', '40px']);
    expect(document.querySelector('table')!.style.width).toBe('100%');
    expect(screen.queryByText('Reset columns')).toBeNull();

    const handles = screen.getAllByTitle('Drag to resize · double-click to fit');
    expect(handles).toHaveLength(7);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const remarks = document.querySelector<HTMLElement>('th[data-cw-cell="6"]')!;
    vi.spyOn(remarks, 'getBoundingClientRect').mockReturnValue({ width: 260 } as DOMRect);
    fireEvent.mouseDown(handles[6]!, { button: 0, clientX: 500 });
    act(() => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 580 })); });
    expect(colWidths()[6]).toBe('340px');
    act(() => { window.dispatchEvent(new MouseEvent('mouseup')); });
    expect(JSON.parse(window.localStorage.getItem('fin-xfer-cw') ?? 'null')).toEqual([null, null, null, null, null, null, 340, null]);

    fireEvent.click(screen.getByText('Reset columns'));
    expect(window.localStorage.getItem('fin-xfer-cw')).toBeNull();
    expect(colWidths()[6]).toBe('260px');
  });

  test('Stock Transfer: widths kept from last time are applied; all columns set means the table is their sum', () => {
    window.localStorage.setItem('fin-xfer-cw', JSON.stringify([150, 300, null, null, null, null, null, null]));
    draw(<StockTransferNew />);
    const cols = Array.from(document.querySelectorAll<HTMLElement>('table col')).map((c) => c.style.width);
    expect(cols).toEqual(['150px', '300px', '90px', '90px', '170px', '110px', '260px', '40px']);
    expect(document.querySelector('table')!.style.width).toBe(`${150 + 300 + 90 + 90 + 170 + 110 + 260 + 40}px`);
    expect(screen.getByText('Reset columns')).toBeTruthy();
  });

  test('Stock Adjustment: own widths, actions inside the cell', () => {
    draw(<StockAdjustmentNew />);
    assertLayout();
  });

  test('Stock Adjustment: Unit cost and Rack have their own resizable columns, controls aligned (owner 2026-12-08)', () => {
    draw(<StockAdjustmentNew />);
    const heads = Array.from(document.querySelectorAll('thead th')).map((t) => t.textContent);
    expect(heads).toEqual(['SKU *', 'Product Name', 'Qty * (±)', 'Unit cost (RM)', 'Rack', 'DS no.', 'Reason *', 'Note', 'Set', '']);
    const cols = Array.from(document.querySelectorAll<HTMLElement>('table col')).map((c) => c.style.width);
    expect(cols).toEqual(['200px', '', '90px', '120px', '190px', '110px', '170px', '200px', '130px', '40px']);
    const table = document.querySelector('table')!;
    expect(table.classList.contains(lineStyles.aligned!)).toBe(true);
    expect(screen.getAllByTitle('Drag to resize · double-click to fit')).toHaveLength(9);
    const cells = Array.from(table.querySelectorAll('tbody tr:first-child > td'));
    expect(cells).toHaveLength(10);
    expect(cells[2]!.querySelector('[aria-label^="Rack"]')).toBeNull();
    expect(cells[9]!.querySelector(`.${lineStyles.actionCell}`)).toBeTruthy();
  });

  test('Stock Adjustment: a dragged header moves its column, header and cells together; Reset restores (owner 2026-12-16)', () => {
    draw(<StockAdjustmentNew />);
    const heads = () => Array.from(document.querySelectorAll('thead th')).map((t) => t.textContent);
    const note = document.querySelector<HTMLElement>('th[data-cw-cell="7"]')!;
    const qty = document.querySelector<HTMLElement>('th[data-cw-cell="2"]')!;
    expect(document.querySelector('th[data-cw-cell="0"]')!.getAttribute('draggable')).toBeNull();
    const dt = { effectAllowed: '', setData: () => undefined };
    fireEvent.dragStart(note, { dataTransfer: dt });
    fireEvent.dragOver(qty, { dataTransfer: dt });
    fireEvent.drop(qty, { dataTransfer: dt });
    expect(heads()).toEqual(['SKU *', 'Product Name', 'Note', 'Qty * (±)', 'Unit cost (RM)', 'Rack', 'DS no.', 'Reason *', 'Set', '']);
    const cells = Array.from(document.querySelectorAll('tbody tr:first-child > td')).map((td) => td.getAttribute('data-cw-i'));
    expect(cells).toEqual(['0', '1', '7', '2', '3', '4', '5', '6', '8', '9']);
    expect(JSON.parse(window.localStorage.getItem('col-order-adj') ?? 'null')).toEqual([0, 1, 7, 2, 3, 4, 5, 6, 8, 9]);
    fireEvent.click(screen.getByText('Reset columns'));
    expect(heads()[2]).toBe('Qty * (±)');
    expect(window.localStorage.getItem('col-order-adj')).toBeNull();
  });
});
