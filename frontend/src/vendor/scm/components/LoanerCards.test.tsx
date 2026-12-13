import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, test, vi } from 'vitest';

const state = vi.hoisted(() => ({ links: [] as unknown[], lines: [] as unknown[], candidates: [] as unknown[] }));
const mutate = vi.hoisted(() => vi.fn());
vi.mock('../lib/loaner-queries', () => ({
  useSoLoaners: () => ({ data: { links: state.links } }),
  useLoanerDocLines: () => ({ data: { lines: state.lines }, error: null }),
  useSoLineCandidates: () => ({ data: { candidates: state.candidates }, error: null, isLoading: false }),
  useSetLoanerLink: () => ({ mutate, isPending: false, error: null }),
}));

import { LoanerLinksSection, LoanerOutCard } from './LoanerCards';

const wrap = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('LoanerOutCard (Sales Order)', () => {
  test('renders nothing when nothing is on loan', () => {
    state.links = [];
    wrap(<LoanerOutCard docNo="HC-SO-1" />);
    expect(screen.queryByTestId('loaner-out-card')).toBeNull();
  });
  test('reads "Loaner out: <CN>" with the item and the order line it is for', () => {
    state.links = [{ kind: 'cn', docId: 'cn1', docNo: 'HC-CN-2612-009', docStatus: 'DISPATCHED', lineId: 'n1', itemCode: 'BED-LOAN', description: null, qty: 1, soItemId: 's1', soDocNo: 'HC-SO-1', soItemCode: 'BED-A' }];
    wrap(<LoanerOutCard docNo="HC-SO-1" />);
    const card = screen.getByTestId('loaner-out-card');
    expect(card.textContent).toContain('Loaner out: HC-CN-2612-009');
    expect(card.textContent).toContain('BED-LOAN x1 · for BED-A · DISPATCHED');
    expect(screen.getByText('HC-CN-2612-009').getAttribute('href')).toBe('/scm/consignment-notes/cn1');
  });
});

describe('LoanerLinksSection (Consignment Note / Order)', () => {
  test('an unlinked line offers Link SO line; picking a candidate saves that SO line', () => {
    state.lines = [{ lineId: 'n1', itemCode: 'BED-LOAN', description: null, qty: 1, soItemId: null, soDocNo: null, soItemCode: null }];
    state.candidates = [{ soItemId: 's1', soDocNo: 'HC-SO-1', itemCode: 'BED-A', description: null, qty: 1, debtorName: 'Tan' }];
    wrap(<LoanerLinksSection kind="cn" docId="cn1" editable />);
    expect(screen.getByTestId('loaner-links-section').textContent).toContain('Not linked to a Sales Order');
    fireEvent.click(screen.getByText('Link SO line'));
    fireEvent.click(screen.getByText('Link'));
    expect(mutate.mock.calls[0]?.[0]).toEqual({ lineId: 'n1', soItemId: 's1' });
  });
  test('a linked line shows the SO and can be unlinked', () => {
    mutate.mockClear();
    state.lines = [{ lineId: 'n1', itemCode: 'BED-LOAN', description: null, qty: 1, soItemId: 's1', soDocNo: 'HC-SO-1', soItemCode: 'BED-A' }];
    wrap(<LoanerLinksSection kind="co" docId="HC-CO-1" editable />);
    expect(screen.getByTestId('loaner-links-section').textContent).toContain('Serves HC-SO-1 · BED-A');
    fireEvent.click(screen.getByText('Unlink'));
    expect(mutate.mock.calls[0]?.[0]).toEqual({ lineId: 'n1', soItemId: null });
  });
  test('a cancelled document shows the links without buttons', () => {
    state.lines = [{ lineId: 'n1', itemCode: 'BED-LOAN', description: null, qty: 1, soItemId: null, soDocNo: null, soItemCode: null }];
    wrap(<LoanerLinksSection kind="cn" docId="cn1" editable={false} />);
    expect(screen.queryByText('Link SO line')).toBeNull();
  });
});
