/* Order costs (owner 2026-12-16: 「我也要可以by订单手动自己放cost，然后就会replace product maintainence 的percentage」).
   Pinned: it opens on every order of the products that cost a %, whatever dates another report was left on; a cost
   typed is saved on Enter or on leaving the box and reads Typed; emptying it, or Back to 55%, puts the line on the %
   again; nothing is sent when nothing changed; a refused save puts the saved cost back and says why; a box whose row
   goes away while typing is saved; the total follows; Excel draws the list as shown. */

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { OrderCostRow, OrderCostsData } from '../../vendor/scm/lib/order-costs-queries';

const fetched = vi.fn();
vi.mock('../../vendor/scm/lib/authed-fetch', () => ({ authedFetch: (...a: unknown[]) => fetched(...a) }));
const notify = vi.fn();
vi.mock('../../vendor/scm/lib/dialog-service', () => ({ serviceNotify: (o: unknown) => notify(o) }));
const xlsx = vi.fn(async (..._a: unknown[]) => {});
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));
vi.mock('../../vendor/scm/lib/report-sheet-pdf', () => ({ generateReportPdf: vi.fn() }));

import { OrderCostsTab } from './OrderCosts';
import { costToSave, isCostText, orderCostsSheet, poPriceText, sourceText } from './order-costs-view';
import { ShellContext } from './reports/reportParts';
import { SO_AUDIT_LABELS } from './so-audit-labels';

const row = (over: Partial<OrderCostRow> & { docNo: string }): OrderCostRow => ({
  itemId: `id-${over.docNo}`, soDate: '2026-11-13', itemCode: 'DT-TOP', name: 'DINING TOP', remark: null, qty: 1,
  sellingSen: 400_000, costSen: 220_000, pctBp: 5500, source: 'pct', po: null, ...over,
});
const PO = (over: Partial<NonNullable<OrderCostRow['po']>> = {}) => ({ priceSen: 198_000, currency: 'MYR', numbers: ['PO-1'], ...over });

let data: OrderCostsData;
let saves: Array<{ path: string; costSen: number | null }>;
let answer: (itemId: string, costSen: number | null) => Promise<unknown>;

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  notify.mockClear();
  xlsx.mockClear();
  fetched.mockReset();
  saves = [];
  data = {
    products: [{ code: 'DT-TOP', name: 'DINING TOP', pctBp: 5500 }],
    rows: [
      row({ docNo: 'SO-C', soDate: '2026-12-07', remark: 'ROUND 5FT', po: PO() }),
      row({ docNo: 'SO-B', costSen: 198_000, source: 'typed', po: PO({ numbers: ['PO-3', 'PO-2'] }) }),
      row({ docNo: 'SO-A', soDate: '2026-11-04', po: PO({ priceSen: 0 }) }),
    ],
  };
  answer = async (itemId, costSen) => {
    const saved = { costSen: costSen ?? 220_000, pctBp: 5500, source: costSen === null ? 'pct' as const : 'typed' as const };
    data = { ...data, rows: data.rows.map((r) => (r.itemId === itemId ? { ...r, ...saved } : r)) };
    return { ok: true, itemId, ...saved };
  };
  fetched.mockImplementation((path: string, init?: { method?: string; body?: string }) => {
    if (init?.method !== 'PUT') return Promise.resolve(data);
    const { costSen } = JSON.parse(init.body ?? '{}') as { costSen: number | null };
    saves.push({ path, costSen });
    return answer(path.split('/').at(-1)!, costSen);
  });
});

const draw = async (search = '') => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const shown = render(
    <MemoryRouter initialEntries={[`/scm/accounting?tab=ordercosts${search}`]}>
      <QueryClientProvider client={qc}>
        <ShellContext.Provider value={null}><OrderCostsTab /></ShellContext.Provider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await waitFor(() => expect(fetched).toHaveBeenCalled());
  return shown;
};
const box = async (docNo: string) => await screen.findByLabelText<HTMLInputElement>(`Cost of ${docNo}`);
const rowOf = (docNo: string) => within(screen.getByLabelText(`Cost of ${docNo}`).closest('tr')!);
const type = (el: HTMLInputElement, value: string) => { act(() => el.focus()); fireEvent.change(el, { target: { value } }); };
const enter = (el: HTMLInputElement) => fireEvent.keyDown(el, { key: 'Enter' });
const table = () => within(within(screen.getByRole('region', { name: 'Order costs' })).getAllByRole('table')[0]!);

