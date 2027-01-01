/* The SKU Master "Edit Prices" row keeps what the operator typed ON SCREEN
 * until Save or Cancel (owner 2026-09-15: he changed "RDS BOLSTER 810" to
 * "BOLSTER 810", and a moment later the row showed "RDS BOLSTER 810" again).
 * The harness holds staged edits exactly the way SkuMasterTab does: merged by
 * row id, nothing sent anywhere. */
import { fireEvent, render, screen } from '@testing-library/react';
import { useCallback, useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { MfgProductRow } from '../../../vendor/scm/lib/mfg-products-queries';
import { skuSaveBlocker } from '../../../vendor/scm/lib/save-blocker';
import { ProductRow, ontoCurrentPrices, stageRowEdit, upsertHeightTier, type ProductEditPatch } from './SkuEditRow';

const baseRow: MfgProductRow = {
  id: 'mfg-1',
  code: '810 BOLSTER',
  name: 'RDS BOLSTER 810',
  category: 'ACCESSORY',
  base_price_sen: 5000,
  price1_sen: null,
  status: 'ACTIVE',
  unit_m3_milli: 0,
  branding: 'RDS',
  seat_height_prices: [
    { height: '24', priceSen: 100000, tier: 'PRICE_2' },
    { height: '24', priceSen: 90000, tier: 'PRICE_1' },
  ],
};

function Harness({ row = baseRow, tier = 'PRICE_2', view = 'default' }: {
  row?: MfgProductRow;
  tier?: 'PRICE_1' | 'PRICE_2' | 'PRICE_3';
  view?: 'default' | 'sofa' | 'mattress';
}) {
  const [pending, setPending] = useState<Record<string, ProductEditPatch>>({});
  const onStage = useCallback((id: string, patch: ProductEditPatch) => {
    setPending((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }, []);
  return (
    <table>
      <tbody>
        <ProductRow
          row={row}
          editMode
          isSofaView={view === 'sofa'}
          isMattressView={view === 'mattress'}
          sofaSizes={['24']}
          tier={tier}
          selected={false}
          onToggleSelected={() => {}}
          patch={pending[row.id]}
          onStage={onStage}
          brandingPool={['RDS', 'OTHER']}
        />
      </tbody>
    </table>
  );
}

const editText = (current: string, next: string) => {
  fireEvent.click(screen.getByText(current));
  const input = screen.getByDisplayValue(current);
  fireEvent.change(input, { target: { value: next } });
  fireEvent.blur(input);
};

describe('SKU Master edit row keeps the typed value until Save', () => {
  it('a changed description stays on screen after leaving the cell', () => {
    render(<Harness />);
    editText('RDS BOLSTER 810', 'BOLSTER 810');
    expect(screen.getByText('BOLSTER 810')).toBeTruthy();
    expect(screen.queryByText('RDS BOLSTER 810')).toBeNull();
  });

  it('re-opening the cell edits the staged value, not the stored one', () => {
    render(<Harness />);
    editText('RDS BOLSTER 810', 'BOLSTER 810');
    fireEvent.click(screen.getByText('BOLSTER 810'));
    expect(screen.getByDisplayValue('BOLSTER 810')).toBeTruthy();
  });

  it('a changed product code stays on screen after leaving the cell', () => {
    render(<Harness />);
    editText('810 BOLSTER', 'BOLSTER-810');
    expect(screen.getByText('BOLSTER-810')).toBeTruthy();
    expect(screen.queryByText('810 BOLSTER')).toBeNull();
  });

  it('clearing a mattress branding shows it cleared, not the stored brand', () => {
    render(<Harness view="mattress" />);
    const select = screen.getByDisplayValue('RDS') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: '' } });
    expect((screen.getAllByRole('combobox')[0] as HTMLSelectElement).value).toBe('');
  });

  it('switching the sofa tier shows that tier\'s price, not the last tier\'s', () => {
    const { rerender } = render(<Harness view="sofa" tier="PRICE_2" />);
    expect(screen.getByDisplayValue('1000.00')).toBeTruthy();
    rerender(<Harness view="sofa" tier="PRICE_1" />);
    expect(screen.getByDisplayValue('900.00')).toBeTruthy();
    expect(screen.queryByDisplayValue('1000.00')).toBeNull();
  });
});

