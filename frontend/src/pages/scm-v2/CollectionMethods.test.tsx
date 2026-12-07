/* The Collection & merchant tab's By salesman view, once Methods & charges (owner 2026-12-04: merchant charge 和
   collection combine — 这个人收了多少钱、多少 percent、用什么方式收; 按收钱日期).
   Pinned: the By salesman view reads the money in by the day paid; a salesman a line
   with payments, money in, online, card, cash, charges, charge % and the card
   payments not matched yet; the total and the tiles; a salesman opens to the
   payments, each opening its sales order, a not-matched one and a cancelled
   order's one said so; the Salesman pick travels to the server; the CSV and
   Excel carry the view. The server half is backend/tests/collectionMethods.test.ts. */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { MethodPayment, MethodReport, MethodRow } from '../../vendor/scm/lib/collection-report-queries';

const pay = (id: string, docNo: string, paidOn: string, channel: MethodPayment['channel'], how: string, amountSen: number, chargeSen: number | null, orderCancelled = false): MethodPayment =>
  ({ id, docNo, paidOn, channel, how, amountSen, chargeSen, orderCancelled });
const seller = (over: Partial<MethodRow>): MethodRow => ({
  salespersonId: null, salesperson: '', payments: 0, collectedSen: 0, onlineSen: 0, cardSen: 0, cashSen: 0,
  chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0, list: [], ...over,
});
const methods: MethodReport = {
  from: '2026-11-01', to: '2026-11-30',
  rows: [
    seller({
      salespersonId: 'A', salesperson: 'Ann Tan', payments: 3, collectedSen: 550_000, onlineSen: 200_000, cardSen: 300_000, cashSen: 50_000, chargeSen: 3_000, chargePct: 0.55,
      list: [
        pay('p1', 'SO-1', '2026-11-03', 'cash', 'Cash', 50_000, 0),
        pay('p2', 'SO-1', '2026-11-05', 'online', 'Online · DuitNow', 200_000, 0),
        pay('p3', 'SO-1', '2026-11-07', 'card', 'Card · MBB', 300_000, 3_000),
      ],
    }),
    seller({
      salespersonId: 'B', salesperson: 'Ben Lim', payments: 2, collectedSen: 180_000, cardSen: 180_000, chargeSen: 2_000, chargePct: 1.11, notMatched: 1, notMatchedSen: 80_000,
      list: [
        pay('p4', 'SO-2', '2026-11-08', 'card', 'Instalment · PBB · 12 months', 100_000, 2_000),
        pay('p5', 'SO-2', '2026-11-09', 'card', 'Card · AEON', 80_000, null),
      ],
    }),
    seller({ salesperson: 'Walk-in desk', payments: 1, collectedSen: 10_000, cashSen: 10_000, list: [pay('p7', 'SO-3', '2026-11-11', 'cash', 'Cash', 10_000, 0, true)] }),
  ],
  totals: seller({
    salesperson: 'Total', payments: 6, collectedSen: 740_000, onlineSen: 200_000, cardSen: 480_000, cashSen: 60_000, chargeSen: 5_000, chargePct: 0.68, notMatched: 1, notMatchedSen: 80_000,
  }),
};
const lastMethods = { value: '' };

vi.mock('../../vendor/scm/lib/collection-report-queries', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useCollectionReport: () => ({ data: undefined, isLoading: false, isError: false }),
  useCollectionMethods: (from: string, to: string, salesperson: string | null) => {
    lastMethods.value = `${from}|${to}|${salesperson ?? ''}`;
    return { data: methods, isLoading: false, isError: false };
  },
}));
const xlsx = vi.fn(async (..._a: unknown[]) => {});
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));

const { CollectionTab } = await import('./CollectionReport');
const { methodTiles, methodsCsv } = await import('./CollectionMethods');

const draw = () => {
  render(<MemoryRouter initialEntries={['/scm/accounting?tab=collection&from=2026-11-01&to=2026-11-30']}><CollectionTab /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: 'By salesman' }));
};
const grid = () => within(screen.getByRole('table', { name: 'Collection & merchant · By salesman' }));
const rowOf = (re: RegExp) => grid().getAllByRole('row').find((r) => re.test(r.textContent))!;
const paymentRow = (id: string) => document.querySelector<HTMLElement>(`[data-payment="${id}"]`)!;

beforeEach(() => { xlsx.mockClear(); });

