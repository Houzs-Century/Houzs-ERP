/* The Collection tab (owner 2026-09-12, docs/bugs/0825): two views over the
   orders of a period — deposit against order value per salesman with the
   under-threshold count, and the balance collected on the delivered ones. A
   salesman opens to the orders; "only below" narrows to the orders under the
   line. In the owner's Claude Design (batch 6 step 13): the shared range as
   the SO date, the threshold 10%–90% or Other…, the tiles of the view, the
   grid, an order opening its sales order, Excel / PDF / Print as shown and the
   CSV under ⋯. In the deposit view (owner 2026-12-04: 点开 sales person 看到他们用什么方式
   收钱，然后点开那个方式才看到订单; 也要能看到 charges) a salesman opens to the methods,
   a method to its orders, with the charges and the card payments not matched yet.
   The server half is backend/tests/collectionReport.test.ts and
   backend/tests/collectionDepositMethods.test.ts. */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { CollectionReport, DepositMethodRow } from '../../vendor/scm/lib/collection-report-queries';


const order = (docNo: string, over: Partial<CollectionReport['rows'][number]['sos'][number]> = {}) => ({
  docNo, soDate: '2026-07-02', status: 'CONFIRMED', customer: 'Ah Meng',
  totalSen: 500000, depositSen: 200000, balancePaidSen: 0, collectedSen: 200000, outstandingSen: 300000,
  depositPct: 40, balanceDueSen: 300000, balancePct: 0, delivered: false, belowThreshold: true, invoiceNumber: null, billedSen: 500000, ...over,
});
const method = (label: string, key: string, over: Partial<DepositMethodRow>): DepositMethodRow => ({
  method: key, label, orders: 1, totalSen: 0, depositSen: 0, depositPct: 0, belowCount: 0,
  chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0, sos: [], ...over,
});
const part = (docNo: string, over: Partial<DepositMethodRow['sos'][number]>): DepositMethodRow['sos'][number] => ({
  docNo, depositSen: 0, depositPct: 0, chargeSen: 0, chargePct: 0, notMatched: 0, how: '', alsoBy: [], ...over,
});
const report: CollectionReport = {
  from: '2026-07-01', to: '2026-07-31', thresholdPct: 50,
  rows: [
    {
      salespersonId: 'A', salesperson: 'Scarlett Chong Kar Yin', orders: 2, totalSen: 800000, depositSen: 350000, depositPct: 43.8, belowCount: 1,
      delivered: { orders: 1, totalSen: 300000, billedSen: 300000, depositSen: 150000, balanceDueSen: 150000, balancePaidSen: 100000, balancePct: 66.7, outstandingSen: 50000 },
      chargeSen: 1800, chargePct: 0.51, notMatched: 1, notMatchedSen: 150000,
      methods: [
        method('Merchant', 'merchant', { totalSen: 500000, depositSen: 150000, depositPct: 30, belowCount: 1, chargeSen: 1800, chargePct: 1.2,
          sos: [part('SO-1', { depositSen: 150000, depositPct: 30, chargeSen: 1800, chargePct: 1.2, how: 'GHL', alsoBy: ['Cash'] })] }),
        method('Installment', 'installment', { totalSen: 300000, depositSen: 150000, depositPct: 50, notMatched: 1, notMatchedSen: 150000,
          sos: [part('SO-2', { depositSen: 150000, depositPct: 50, chargeSen: null, chargePct: null, notMatched: 1, how: 'GHL · 12 months' })] }),
        method('Cash', 'cash', { totalSen: 500000, depositSen: 50000, depositPct: 10, belowCount: 1,
          sos: [part('SO-1', { depositSen: 50000, depositPct: 10, alsoBy: ['Merchant'] })] }),
      ],
      sos: [
        order('SO-1'),
        order('SO-2', { status: 'DELIVERED', totalSen: 300000, billedSen: 300000, invoiceNumber: '2990-SI-2607-004', depositSen: 150000, balancePaidSen: 100000, collectedSen: 250000, outstandingSen: 50000, depositPct: 50, balanceDueSen: 150000, balancePct: 66.7, delivered: true, belowThreshold: false }),
      ],
    },
    {
      salespersonId: 'B', salesperson: 'Kah Wai', orders: 1, totalSen: 200000, depositSen: 200000, depositPct: 100, belowCount: 0,
      delivered: { orders: 1, totalSen: 200000, billedSen: 200000, depositSen: 200000, balanceDueSen: 0, balancePaidSen: 0, balancePct: 0, outstandingSen: 0 },
      chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0,
      methods: [
        method('Bank transfer', 'transfer', { totalSen: 200000, depositSen: 200000, depositPct: 100, sos: [part('SO-4', { depositSen: 200000, depositPct: 100, how: 'DuitNow' })] }),
      ],
      sos: [order('SO-4', { status: 'DELIVERED', totalSen: 200000, billedSen: 200000, depositSen: 200000, collectedSen: 200000, outstandingSen: 0, depositPct: 100, balanceDueSen: 0, delivered: true, belowThreshold: false })],
    },
  ],
  totals: {
    salespersonId: null, salesperson: 'Total', orders: 3, totalSen: 1000000, depositSen: 550000, depositPct: 55, belowCount: 1,
    delivered: { orders: 2, totalSen: 500000, billedSen: 500000, depositSen: 350000, balanceDueSen: 150000, balancePaidSen: 100000, balancePct: 66.7, outstandingSen: 50000 },
    chargeSen: 1800, chargePct: 0.33, notMatched: 1, notMatchedSen: 150000, methods: [],
    sos: [],
  },
};
const lastPath = { value: '' };