describe('the list', () => {
  test('every order, with its PO price, its cost, the % and where the cost comes from', async () => {
    await draw();
    expect((await box('SO-C')).value).toBe('2,200.00');
    expect(fetched.mock.calls[0]![0]).toBe('/accounting/order-costs?from=&to=');
    expect(table().getAllByRole('link').map((a) => a.textContent)).toEqual(['SO-C', 'SO-B', 'SO-A']);
    expect(rowOf('SO-C').getByText('ROUND 5FT')).toBeTruthy();
    expect(rowOf('SO-C').getByText('PO-1')).toBeTruthy();
    expect(rowOf('SO-C').getByText('Product 55%')).toBeTruthy();
    expect(rowOf('SO-C').getByText('55.0%')).toBeTruthy();
    expect(rowOf('SO-B').getByText('2 POs')).toBeTruthy();
    expect(rowOf('SO-B').getByText('Typed')).toBeTruthy();
    expect(rowOf('SO-B').getByText('49.5%')).toBeTruthy();
    expect(rowOf('SO-A').getByText('No price')).toBeTruthy();
    expect(table().getByText('12,000.00')).toBeTruthy();
    expect(table().getByText('6,380.00')).toBeTruthy();
    expect(table().getByText('53.2%')).toBeTruthy();
  });

  test('dates another report was left on are not used; dates in the address are', async () => {
    window.sessionStorage.setItem('fin-report-range', JSON.stringify({ from: '2025-01-01', to: '2025-12-31' }));
    const first = await draw();
    expect(fetched.mock.calls[0]![0]).toBe('/accounting/order-costs?from=&to=');
    first.unmount();
    fetched.mockClear();
    await draw('&from=2026-12-01&to=2026-12-31');
    expect(fetched.mock.calls[0]![0]).toBe('/accounting/order-costs?from=2026-12-01&to=2026-12-31');
  });

  test('no order in the dates, and no product on a %, each say so', async () => {
    data = { ...data, rows: [] };
    const first = await draw('&from=2026-12-01&to=2026-12-31');
    expect(await screen.findByText('No order of DINING TOP in these dates.')).toBeTruthy();
    first.unmount();
    data = { products: [], rows: [] };
    await draw();
    expect(await screen.findByText(/No product costs a % of its selling price/)).toBeTruthy();
  });
});

