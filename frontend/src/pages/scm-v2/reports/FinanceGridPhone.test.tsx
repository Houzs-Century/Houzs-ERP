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

  it('keeps a typed box', () => {
    render(<FinanceGridPhone layoutKey="t" columns={columns} showPct={false} isOpen={() => false} toggle={() => {}}
      rows={[{ id: 'fc', label: 'Forecast', cells: { jan: { sen: 100, look: 'typed', title: null, boxes: <input aria-label="January forecast" /> } } }]} />);
    fireEvent.click(screen.getByRole('button', { name: /Forecast/ }));
    expect(screen.getByLabelText('January forecast')).toBeTruthy();
  });
});
