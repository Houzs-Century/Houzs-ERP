import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { FinanceGridPhone } from './FinanceGridPhone';

afterEach(cleanup);

const columns = [
  { key: 'jan', label: 'Jan', kind: 'money' as const, width: 90 },
  { key: 'all', label: 'Total', kind: 'money' as const, width: 90, total: true },
];

describe('a finance table on a phone', () => {
  it('shows the name and the total, and the months one press down', () => {
    render(<FinanceGridPhone layoutKey="t" columns={columns} showPct={false} isOpen={() => false} toggle={() => {}}
      rows={[{ id: 'rent', label: 'Rent', cells: { jan: 1000, all: 2500 } }]} />);
    expect(screen.getByText('25.00')).toBeTruthy();
    expect(screen.queryByText('10.00')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Rent/ }));
    expect(screen.getByText('10.00')).toBeTruthy();
  });

  it('sets the rows under a line in from its name, further where an arrow stands before it', () => {
    const under = (id: string) => [{ id, label: `Under ${id}`, cells: { all: 100 } }];
    const { container } = render(<FinanceGridPhone layoutKey="t" columns={columns} showPct={false} isOpen={() => false} toggle={() => {}}
      rows={[{ id: 'a', label: 'A', cells: { all: 100 }, under: under('a1') }, { id: 'b', label: 'B', cells: { all: 100 }, lead: <button type="button">open</button>, under: under('b1') }]} />);
    expect([...container.querySelectorAll('li')].map((li) => [li.dataset.row, li.style.paddingLeft, li.querySelector('div')!.classList.contains('pl-9')]))
      .toEqual([['a', '0px', false], ['a1', '12px', false], ['b', '0px', false], ['b1', '12px', true]]);
    expect(screen.getByRole('button', { name: 'open' })).toBeTruthy();
  });

  it('keeps a typed box, its % its own and not said again', () => {
    render(<FinanceGridPhone layoutKey="t" columns={columns} showPct isOpen={() => false} toggle={() => {}}
      rows={[{ id: 'fc', label: 'Forecast', pct: { jan: 12.5, all: 20 }, cells: { jan: { sen: 100, look: 'typed', title: null, boxes: <input aria-label="January forecast" /> }, all: 100 } }]} />);
    fireEvent.click(screen.getByRole('button', { name: /Forecast/ }));
    expect(screen.getByLabelText('January forecast')).toBeTruthy();
    expect(screen.queryByText('12.5%')).toBeNull();
    expect(screen.getByText('20.0%')).toBeTruthy();
  });

  it('puts the columns of a month under its name, each by its showroom', () => {
    const under = (over: string, key: string) => ['North', 'Total'].map((label) => ({ key: `${label} ${key}`, label, over, kind: 'money' as const, width: 90, total: label === 'Total' }));
    const beside = [{ key: 'na', label: 'Actual', over: 'Nov', group: 'North', kind: 'money' as const, width: 90 }, { key: 'ta', label: 'Actual', over: 'Nov', group: 'Total', kind: 'money' as const, width: 90, total: true }];
    const all = [...beside, ...under('Dec', 'dec'), ...under('Jan', 'jan')];
    const { container } = render(<FinanceGridPhone layoutKey="t" columns={all} showPct={false} isOpen={() => false} toggle={() => {}}
      rows={[{ id: 'rent', label: 'Rent', cells: { na: 100, ta: 200, 'North dec': 300, 'Total dec': 400, 'Total jan': 600 } }]} />);
    expect(screen.getByRole('button', { name: /Rent/ }).textContent).toBe('Rent4.00');
    fireEvent.click(screen.getByRole('button', { name: /Rent/ }));
    expect([...container.querySelectorAll('dl')].map((dl) => [dl.previousElementSibling!.textContent, ...[...dl.children].map((x) => x.textContent)])).toEqual([
      ['Nov', 'North · Actual1.00', 'Total · Actual2.00'], ['Dec', 'North3.00', 'Total4.00'], ['Jan', 'Total6.00'],
    ]);
  });
});
