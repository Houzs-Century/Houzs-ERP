import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const DAYS = vi.hoisted(() => {
  const day = (date: string) => ({ data: { date, rows: [{ bucket: 'cash', systemSen: 10_000, countedSen: null, diffSen: null, status: 'DRAFT', notes: null }] }, isLoading: false, isError: false, error: null });
  return { '2026-12-31': day('2026-12-31'), '2027-01-01': day('2027-01-01') } as Record<string, ReturnType<typeof day>>;
});
const save = vi.fn();
vi.mock('./accounting-phase1-queries', () => ({
  useDailyBank: () => ({ data: undefined, isLoading: true, isError: false, error: null }),
  useDailyClose: (date: string) => DAYS[date],
  useSaveDailyClose: () => ({ mutate: save, isPending: false }),
  useConfirmDailyClose: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../../hooks/useBranding', () => ({ useBranding: () => ({ companyName: 'ZZ Test' }) }));
vi.mock('../../auth/AuthContext', () => ({ useAuth: () => ({ user: { name: 'ZZ Test' } }) }));

import { DailyBank } from './DailyBank';

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-31T15:59:30Z')); });
afterEach(() => vi.useRealTimers());

const counted = () => screen.getByLabelText<HTMLInputElement>('Cash counted');

test('the cash counted for 31 December is still there after midnight, saves for 31 December, and Today then moves on', () => {
  render(<MemoryRouter initialEntries={['/scm/daily-bank?view=close']}><DailyBank /></MemoryRouter>);
  fireEvent.change(counted(), { target: { value: '95.50' } });
  act(() => { vi.advanceTimersByTime(90_000); });
  expect(screen.getByText('Close 2026/12/31')).toBeTruthy();
  expect(counted().value).toBe('95.50');
  fireEvent.click(screen.getByRole('button', { name: 'Save counts' }));
  expect(save.mock.calls[0]![0]).toEqual({ date: '2026-12-31', buckets: [{ bucket: 'cash', countedSen: 9_550 }] });
  fireEvent.click(screen.getByRole('button', { name: 'Today' }));
  expect(screen.getByText('Close 2027/01/01')).toBeTruthy();
});
