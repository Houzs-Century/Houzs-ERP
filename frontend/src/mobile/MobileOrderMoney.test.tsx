// The phone's pieces of money moved from a cancelled order (docs/bugs/0933):
// the method option joins the picker only while there is a cancelled order to
// draw on, the pick hands back what is left there, a converted row posts only
// its source and amount, and the sources come by order number for a saved
// order and by phone for the New SO screen — which has no order yet.
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { useConvertSources, useOrdersWithMoney, fetchMock } = vi.hoisted(() => ({ useConvertSources: vi.fn(), useOrdersWithMoney: vi.fn(), fetchMock: vi.fn() }));
vi.mock('../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (path: string) => fetchMock(path) }));
vi.mock('../vendor/scm/lib/so-money-queries', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), useConvertSources, useOrdersWithMoney,
}));

import { ConvertSourceField, convertedBody, rmInput, useMobileConvertSources, withConvertOption } from './MobileOrderMoney';
import { CONVERT_LABEL, type ConvertSource } from '../vendor/scm/lib/so-money-queries';

afterEach(cleanup);

const SOURCES: ConvertSource[] = [
  { docNo: '2990-SO-2607-024', customer: 'Yap Kah Heng', status: 'CANCELLED', cancelledOn: '2026-08-01', remainingSen: 336_500, bookedSen: 336_500, movableSen: 336_500, keepSen: 0 },
  { docNo: '2990-SO-2608-028', customer: 'Yap Kah Heng', status: 'CANCELLED', cancelledOn: '2026-08-20', remainingSen: 143_300, bookedSen: 143_300, movableSen: 143_300, keepSen: 0 },
];
const CATALOG = [{ value: 'Cash', label: 'Cash' }, { value: 'Merchant', label: 'Merchant' }];

describe('the method option and the body', () => {
  it('joins the picker only when offered, once, after the catalog', () => {
    expect(withConvertOption(CATALOG, false)).toEqual(CATALOG);
    const offered = withConvertOption(CATALOG, true);
    expect(offered.map((o) => o.value)).toEqual(['Cash', 'Merchant', CONVERT_LABEL]);
    expect(withConvertOption(offered, true)).toHaveLength(3);
  });

  it('a converted row posts its source and amount and nothing else; sen becomes the box\'s RM string', () => {
    expect(convertedBody('2990-SO-2607-024', 336_500)).toEqual({ method: 'converted', convertedFromDocNo: '2990-SO-2607-024', amountSen: 336_500 });
    expect(convertedBody('', 100)).toEqual({ method: 'converted', convertedFromDocNo: null, amountSen: 100 });
    expect(rmInput(143_300)).toBe('1433.00');
    expect(rmInput(5)).toBe('0.05');
  });
});