vi.mock('../../vendor/scm/lib/collection-report-queries', async (importOriginal) => ({
  ...(await importOriginal() as object),
  useCollectionReport: (from: string, to: string, threshold: number, salesperson: string | null) => {
    lastPath.value = `${from}|${to}|${threshold}|${salesperson ?? ''}`;
    return { data: report, isLoading: false, isError: false };
  },
}));
const xlsx = vi.fn(async (..._a: unknown[]) => {});
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));

const { CollectionTab, collectionCsv, collectionSheet, collectionTiles } = await import('./CollectionReport');

const draw = () => render(
  <MemoryRouter initialEntries={['/scm/accounting?tab=collection&from=2026-07-01&to=2026-07-31']}><CollectionTab /></MemoryRouter>,
);
const grid = () => within(screen.getByRole('table', { name: /^Collection · / }));
const rowOf = (re: RegExp) => grid().getAllByRole('row').find((r) => re.test(r.textContent))!;

beforeEach(() => { xlsx.mockClear(); });

describe('the Collection tab', () => {
  test('opens on the deposit view, the range as the SO date: a salesman a line, the under-threshold count in red, totals below', () => {
    draw();
    expect(lastPath.value).toBe('2026-07-01|2026-07-31|50|');
    const scarlett = rowOf(/^Scarlett Chong Kar Yin/);
    expect(within(scarlett).getByText('8,000.00')).toBeTruthy();
    expect(within(scarlett).getByText('3,500.00')).toBeTruthy();
    expect(within(scarlett).getByText('43.8%')).toBeTruthy();
    expect(grid().getByText('Below 50%')).toBeTruthy();
    expect(within(scarlett).getByText('18.00')).toBeTruthy();
    expect(within(scarlett).getByText('0.51%')).toBeTruthy();
    expect(within(scarlett).getAllByText('1')).toHaveLength(2);
    expect(within(rowOf(/^Kah Wai/)).getByText('0.00%')).toBeTruthy();
    const total = rowOf(/^Total · 2 salesmen/);
    expect(within(total).getByText('10,000.00')).toBeTruthy();
    expect(within(total).getByText('55.0%')).toBeTruthy();
    expect(within(total).getByText('0.33%')).toBeTruthy();
    const tiles = screen.getByRole('group', { name: 'Collection figures' });
    expect(tiles.textContent).toContain('Orders3Opened 2026/07/01 – 2026/07/31');
    expect(tiles.textContent).toContain('Deposit collected5,500.0055.0% of order value');
    expect(tiles.textContent).toContain('Below 50%1orders under the line');
  });

  test('a salesman opens to the methods, a method to its orders — each opening its sales order — and "only below" keeps the ones under the line', () => {
    draw();
    fireEvent.click(screen.getByLabelText('Show the methods of Scarlett Chong Kar Yin'));
    expect(grid().getAllByRole('row').flatMap((r) => r.getAttribute('data-method') ?? [])).toEqual(['merchant', 'installment', 'cash']);
    expect(screen.queryByText('SO-1')).toBeNull();
    const merchant = rowOf(/^Merchant/);
    expect(within(merchant).getByText('1.20%')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show the Merchant orders of Scarlett Chong Kar Yin'));
    expect(screen.getByText('SO-1').getAttribute('href')).toBe('/scm/sales-orders/SO-1');
    expect(rowOf(/^SO-1/).textContent).toContain('GHL · Ah Meng · 2026/07/02 · confirmed · also Cash');
    expect(within(rowOf(/^SO-1/)).getByText('18.00')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show the Installment orders of Scarlett Chong Kar Yin'));
    const so2 = rowOf(/^SO-2/);
    expect(within(so2).getByText('not matched')).toBeTruthy();
    expect(so2.textContent).toContain('GHL · 12 months');
    fireEvent.click(screen.getByRole('button', { name: 'Only below 50%' }));
    expect(screen.getByText('SO-1')).toBeTruthy();
    expect(screen.queryByText('SO-2')).toBeNull();
    expect(screen.queryByLabelText(/the Installment orders of/)).toBeNull();
    fireEvent.click(screen.getByLabelText('Show the methods of Kah Wai'));
    expect(screen.getByText('No order under the line.')).toBeTruthy();
  });

  test('the balance view reads the delivered orders: due, paid, %, outstanding', () => {
    draw();
    fireEvent.click(screen.getByRole('button', { name: 'Balance' }));
    expect(grid().getByText('Balance due')).toBeTruthy();
    const scarlett = rowOf(/^Scarlett Chong Kar Yin/);
    expect(within(scarlett).getAllByText('1,500.00')).toHaveLength(2);
    expect(within(scarlett).getByText('1,000.00')).toBeTruthy();
    expect(within(scarlett).getByText('66.7%')).toBeTruthy();
    expect(within(scarlett).getByText('500.00')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('Show the orders of Scarlett Chong Kar Yin'));
    expect(screen.getByText('SO-2')).toBeTruthy();
    expect(screen.getByText(/2990-SI-2607-004/)).toBeTruthy();
    expect(screen.queryByText('SO-1')).toBeNull();
    const tiles = collectionTiles(report, 'balance', 'July');
    expect(tiles.map((t) => [t.label, t.value, t.sub])).toEqual([
      ['Delivered orders', '2', 'Delivered or invoiced'],
      ['Invoiced value', '5,000.00', 'Against the final invoice'],
      ['Balance paid', '1,000.00', '66.7% of 1,500.00 due'],
      ['Outstanding', '500.00', 'Balance still to come in'],
    ]);
  });

  test('the threshold — a choice or Other… — travels to the server; the CSV writes the open view', () => {
    draw();
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '60' } });
    expect(lastPath.value).toMatch(/\|60\|$/);
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: 'other' } });
    fireEvent.change(screen.getByLabelText('Deposit threshold percent'), { target: { value: '35' } });
    expect(lastPath.value).toMatch(/\|35\|$/);
    const csv = collectionCsv(report, 'deposit', true);
    expect(csv.split('\n')[0]).toBe('"Salesman","Orders","Order value","Deposit","Deposit %","Below 50%","Charges","Charge %","Not matched"');
    expect(csv).toContain('"Scarlett Chong Kar Yin","2","8,000.00","3,500.00","43.8%","1","18.00","0.51%","1"');
    expect(csv).toContain('"Scarlett Chong Kar Yin","Merchant","1","5,000.00","1,500.00","30.0%","1","18.00","1.20%","0"');
    expect(csv).not.toContain('"Scarlett Chong Kar Yin","Installment"');
    expect(csv).toContain('"Scarlett Chong Kar Yin","Merchant","GHL","SO-1","Ah Meng","2026-07-02","CONFIRMED","5,000.00","1,500.00","30.0%","18.00","1.20%","","Cash","3,000.00"');
    expect(csv).toContain('"SO-1"');
    expect(csv).not.toContain('"SO-2"');
    expect(collectionCsv(report, 'deposit', false)).toContain('"Scarlett Chong Kar Yin","Installment","GHL · 12 months","SO-2"');
    const balance = collectionCsv(report, 'balance', false);
    expect(balance).toContain('"Balance due"');
    expect(balance).toContain('"SO-2"');
    expect(balance).not.toContain('"SO-1"');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menuitem', { name: 'CSV' })).toBeTruthy();
  });

  test('Excel draws the view as shown — the opened salesman\'s methods, and the opened method\'s orders, included', async () => {
    draw();
    fireEvent.click(screen.getByLabelText('Show the methods of Kah Wai'));
    fireEvent.click(screen.getByLabelText('Show the Bank transfer orders of Kah Wai'));
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalledTimes(1));
    const [sheet, file] = xlsx.mock.calls[0]! as [{ title: string; tables: Array<{ columns: Array<{ label: string }>; rows: Array<{ label: string; depth: number }> }> }, string];
    expect(file).toBe('collection-deposit-2026-07-01-2026-07-31.xlsx');
    expect(sheet.title).toBe('Collection · Deposit');
    expect(sheet.tables[0]!.columns.map((c) => c.label)).toEqual(['Orders', 'Order value', 'Deposit', 'Deposit %', 'Below 50%', 'Charges', 'Charge %', 'Not matched']);
    expect(sheet.tables[0]!.rows.map((r) => [r.label.split(' · ')[0], r.depth])).toEqual([
      ['Scarlett Chong Kar Yin', 0], ['Kah Wai', 0], ['Bank transfer', 1], ['SO-4', 2], ['Total', 0],
    ]);
  });

  test('the orders with no deposit yet are their own line, with no charge to show', () => {
    const none = { method: 'none', label: 'No deposit yet', orders: 1, totalSen: 100000, depositSen: 0, depositPct: 0, belowCount: 1,
      chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0, sos: [part('SO-9', { chargeSen: null, chargePct: null })] };
    const kahWai = { ...report.rows[1]!, methods: [...report.rows[1]!.methods, none], sos: [...report.rows[1]!.sos, order('SO-9', { totalSen: 100000, depositSen: 0, depositPct: 0 })] };
    const sheet = collectionSheet({ ...report, rows: [kahWai] }, 'deposit', false, new Set(['B']), new Set(['B|none']), 'July');
    expect(sheet.tables[0]!.rows.map((r) => [r.label.split(' · ')[0], ...r.cells])).toEqual([
      ['Kah Wai', '1', 200000, 200000, 100, '0', 0, 0, null],
      ['Bank transfer', '1', 200000, 200000, 100, '0', 0, 0, null],
      ['No deposit yet', '1', 100000, 0, 0, '1', null, null, null],
      ['SO-9', null, 100000, 0, 0, 'below', null, null, null],
      ['Total', '3', 1000000, 550000, 55, '1', 1800, 0.33, '1'],
    ]);
  });
});