describe('stageRowEdit — the Save count means real changes', () => {
  it('keeps a real change', () => {
    expect(stageRowEdit({}, baseRow, 'mfg-1', { name: 'BOLSTER 810' })).toEqual({ 'mfg-1': { name: 'BOLSTER 810' } });
  });

  it('drops a field typed back to the stored value, and the row with it', () => {
    const once = stageRowEdit({}, baseRow, 'mfg-1', { name: 'BOLSTER 810' });
    expect(stageRowEdit(once, baseRow, 'mfg-1', { name: 'RDS BOLSTER 810' })).toEqual({});
  });

  it('tabbing through an unchanged price stages nothing', () => {
    expect(stageRowEdit({}, baseRow, 'mfg-1', { basePriceSen: 5000 })).toEqual({});
    expect(stageRowEdit({}, baseRow, 'mfg-1', { price1Sen: null })).toEqual({});
  });

  it('a cleared price or branding is a change', () => {
    expect(stageRowEdit({}, baseRow, 'mfg-1', { basePriceSen: null })).toEqual({ 'mfg-1': { basePriceSen: null, was: { basePriceSen: 5000, costPctBp: null } } });
    expect(stageRowEdit({}, baseRow, 'mfg-1', { branding: null })).toEqual({ 'mfg-1': { branding: null } });
  });

  it('a seat price list that only changed order is not a change', () => {
    const reordered = [...(baseRow.seat_height_prices ?? [])].reverse();
    expect(stageRowEdit({}, baseRow, 'mfg-1', { seatHeightPrices: reordered })).toEqual({});
  });

  it('other rows are untouched', () => {
    const prev = { other: { name: 'X' } };
    expect(stageRowEdit(prev, baseRow, 'mfg-1', { name: 'BOLSTER 810' })).toEqual({ other: { name: 'X' }, 'mfg-1': { name: 'BOLSTER 810' } });
  });
});

/* Cost % (owner 2026-12-10): a product costs a fixed amount or a % of what it
   sells for, never both. The page stages through stageRowEdit, so this harness
   does too. */
function PctHarness({ row }: { row: MfgProductRow }) {
  const [pending, setPending] = useState<Record<string, ProductEditPatch>>({});
  const onStage = useCallback((id: string, patch: ProductEditPatch) => {
    setPending((prev) => stageRowEdit(prev, row, id, patch));
  }, [row]);
  return (
    <table>
      <tbody>
        <ProductRow
          row={row}
          editMode
          isSofaView={false}
          isMattressView={false}
          sofaSizes={[]}
          tier="PRICE_2"
          selected={false}
          onToggleSelected={() => {}}
          patch={pending[row.id]}
          onStage={onStage}
          brandingPool={[]}
        />
      </tbody>
    </table>
  );
}

describe('Cost % on the edit row', () => {
  const fixedRow: MfgProductRow = { ...baseRow, id: 'dt-1', code: 'DT-TOP', category: 'ACCESSORY', base_price_sen: 30800, price1_sen: 20000, cost_pct_bp: null, seat_height_prices: null };
  const pctRow: MfgProductRow = { ...fixedRow, id: 'dt-2', base_price_sen: null, price1_sen: null, cost_pct_bp: 5000 };

  it('a typed % clears Price 2 and Price 1 on screen before Save', () => {
    render(<PctHarness row={fixedRow} />);
    const box = screen.getByLabelText('Cost % for DT-TOP');
    fireEvent.change(box, { target: { value: '50' } });
    fireEvent.blur(box);
    expect(screen.getByLabelText('Cost % for DT-TOP')).toHaveValue('50');
    expect(screen.queryByDisplayValue('308.00')).toBeNull();
    expect(screen.queryByDisplayValue('200.00')).toBeNull();
  });

  it('a typed price clears the % on screen', () => {
    render(<PctHarness row={pctRow} />);
    expect(screen.getByLabelText('Cost % for DT-TOP')).toHaveValue('50');
    const price = screen.getAllByRole('spinbutton')[0]!;
    fireEvent.change(price, { target: { value: '250' } });
    fireEvent.blur(price);
    expect(screen.getByLabelText('Cost % for DT-TOP')).toHaveValue('');
  });

  it('a value that is not a % goes back to what was there', () => {
    render(<PctHarness row={pctRow} />);
    const box = screen.getByLabelText('Cost % for DT-TOP');
    fireEvent.change(box, { target: { value: '150' } });
    fireEvent.blur(box);
    expect(screen.getByLabelText('Cost % for DT-TOP')).toHaveValue('50');
  });

  it('a sofa row shows no Cost % box', () => {
    render(<PctHarness row={{ ...pctRow, category: 'SOFA', cost_pct_bp: null }} />);
    expect(screen.queryByLabelText('Cost % for DT-TOP')).toBeNull();
  });

  it('stages a % with the fixed cost cleared, and a price with the % cleared', () => {
    expect(stageRowEdit({}, fixedRow, 'dt-1', { costPctBp: 5000 })).toEqual({ 'dt-1': { costPctBp: 5000, basePriceSen: null, price1Sen: null, was: { costPctBp: null, basePriceSen: 30800, price1Sen: 20000 } } });
    expect(stageRowEdit({}, pctRow, 'dt-2', { basePriceSen: 25000 })).toEqual({ 'dt-2': { basePriceSen: 25000, costPctBp: null, was: { basePriceSen: null, costPctBp: 5000 } } });
    expect(stageRowEdit({}, pctRow, 'dt-2', { costPctBp: 5000 })).toEqual({});
    expect(stageRowEdit({}, pctRow, 'dt-2', { costPctBp: null })).toEqual({ 'dt-2': { costPctBp: null, was: { costPctBp: 5000 } } });
  });
});

