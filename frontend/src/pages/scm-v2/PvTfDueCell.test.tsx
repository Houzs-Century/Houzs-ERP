/* A payment's trade finance due date on its details (owner 2026-12-17: 做 Payment
   的时候可以放 Due Date), with the interest and fee repaid with it (owner
   2026-12-18: 会有手续费和利息, 照银行单打): the pencil opens the date and the two
   amounts; Save sends all three for this voucher, Clear sends none, Cancel sends
   nothing; a refusal is shown; without the right there is no pencil. The
   server's rules are pinned in backend/tests/pvTfDueDate.test.ts. */

import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const mutate = vi.fn();
const notify = vi.fn();
vi.mock('../../vendor/scm/lib/payment-voucher-queries', () => ({
  useSetPvTfDue: () => ({ mutate, isPending: false }),
}));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => notify }));

import { PvTfDueCell } from './PvTfDueCell';

beforeEach(() => { mutate.mockReset(); notify.mockReset(); });

describe('PvTfDueCell', () => {
  test('the pencil opens the date; Save sends the day for this voucher', () => {
    render(<PvTfDueCell pvId="pv-1" dueDate={null} interestSen={null} feeSen={null} voucherDate="2026-12-08" canChange />);
    expect(screen.getByText('—')).toBeTruthy();
    expect(screen.queryByText(/Interest/)).toBeNull();
    fireEvent.click(screen.getByLabelText('Set the trade finance due date'));
    fireEvent.change(screen.getByLabelText('Trade finance due date'), { target: { value: '2027/01/13' } });
    fireEvent.click(screen.getByText('Save'));
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0]![0]).toEqual({ id: 'pv-1', tfDueDate: '2027-01-13', tfInterestSen: null, tfFeeSen: null });
  });

  test('interest and fee typed from the bank notice are sent with the date, in sen', () => {
    render(<PvTfDueCell pvId="pv-1" dueDate={null} interestSen={null} feeSen={null} voucherDate="2026-12-08" canChange />);
    fireEvent.click(screen.getByLabelText('Set the trade finance due date'));
    fireEvent.change(screen.getByLabelText('Trade finance due date'), { target: { value: '2027/01/13' } });
    const interest = screen.getByLabelText('Trade finance interest');
    fireEvent.focus(interest);
    fireEvent.change(interest, { target: { value: '382.50' } });
    fireEvent.blur(interest);
    const fee = screen.getByLabelText('Trade finance fee');
    fireEvent.focus(fee);
    fireEvent.change(fee, { target: { value: '50' } });
    fireEvent.blur(fee);
    fireEvent.click(screen.getByText('Save'));
    expect(mutate.mock.calls[0]![0]).toEqual({ id: 'pv-1', tfDueDate: '2027-01-13', tfInterestSen: 38_250, tfFeeSen: 5_000 });
  });

  test('the amounts set show under the date and open in the boxes; a blanked box sends none', () => {
    render(<PvTfDueCell pvId="pv-2" dueDate="2026-12-29" interestSen={38_250} feeSen={null} voucherDate="2026-11-20" canChange />);
    expect(screen.getByText(/Interest RM\s?382\.50 · Fee —/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Change the trade finance due date'));
    const interest = screen.getByLabelText('Trade finance interest') as HTMLInputElement;
    expect(interest.value).toBe('382.50');
    fireEvent.focus(interest);
    fireEvent.change(interest, { target: { value: '' } });
    fireEvent.blur(interest);
    fireEvent.click(screen.getByText('Save'));
    expect(mutate.mock.calls[0]![0]).toEqual({ id: 'pv-2', tfDueDate: '2026-12-29', tfInterestSen: null, tfFeeSen: null });
  });

  test('a date already set shows; Clear sends none, Cancel sends nothing', () => {
    render(<PvTfDueCell pvId="pv-2" dueDate="2026-12-29" interestSen={38_250} feeSen={5_000} voucherDate="2026-11-20" canChange />);
    expect(screen.getByText('2026/12/29')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Change the trade finance due date'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Change the trade finance due date'));
    fireEvent.click(screen.getByText('Clear'));
    expect(mutate.mock.calls[0]![0]).toEqual({ id: 'pv-2', tfDueDate: null, tfInterestSen: null, tfFeeSen: null });
  });

  test('a refusal is shown to the user', () => {
    mutate.mockImplementation((_vars: unknown, opts: { onError: (e: unknown) => void }) => opts.onError(new Error('The trade finance due date 2026-11-19 is before the voucher date 2026-11-20.')));
    render(<PvTfDueCell pvId="pv-2" dueDate="2026-12-29" interestSen={null} feeSen={null} voucherDate="2026-11-20" canChange />);
    fireEvent.click(screen.getByLabelText('Change the trade finance due date'));
    fireEvent.click(screen.getByText('Clear'));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Trade finance due date not saved', tone: 'error', body: expect.stringContaining('before the voucher date') }));
  });

  test('without the right there is no pencil', () => {
    render(<PvTfDueCell pvId="pv-3" dueDate="2026-12-29" interestSen={null} feeSen={null} voucherDate="2026-11-20" canChange={false} />);
    expect(screen.getByText('2026/12/29')).toBeTruthy();
    expect(screen.queryByLabelText('Change the trade finance due date')).toBeNull();
  });
});
