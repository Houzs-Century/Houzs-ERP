/* The Cash Flow forecast's Collection rates table (owner 2026-12-22: a month's typed rate wins, an untyped month
   follows the measured one). Pinned: two rows across the twelve months, the measured rates in grey and what they were
   measured from; a typed rate kept, an emptied box back to grey, a bad one refused; Save sends the twelve months alone;
   the server's refusal shown; reading only without the write key; a table that could not be measured says the rates
   are not used. Made-up figures. */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { CollectionRatesTable } from '../../../vendor/scm/lib/cash-flow-forecast-queries';

const SHOWN = ['2026-11', '2026-12', '2027-01', '2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07', '2027-08', '2027-09', '2027-10'];
const DATA: CollectionRatesTable = {
  currentMonth: '2026-11', shown: SHOWN,
  months: { '2026-10': { depositBp: 7000, settlementBp: null }, '2027-01': { depositBp: 5000, settlementBp: null } },
  measured: { from: '2026-08-01', to: '2026-10-31', depositSen: 636_000_00, ordersSen: 1_000_000_00, settlementSen: 340_000_00, salesSen: 1_000_000_00, depositBp: 6360, settlementBp: 3400 },
  reason: null,
};
const state = { data: DATA as CollectionRatesTable | undefined };
const mutateAsync = vi.fn(async (_m: unknown): Promise<unknown> => ({ ok: true }));
vi.mock('../../../vendor/scm/lib/cash-flow-forecast-queries', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useCollectionRates: () => ({ data: state.data, isError: false }),
  useSaveCollectionRates: () => ({ mutateAsync, isPending: false }),
}));
const { CollectionRatesDialog, parseRate, rateText, shownRates, withRate } = await import('./CollectionRatesDialog');

const cell = (ym: string, label: string) => screen.getByLabelText(`${ym} ${label}`) as HTMLInputElement;
const key = (el: HTMLInputElement, value: string) => { fireEvent.focus(el); fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };

beforeEach(() => { mutateAsync.mockReset().mockResolvedValue({ ok: true }); state.data = DATA; });

describe('the Collection rates table', () => {
  test('a rate is a number from 0 to 200 with at most two decimals; an empty box is none', () => {
    expect([parseRate(''), parseRate(' 63.6 '), parseRate('50%'), parseRate('0'), parseRate('200'), parseRate('12.25')]).toEqual([null, 6360, 5000, 0, 20000, 1225]);
    expect([parseRate('200.01'), parseRate('-1'), parseRate('1.234'), parseRate('abc')]).toEqual([undefined, undefined, undefined, undefined]);
    expect([rateText(6360), rateText(5000), rateText(1225), rateText(0), rateText(null)]).toEqual(['63.6', '50', '12.25', '0', '']);
  });

  test('a rate set or cleared; a month with neither goes; Save sends only the months shown', () => {
    const one = withRate({}, '2026-12', 'settlementBp', 4000);
    expect(one).toEqual({ '2026-12': { depositBp: null, settlementBp: 4000 } });
    expect(withRate(one, '2026-12', 'settlementBp', null)).toEqual({});
    expect(withRate(one, '2026-12', 'depositBp', 0)).toEqual({ '2026-12': { depositBp: 0, settlementBp: 4000 } });
    expect(shownRates(DATA.months, SHOWN)).toEqual({ '2027-01': { depositBp: 5000, settlementBp: null } });
  });

  test('two rows across twelve months; the measured rates in grey, a typed one in its box, and what they were measured from', () => {
    render(<CollectionRatesDialog onClose={() => {}} canWrite />);
    const table = screen.getByRole('table', { name: 'Collection rates by month' });
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Rate', 'Nov 2026', 'Dec 2026', 'Jan 2027', 'Feb 2027', 'Mar 2027', 'Apr 2027', 'May 2027', 'Jun 2027', 'Jul 2027', 'Aug 2027', 'Sep 2027', 'Oct 2027']);
    expect(cell('2026-11', 'Deposit %').value).toBe('');
    expect(cell('2026-11', 'Deposit %').placeholder).toBe('63.6');
    expect(cell('2026-11', 'Settlement %').placeholder).toBe('34');
    expect(cell('2027-01', 'Deposit %').value).toBe('50');
    expect(document.body.textContent).toContain('from Nov 2026: the deposits are the month');
    expect(document.body.textContent).toContain("The grey rates are the actual Cash Flow's from Aug 2026 to Oct 2026: its deposits RM 636,000.00 over the orders taken RM 1,000,000.00, its settlements RM 340,000.00 over the P&L's sales RM 1,000,000.00.");
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
  });

  test('typed rates kept, an emptied box back to grey, a bad one refused; Save sends the twelve months', async () => {
    const onClose = vi.fn();
    render(<CollectionRatesDialog onClose={onClose} canWrite />);
    key(cell('2026-12', 'Settlement %'), '40');
    key(cell('2027-01', 'Deposit %'), '');
    key(cell('2027-02', 'Deposit %'), '250');
    expect(cell('2027-02', 'Deposit %').value).toBe('');
    key(cell('2027-03', 'Deposit %'), '55.5%');
    expect(screen.getByText('Unsaved changes')).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(mutateAsync).toHaveBeenCalledWith({
      '2026-12': { depositBp: null, settlementBp: 4000 },
      '2027-03': { depositBp: 5550, settlementBp: null },
    });
    expect(onClose).toHaveBeenCalled();
  });

  test("the server's refusal is shown and the table stays open", async () => {
    mutateAsync.mockRejectedValue(Object.assign(new Error('400'), { body: JSON.stringify({ error: 'bad_cell', message: '2027-01 Deposit %: a percentage from 0 to 200' }) }));
    const onClose = vi.fn();
    render(<CollectionRatesDialog onClose={onClose} canWrite />);
    key(cell('2026-12', 'Deposit %'), '10');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save' })); });
    expect(screen.getByRole('alert').textContent).toBe('2027-01 Deposit %: a percentage from 0 to 200');
    expect(onClose).not.toHaveBeenCalled();
  });

  test('without the write key the boxes are read only; rates that could not be measured are said not to be used', () => {
    state.data = { ...DATA, measured: null, reason: "the Forecast P&L's worked-out figures could not be read (timeout)" };
    render(<CollectionRatesDialog onClose={() => {}} canWrite={false} />);
    expect(cell('2026-11', 'Deposit %').readOnly).toBe(true);
    expect(cell('2026-11', 'Deposit %').placeholder).toBe('');
    expect(screen.getByRole('alert').textContent).toContain("The rates could not be measured (the Forecast P&L's worked-out figures could not be read (timeout)): the forecast brings the customers' money in as they paid, whatever is typed here.");
    expect(screen.getByText(/needs the payment vouchers/)).toBeTruthy();
  });
});