describe('two people on one product', () => {
  it.each(['sofa', 'mattress'] as const)('a price somebody else saved shows after the list is read again, and leaving the %s cell does not put the old one back', (view) => {
    const reread: MfgProductRow = { ...baseRow, base_price_sen: 110000, seat_height_prices: upsertHeightTier(baseRow.seat_height_prices, '24', 'PRICE_2', 110000) };
    const staged: ProductEditPatch[] = [];
    const table = (row: MfgProductRow) => (
      <table><tbody>
        <ProductRow row={row} editMode isSofaView={view === 'sofa'} isMattressView={view === 'mattress'} sofaSizes={['24']} tier="PRICE_2"
          selected={false} onToggleSelected={() => {}} brandingPool={[]} onStage={(id, patch) => { staged.push(stageRowEdit({}, row, id, patch)[id] ?? {}); }} />
      </tbody></table>
    );
    const { rerender } = render(table(baseRow));
    rerender(table(reread));
    const cell = screen.getByRole('spinbutton');
    fireEvent.blur(cell);
    expect(cell).toHaveValue(1100);
    expect(staged).toEqual([{}]);
  });

  const seats = baseRow.seat_height_prices ?? [];
  const typed = upsertHeightTier(seats, '24', 'PRICE_2', 120000);

  it('keeps what the row showed when the price was typed, even when the list is read again before Save', () => {
    const first = stageRowEdit({}, baseRow, 'mfg-1', { seatHeightPrices: typed });
    const reread: MfgProductRow = { ...baseRow, base_price_sen: 7000, seat_height_prices: upsertHeightTier(seats, '24', 'PRICE_2', 110000) };
    const second = stageRowEdit(first, reread, 'mfg-1', { basePriceSen: 8000 });
    expect(second['mfg-1']!.was).toEqual({ seatHeightPrices: seats, basePriceSen: 7000, costPctBp: null });
  });

  it('after a refusal keeps the typed price and takes the price there now as what it replaces', () => {
    const blocker = skuSaveBlocker(JSON.stringify({
      error: 'price_changed', reason: 'The cost for seat 24 at Price 2 is now RM 1,100.00.',
      clashes: [{ field: 'seatHeightPrices', height: '24', tier: 'PRICE_2', part: 'priceSen', current: 110000 }, { field: 'basePriceSen', current: 7000 }],
    }))!;
    expect(blocker.message).toContain('is now RM 1,100.00. Press Save again to use your price instead');
    const edit = stageRowEdit({}, baseRow, 'mfg-1', { seatHeightPrices: typed, basePriceSen: 8000 })['mfg-1']!;
    const again = ontoCurrentPrices(edit, blocker.clashes!);
    expect(again).toMatchObject({ seatHeightPrices: typed, basePriceSen: 8000, was: { basePriceSen: 7000 } });
    expect(again.was!.seatHeightPrices!.find((s) => s.height === '24' && s.tier === 'PRICE_2')?.priceSen).toBe(110000);
  });
});