describe('the Collection & merchant tab, By salesman', () => {
  test('the By salesman view reads the money in by the day paid: a salesman a line by method, charges and %, the total and the tiles', () => {
    draw();
    expect(lastMethods.value).toBe('2026-11-01|2026-11-30|');
    const ann = rowOf(/^Ann Tan/);
    for (const text of ['5,500.00', '2,000.00', '3,000.00', '500.00', '30.00', '0.55%']) expect(within(ann).getByText(text)).toBeTruthy();
    const ben = rowOf(/^Ben Lim/);
    expect(within(ben).getByText('1.11%')).toBeTruthy();
    expect(within(ben).getByText('1').closest('[role="cell"]')!.className).toMatch(/under/);
    const total = rowOf(/^Total · 3 salesmen/);
    for (const text of ['7,400.00', '4,800.00', '50.00', '0.68%']) expect(within(total).getByText(text)).toBeTruthy();
    const tiles = screen.getByRole('group', { name: 'Collection figures' });
    expect(tiles.textContent).toContain('Money in7,400.006 payments · by payment date');
    expect(tiles.textContent).toContain('Online2,000.0027.0% of money in');
    expect(tiles.textContent).toContain('Card4,800.0064.9% of money in');
    expect(tiles.textContent).toContain('Charges50.000.68% of money in');
    expect(tiles.textContent).toContain('Not matched1card payments · 800.00');
  });

  test('a salesman opens to the payments: date, sales order, how, the charge and its %; one not matched and a cancelled order\'s one say so', () => {
    draw();
    fireEvent.click(screen.getByLabelText('Show the payments of Ben Lim'));
    const p4 = paymentRow('p4');
    expect(p4.textContent).toContain('2026/11/08 · SO-2 · Instalment · PBB · 12 months');
    expect(within(p4).getByText('SO-2').getAttribute('href')).toBe('/scm/sales-orders/SO-2');
    expect(within(p4).getAllByText('1,000.00')).toHaveLength(2);
    expect(within(p4).getByText('20.00')).toBeTruthy();
    expect(within(p4).getByText('2.00%')).toBeTruthy();
    expect(within(paymentRow('p5')).getByText('not matched')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show the payments of Walk-in desk'));
    expect(paymentRow('p7').textContent).toContain('cancelled order');
    expect(paymentRow('p1')).toBeNull();
  });

  test('the Salesman pick travels to the server; the CSV writes a line per salesman, then a line per payment', () => {
    draw();
    fireEvent.change(screen.getByLabelText('Salesman'), { target: { value: 'B' } });
    expect(lastMethods.value).toBe('2026-11-01|2026-11-30|B');
    const csv = methodsCsv(methods);
    expect(csv.split('\n')[0]).toBe('"Salesman","Payments","Money in","Online","Card","Cash","Charges","Charge %","Not matched"');
    expect(csv).toContain('"Ben Lim","2","1,800.00","0.00","1,800.00","0.00","20.00","1.11%","1"');
    expect(csv).toContain('"Total","6","7,400.00","2,000.00","4,800.00","600.00","50.00","0.68%","1"');
    expect(csv).toContain('"Ben Lim","2026-11-09","SO-2","Card · AEON","800.00","card","","not matched"');
    expect(csv).toContain('"Walk-in desk","2026-11-11","SO-3","Cash","100.00","cash","0.00","cancelled order"');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menuitem', { name: 'CSV' })).toBeTruthy();
  });

  test('Excel draws the view as shown, the opened salesman\'s payments included', async () => {
    draw();
    fireEvent.click(screen.getByLabelText('Show the payments of Ann Tan'));
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalledTimes(1));
    const [sheet, file] = xlsx.mock.calls[0]! as [{ title: string; tables: Array<{ columns: Array<{ label: string }>; rows: Array<{ label: string }> }> }, string];
    expect(file).toBe('collection-methods-2026-11-01-2026-11-30.xlsx');
    expect(sheet.title).toBe('Collection & merchant · By salesman');
    expect(sheet.tables[0]!.columns.map((c) => c.label)).toEqual(['Payments', 'Money in', 'Online', 'Card', 'Cash', 'Charges', 'Charge %', 'Not matched']);
    expect(sheet.tables[0]!.rows.map((r) => r.label)).toEqual([
      'Ann Tan', '2026/11/03 · SO-1 · Cash', '2026/11/05 · SO-1 · Online · DuitNow', '2026/11/07 · SO-1 · Card · MBB', 'Ben Lim', 'Walk-in desk', 'Total · 3 salesmen',
    ]);
  });

  test('every card payment matched: the Not matched tile is calm', () => {
    const calm = { ...methods, totals: { ...methods.totals, notMatched: 0, notMatchedSen: 0 } };
    expect(methodTiles(calm).find((t) => t.key === 'unmatched')).toMatchObject({ value: '0', sub: 'card payments all matched', tone: 'plain' });
  });
});
