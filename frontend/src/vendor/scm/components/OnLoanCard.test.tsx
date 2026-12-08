import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';
import { onLoanByNote, type OnLoanRow } from '../lib/on-loan-queries';

const state = vi.hoisted(() => ({ data: null as unknown, error: null as unknown }));
vi.mock('../lib/on-loan-queries', async (orig) => ({
  ...(await orig<typeof import('../lib/on-loan-queries')>()),
  useOnLoan: () => ({ data: state.data, error: state.error }),
}));

import { OnLoanCard } from './OnLoanCard';

const row = (p: Partial<OnLoanRow>): OnLoanRow => ({
  noteId: 'cn1', noteNo: 'HC-CN-2612-001', noteDate: '2026-12-01', debtorCode: 'C1', debtorName: 'Tan',
  itemCode: 'MATT-A', variantKey: '', description: 'Mattress A', qtyOnLoan: 1, since: '2026-12-01', soDocNos: [], ...p,
});
const wrap = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('OnLoanCard', () => {
  test('renders nothing when the company has no ON LOAN warehouse', () => {
    state.data = { enabled: false, rows: [] };
    wrap(<OnLoanCard noteId={null} />);
    expect(screen.queryByTestId('on-loan-card')).toBeNull();
  });

  test('the list view names the note, the customer and the linked Sales Order', () => {
    state.data = { enabled: true, rows: [row({ qtyOnLoan: 2, soDocNos: ['HC-SO-1'] }), row({ noteId: 'cn2', noteNo: 'HC-CN-2612-002', itemCode: 'BED-B' })] };
    wrap(<OnLoanCard noteId={null} />);
    const card = screen.getByTestId('on-loan-card');
    expect(card.textContent).toContain('On loan (3 units)');
    expect(card.textContent).toContain('Tan');
    expect(card.textContent).toContain('HC-SO-1');
    expect(card.textContent).toContain('Not linked');
    expect(screen.getByText('HC-CN-2612-001').getAttribute('href')).toBe('/scm/consignment-notes/cn1');
  });

  test('a note with nothing on loan shows no card', () => {
    state.data = { enabled: true, rows: [] };
    wrap(<OnLoanCard noteId="cn1" />);
    expect(screen.queryByTestId('on-loan-card')).toBeNull();
  });

  test('a load failure is shown, not hidden', () => {
    state.data = null;
    state.error = new Error('boom');
    wrap(<OnLoanCard noteId={null} />);
    expect(screen.getByText(/Could not load the goods on loan: boom/)).toBeTruthy();
    state.error = null;
  });
});

describe('onLoanByNote', () => {
  test('sums units per note and skips rows with no note', () => {
    expect(onLoanByNote([row({ qtyOnLoan: 2 }), row({ qtyOnLoan: 1, itemCode: 'X' }), row({ noteId: null, qtyOnLoan: 5 })]))
      .toEqual(new Map([['cn1', 3]]));
  });
});
