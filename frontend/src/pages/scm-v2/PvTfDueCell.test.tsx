/* A payment's trade finance due date on its details (owner 2026-12-17: 做 Payment
   的时候可以放 Due Date): the pencil opens a date box; Save sends the day for this
   voucher, Clear sends none, Cancel sends nothing; a refusal is shown; without
   the right there is no pencil. The server's rules are pinned in
   backend/tests/pvTfDueDate.test.ts. */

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
    render(<PvTfDueCell pvId="pv-1" dueDate={null} voucherDate="2026-12-08" canChange />);
    expect(screen.getByText('—')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Set the trade finance due date'));
    fireEvent.change(screen.getByLabelText('Trade finance due date'), { target: { value: '2027/01/13' } });
    fireEvent.click(screen.getByText('Save'));
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls[0]![0]).toEqual({ id: 'pv-1', tfDueDate: '2027-01-13' });
  });

  test('a date already set shows; Clear sends none, Cancel sends nothing', () => {
    render(<PvTfDueCell pvId="pv-2" dueDate="2026-12-29" voucherDate="2026-11-20" canChange />);
    expect(screen.getByText('2026/12/29')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Change the trade finance due date'));
    fireEvent.click(screen.getByText('Cancel'));
    expect(mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Change the trade finance due date'));
    fireEvent.click(screen.getByText('Clear'));
    expect(mutate.mock.calls[0]![0]).toEqual({ id: 'pv-2', tfDueDate: null });
  });

  test('a refusal is shown to the user', () => {
    mutate.mockImplementation((_vars: unknown, opts: { onError: (e: unknown) => void }) => opts.onError(new Error('The trade finance due date 2026-11-19 is before the voucher date 2026-11-20.')));
    render(<PvTfDueCell pvId="pv-2" dueDate="2026-12-29" voucherDate="2026-11-20" canChange />);
    fireEvent.click(screen.getByLabelText('Change the trade finance due date'));
    fireEvent.click(screen.getByText('Clear'));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Trade finance due date not saved', tone: 'error', body: expect.stringContaining('before the voucher date') }));
  });

  test('without the right there is no pencil', () => {
    render(<PvTfDueCell pvId="pv-3" dueDate="2026-12-29" voucherDate="2026-11-20" canChange={false} />);
    expect(screen.getByText('2026/12/29')).toBeTruthy();
    expect(screen.queryByLabelText('Change the trade finance due date')).toBeNull();
  });
});