describe('ConvertSourceField', () => {
  it('lists each cancelled order with what is left, hands back the pick and its remaining, keeps a stored value the list lost', () => {
    const onChange = vi.fn();
    render(<ConvertSourceField sources={SOURCES} into={null} value="" onChange={onChange} />);
    const sel = screen.getByLabelText('Cancelled order') as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => o.textContent)).toEqual(['— Order the money comes from —', '2990-SO-2607-024 · RM 3,365.00 left', '2990-SO-2608-028 · RM 1,433.00 left']);
    fireEvent.change(sel, { target: { value: '2990-SO-2608-028' } });
    expect(onChange).toHaveBeenCalledWith('2990-SO-2608-028', 143_300);
    cleanup();
    render(<ConvertSourceField sources={SOURCES} into={null} value="2990-SO-2605-001" onChange={onChange} />);
    const kept = screen.getByLabelText('Cancelled order') as HTMLSelectElement;
    expect(kept.value).toBe('2990-SO-2605-001');
    expect(kept.options).toHaveLength(4);
  });

  /* Any customer's order, by number (owner 2026-09-16: 可能多张、不同顾客): the
     server's own money answer decides; the order joins the list and is picked. */
  it('another order by number joins the list and is picked for what it may give; a refused one says why', async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path === '/mfg-sales-orders/2990-SO-2609-060/money') return { money: { docNo: '2990-SO-2609-060', status: 'CONFIRMED', cancelled: false, customer: { name: 'Lim Ah Lian' }, bookedSen: 100_000, remainingSen: 100_000, totalSen: 150_000, keepFraction: 0.5, keepSen: 75_000, movableSen: 25_000, reason: null }, others: [] };
      if (path === '/mfg-sales-orders/2990-SO-0000-000/money') { const e = Object.assign(new Error('2990-SO-0000-000 is not a Sales Order of this company.'), { status: 404 }); throw e; }
      throw new Error('unexpected ' + path);
    });
    const onChange = vi.fn();
    render(<ConvertSourceField sources={SOURCES} into={null} value="" onChange={onChange} />);
    fireEvent.change(screen.getByLabelText('Another order'), { target: { value: '2990-SO-2609-060' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('2990-SO-2609-060', 25_000));
    const sel = screen.getByLabelText('Cancelled order') as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => o.textContent)).toContain('2990-SO-2609-060 · RM 250.00 can move');
    fireEvent.change(screen.getByLabelText('Another order'), { target: { value: '2990-SO-0000-000' } });
    fireEvent.keyDown(screen.getByLabelText('Another order'), { key: 'Enter' });
    await waitFor(() => expect(screen.getByText('2990-SO-0000-000 is not a Sales Order of this company.')).toBeTruthy());
    expect(sel.options).toHaveLength(4);
  });

  it('typing drops down the orders with money to move (owner 2026-12-08); Enter takes the first, and the order the money goes to is never offered', async () => {
    fetchMock.mockImplementation(async (path: string) => {
      if (path === '/mfg-sales-orders/convert-search?q=test') {
        return { sources: [
          { docNo: '2990-SO-2609-050', customer: 'Test Customer', status: 'CONFIRMED', cancelledOn: null, remainingSen: 10_000, bookedSen: 10_000, movableSen: 5_000, keepSen: 5_000 },
          { docNo: '2990-SO-2609-061', customer: 'Test Customer', status: 'CANCELLED', cancelledOn: '2026-09-20', remainingSen: 80_000, bookedSen: 80_000, movableSen: 80_000, keepSen: 0 },
        ] };
      }
      throw new Error('unexpected ' + path);
    });
    const onChange = vi.fn();
    render(<ConvertSourceField sources={SOURCES} into="2990-SO-2609-050" value="" onChange={onChange} />);
    const box = screen.getByLabelText('Another order');
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: 'test' } });
    expect((await screen.findByRole('option', { name: /2990-SO-2609-061/ })).textContent).toContain('RM 800.00 left');
    expect(screen.queryByRole('option', { name: /2990-SO-2609-050/ })).toBeNull();
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onChange).toHaveBeenCalledWith('2990-SO-2609-061', 80_000);
    const sel = screen.getByLabelText('Cancelled order') as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => o.textContent)).toContain('2990-SO-2609-061 · RM 800.00 left');
  });
});

describe('useMobileConvertSources', () => {
  it('a saved order asks by its number; the New SO screen asks by phone once six digits are typed', () => {
    useConvertSources.mockReturnValue({ data: { sources: [SOURCES[0]] } });
    useOrdersWithMoney.mockReturnValue({ data: { orders: SOURCES, totalRemainingSen: 479_800 } });
    const saved = renderHook(() => useMobileConvertSources({ docNo: '2990-SO-2609-050' }));
    expect(saved.result.current).toEqual([SOURCES[0]]);
    expect(useConvertSources).toHaveBeenLastCalledWith('2990-SO-2609-050');
    expect(useOrdersWithMoney).toHaveBeenLastCalledWith(null, false);

    const short = renderHook(() => useMobileConvertSources({ phone: '0123' }));
    expect(useOrdersWithMoney).toHaveBeenLastCalledWith('0123', false);
    expect(short.result.current).toEqual(SOURCES);

    renderHook(() => useMobileConvertSources({ phone: ' 0123456789 ' }));
    expect(useOrdersWithMoney).toHaveBeenLastCalledWith('0123456789', true);
    expect(useConvertSources).toHaveBeenLastCalledWith(null);
  });
});