describe('typing a cost', () => {
  test('Enter saves it: the line reads Typed, and the % and the total follow', async () => {
    await draw();
    const b = await box('SO-C');
    type(b, '2,000.5');
    expect(rowOf('SO-C').getByText('50.0%')).toBeTruthy();
    enter(b);
    await waitFor(() => expect(saves).toEqual([{ path: '/accounting/order-costs/id-SO-C', costSen: 200_050 }]));
    expect(await rowOf('SO-C').findByText('Typed')).toBeTruthy();
    await waitFor(() => expect(b.value).toBe('2,000.50'));
    expect(table().getByText('6,180.50')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('SO-C: cost 2,000.50 saved');
  });

  test('Esc, the same figure, or an emptied box on the % sends nothing', async () => {
    await draw();
    const b = await box('SO-C');
    type(b, '9');
    fireEvent.keyDown(b, { key: 'Escape' });
    expect(b.value).toBe('2,200.00');
    fireEvent.blur(b);
    type(b, '2,200.00');
    enter(b);
    type(b, '');
    enter(b);
    expect(b.value).toBe('2,200.00');
    const typed = await box('SO-B');
    type(typed, '1980');
    enter(typed);
    expect(typed.value).toBe('1,980.00');
    expect(saves).toEqual([]);
  });

  test('emptying a typed cost, or Back to 55%, puts the line on the % again', async () => {
    await draw();
    const b = await box('SO-B');
    type(b, '');
    expect(b.placeholder).toBe('55%');
    enter(b);
    await waitFor(() => expect(saves).toEqual([{ path: '/accounting/order-costs/id-SO-B', costSen: null }]));
    expect(await rowOf('SO-B').findByText('Product 55%')).toBeTruthy();
    const c = await box('SO-C');
    type(c, '1500');
    enter(c);
    fireEvent.click(await rowOf('SO-C').findByRole('button', { name: 'Back to 55%' }));
    await waitFor(() => expect(saves.at(-1)).toEqual({ path: '/accounting/order-costs/id-SO-C', costSen: null }));
    expect(await rowOf('SO-C').findByText('Product 55%')).toBeTruthy();
  });

  test('a refused save puts the saved cost back and says why', async () => {
    answer = () => Promise.reject(new Error('SO-C does not add up from its lines, so the cost was not saved.'));
    await draw();
    const b = await box('SO-C');
    type(b, '1980');
    enter(b);
    await waitFor(() => expect(notify).toHaveBeenCalledWith({
      title: 'The cost of SO-C was not saved', body: 'SO-C does not add up from its lines, so the cost was not saved.', tone: 'error',
    }));
    await waitFor(() => expect(b.value).toBe('2,200.00'));
    expect(rowOf('SO-C').getByText('Product 55%')).toBeTruthy();
  });

  test('only an amount goes in', async () => {
    await draw();
    const b = await box('SO-C');
    for (const no of ['45%', 'abc', '1.234', '-5', '12345678']) {
      type(b, no);
      expect(b.value).toBe('2,200.00');
    }
  });

  test('the first box being saved leaves the next one, still typed in, alone', async () => {
    let finish = () => {};
    const save = answer;
    answer = (itemId, costSen) => new Promise<void>((r) => { finish = r; }).then(() => save(itemId, costSen));
    await draw();
    const first = await box('SO-C');
    type(first, '1980');
    const second = await box('SO-A');
    fireEvent.blur(first);
    type(second, '1000');
    expect(rowOf('SO-A').getByText('25.0%')).toBeTruthy();
    await waitFor(() => expect(saves).toHaveLength(1));
    await act(async () => { finish(); });
    expect(await rowOf('SO-C').findByText('Typed')).toBeTruthy();
    expect(second.value).toBe('1000');
    expect(rowOf('SO-A').getByText('25.0%')).toBeTruthy();
  });

  test('a row that goes away while typing is saved', async () => {
    const shown = await draw();
    type(await box('SO-C'), '1980');
    shown.unmount();
    await waitFor(() => expect(saves).toEqual([{ path: '/accounting/order-costs/id-SO-C', costSen: 198_000 }]));
  });
});

describe('its words and figures', () => {
  test('what leaving a box saves', () => {
    const onPct = row({ docNo: 'SO-X' });
    const typed = row({ docNo: 'SO-Y', source: 'typed', costSen: 198_000 });
    expect(isCostText('1,980.50')).toBe(true);
    expect(costToSave(onPct, '1980')).toBe(198_000);
    expect(costToSave(onPct, '0')).toBe(0);
    expect(costToSave(onPct, '2200')).toBe(220_000);
    expect(costToSave(onPct, '2,200.00')).toBeUndefined();
    expect(costToSave(onPct, '')).toBeUndefined();
    expect(costToSave(typed, '1980')).toBeUndefined();
    expect(costToSave(typed, ' ')).toBeNull();
    expect(costToSave(typed, '.')).toBeUndefined();
  });

  test('where a cost comes from, and the PO price', () => {
    expect(sourceText(row({ docNo: 'SO-X', pctBp: 5525 }))).toBe('Product 55.25%');
    expect(sourceText(row({ docNo: 'SO-X', source: 'fixed' }))).toBe('Fixed cost');
    expect(sourceText(row({ docNo: 'SO-X', source: 'fixed', costSen: 0 }))).toBe('No cost');
    expect([poPriceText(null), poPriceText(PO()), poPriceText(PO({ priceSen: 0 })), poPriceText(PO({ currency: 'RMB' }))])
      .toEqual(['—', '1,980.00', 'No price', 'RMB 1,980.00']);
  });

  test('Excel and PDF: the orders as listed, with their total', () => {
    const sheet = orderCostsSheet(data, 'Nov 2026 – Dec 2026');
    expect(sheet.subtitle).toBe('DINING TOP · product cost 55% · Nov 2026 – Dec 2026 · RM');
    expect(sheet.meta).toContainEqual({ label: 'Cost typed', value: '1 of 3' });
    const [t] = sheet.tables;
    expect(t!.rows.map((r) => [r.label, ...r.cells])).toEqual([
      ['SO-C', '2026/12/07', 'ROUND 5FT', 400_000, 198_000, 'PO-1', 220_000, expect.closeTo(55, 5), 'Product 55%'],
      ['SO-B', '2026/11/13', 'DINING TOP', 400_000, 198_000, 'PO-3 PO-2', 198_000, expect.closeTo(49.5, 5), 'Typed'],
      ['SO-A', '2026/11/04', 'DINING TOP', 400_000, 'No price', 'PO-1', 220_000, expect.closeTo(55, 5), 'Product 55%'],
      ['Total', '', '', 1_200_000, '', '', 638_000, expect.closeTo(53.17, 2), ''],
    ]);
  });

  test('the order\'s history names the cost, as money', () => {
    expect(SO_AUDIT_LABELS.fields.lineCostSen).toBe('Line cost');
    expect(SO_AUDIT_LABELS.moneyFields?.has('lineCostSen')).toBe(true);
  });
});
