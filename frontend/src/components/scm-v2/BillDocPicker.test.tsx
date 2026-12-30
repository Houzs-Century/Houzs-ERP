import { useState } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BillDocPicker, type BillPick, type BillPickerAdapter } from './BillDocPicker';

type Line = { id: string; doc: string; supplier: string };
const drawn = vi.fn();
const adapter: BillPickerAdapter<Line> = {
  key: (l) => l.id, docNo: (l) => l.doc, docMeta: (lines) => { drawn(lines[0]!.doc); return lines[0]!.supplier; },
  itemCode: (l) => l.id, itemGroup: () => 'mattress', variants: () => null, description: () => null,
  remaining: () => 2, unitPriceSen: () => 100, currency: () => 'MYR', unavailable: () => null,
};
const NONE: [] = [];
const noProblem = () => null;
const linesOf = (docs: number): Line[] => Array.from({ length: docs * 2 }, (_, i) => ({
  id: `L${i}`, doc: `GRN-${Math.floor(i / 2)}`, supplier: Math.floor(i / 2) % 2 === 0 ? 'A' : 'B',
}));

function Page({ lines }: { lines: Line[] }) {
  const [picks, setPicks] = useState<Partial<Record<string, BillPick>>>({});
  const supplier = lines.find((l) => picks[l.id]?.picked)?.supplier ?? null;
  const count = Object.values(picks).filter((p) => p?.picked).length;
  return (
    <BillDocPicker<Line>
      cardTitle="Lines" statusText={`${count} ticked`} clearDisabled={count === 0} onClear={() => setPicks({})}
      notices={null} explanation={null} emptyState={null}
      search={{ value: '', onChange: () => {}, placeholder: '', ariaLabel: 'Search', hiddenPickCount: 0, submitVerb: 'Continue' }}
      lines={lines} adapter={adapter} remainingHead="Remaining" extraColumns={NONE} picks={picks}
      lockReason={(l) => (supplier !== null && supplier !== l.supplier ? 'Different supplier' : null)}
      onToggle={(l) => { if (supplier === null || supplier === l.supplier) setPicks({ ...picks, [l.id]: { picked: !picks[l.id]?.picked, qty: 2 } }); }}
      onToggleDoc={(ls, on) => setPicks((s) => ({ ...s, ...Object.fromEntries(ls.map((l) => [l.id, { picked: on, qty: 2 }])) }))}
      onQty={(l, qty) => setPicks({ ...picks, [l.id]: { picked: true, qty } })}
      qtyProblem={noProblem} lineAriaLabels
    />
  );
}

afterEach(() => { cleanup(); drawn.mockClear(); });

describe('BillDocPicker', () => {
  it('shows every document, past the ones drawn first', async () => {
    render(<Page lines={linesOf(120)} />);
    expect(await screen.findByText('GRN-119')).toBeTruthy();
    expect(screen.getAllByTestId('bill-picker-doc')).toHaveLength(120);
  });

  it('a second tick in the same supplier redraws only that document', async () => {
    render(<Page lines={linesOf(60)} />);
    await screen.findByText('GRN-59');
    fireEvent.click(screen.getByLabelText('Bill L0'));
    drawn.mockClear();
    fireEvent.click(screen.getByLabelText('Bill L4'));
    expect(new Set(drawn.mock.calls.map((c) => c[0] as string))).toEqual(new Set(['GRN-2']));
  });

  it('keeps every earlier tick, also from documents that were not redrawn', async () => {
    render(<Page lines={linesOf(60)} />);
    await screen.findByText('GRN-59');
    for (const id of ['L0', 'L4', 'L8', 'L1']) fireEvent.click(screen.getByLabelText(`Bill ${id}`));
    expect(screen.getByTestId('bill-picker-status').textContent).toBe('4 ticked');
    fireEvent.click(screen.getByLabelText('Bill L4'));
    expect(screen.getByTestId('bill-picker-status').textContent).toBe('3 ticked');
  });

  it('locks the other supplier at the first tick and frees it when the ticks are cleared', async () => {
    render(<Page lines={linesOf(4)} />);
    fireEvent.click(screen.getByLabelText('Bill L0'));
    const other = screen.getAllByTestId('bill-picker-doc')[1]!;
    expect(within(other).getByTestId('bill-picker-doc-note').textContent).toBe('Different supplier');
    expect((screen.getByLabelText('Bill L2') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByText('Clear picks'));
    expect((screen.getByLabelText('Bill L2') as HTMLInputElement).disabled).toBe(false);
  });
});
