import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test, vi } from 'vitest';

type Save = { id: string; items: Array<{ itemCode: string; variantKey: string; qty: number; rackId: string | null }> };
const saves: Save[] = [];

vi.mock('../vendor/scm/lib/stock-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../vendor/scm/lib/stock-queries')>()),
  useUpdateStockTransferNotes: () => ({ isPending: false, mutate: (v: Save) => { saves.push(v); } }),
}));
vi.mock('../vendor/scm/lib/grn-line-rack', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../vendor/scm/lib/grn-line-rack')>()),
  useGrnRackOptions: () => ({ racks: [], options: [{ value: 'r-a', label: 'A1.1' }, { value: 'r-b', label: 'B2.1' }], labelById: new Map(), isLoading: false }),
}));

import { MobileTransferLineRack } from './MobileTransferLineRack';

afterEach(() => { saves.length = 0; });

const KEY = 'fabriccode=brownie-01|seatheight=28|legheight=default';
const LINES = [
  { id: 'l1', item_code: 'XAMMAR-2A(RHF)', product_name: 'A', variant_key: KEY, qty: 1, notes: null, rack_id: 'r-a', rack_label: 'A1.1' },
  { id: 'l2', item_code: 'XAMMAR-L(LHF)', product_name: 'B', variant_key: KEY, qty: 2, notes: null, rack_id: null, rack_label: null },
];
const HEADER = { id: 'st-1', status: 'POSTED', to_warehouse_id: 'w-kl' };

describe('MobileTransferLineRack', () => {
  test('shows the rack at the destination, or No rack', () => {
    render(<MobileTransferLineRack moduleKey="stock-transfers" header={HEADER} line={LINES[1]!} lines={LINES} onSaved={() => undefined} />);
    expect(screen.getByText('Rack at destination: No rack')).toBeTruthy();
  });

  test('a pick saves every line as it was, with only this line on the new rack', () => {
    render(<MobileTransferLineRack moduleKey="stock-transfers" header={HEADER} line={LINES[1]!} lines={LINES} onSaved={() => undefined} />);
    fireEvent.change(screen.getByLabelText('Rack at the destination for XAMMAR-L(LHF)'), { target: { value: 'r-b' } });
    expect(saves).toEqual([{ id: 'st-1', items: [
      expect.objectContaining({ itemCode: 'XAMMAR-2A(RHF)', variantKey: KEY, qty: 1, rackId: 'r-a' }),
      expect.objectContaining({ itemCode: 'XAMMAR-L(LHF)', variantKey: KEY, qty: 2, rackId: 'r-b' }),
    ] }]);
  });

  test('a cancelled transfer shows the rack but offers no picker; other modules render nothing', () => {
    const { container, rerender } = render(<MobileTransferLineRack moduleKey="stock-transfers" header={{ ...HEADER, status: 'CANCELLED' }} line={LINES[0]!} lines={LINES} onSaved={() => undefined} />);
    expect(screen.getByText('Rack at destination: A1.1')).toBeTruthy();
    expect(container.querySelector('select')).toBeNull();
    rerender(<MobileTransferLineRack moduleKey="grns" header={HEADER} line={LINES[0]!} lines={LINES} onSaved={() => undefined} />);
    expect(container.textContent).toBe('');
  });
});
