/* The Collection & merchant tab (owner 2026-12-07: Collection balance = Cash flow
   settlement amount, Collection Deposit = Cash flow deposit; by the sales order's
   method, then the detail, several levels; Merchant charges moved in; then in one
   view by salesman, then the method, then the detail, seen first). Pinned: the tab
   opens on By salesman — a salesman opening to the methods, a method to its detail,
   the detail to the payments, Deposit and Balance side by side, each with the amount of
   the orders it came in on and its % of that (owner 2026-12-30: 要显示 sales amount, 根据
   订单的 amount) at every level, the money in no total greyed under its salesman; the Deposit and Balance views list the money by method
   — a method opening to its bank, the bank to its plan, the plan to its payments; a
   transfer to its type; cash straight to its payments — with charges, charge % and
   the card payments not matched yet; the totals are the Cash Flow's lines and the
   tiles say so; By salesman and Deposit mark the orders under the threshold and
   "only under" keeps them; the view is in the address, By bank is a view of the same
   tab; the CSV and Excel carry the view. The server half is
   backend/tests/collectionReport.test.ts. */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { CollectionLine, CollectionNode, CollectionReport } from '../../vendor/scm/lib/collection-report-queries';
import type { ReportSheet } from '../../vendor/scm/lib/report-sheet';

const line = (id: string, docNo: string, amountSen: number, over: Partial<CollectionLine> = {}): CollectionLine => ({
  id, docNo, paidOn: '2026-07-02', salesperson: 'Seller One', customer: 'Customer A', kind: 'deposit', amountSen,
  chargeSen: 0, chargePct: null, note: '', orderPaidPct: 60, under: false, salesSen: null, salesPct: null, ...over,
});
const node = (key: string, label: string, over: Partial<CollectionNode>): CollectionNode => ({
  key, label, outside: false, payments: 0, depositSen: 0, balanceSen: 0, amountSen: 0, chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0,
  under: 0, depositSalesSen: 0, depositPct: null, balanceSalesSen: 0, balancePct: null, children: [], lines: [], ...over,
});
const deposits = (depositSen: number, depositSalesSen: number, depositPct: number) => ({ depositSen, depositSalesSen, depositPct });
const balances = (balanceSen: number, balanceSalesSen: number, balancePct: number) => ({ balanceSen, balanceSalesSen, balancePct });

const report: CollectionReport = {
  from: '2026-07-01', to: '2026-07-31', thresholdPct: 50,
  salespeople: [{ id: 'A', name: 'Seller One' }, { id: 'B', name: 'Seller Two' }],
  bySalesman: {
    groups: [
      node('seller:A', 'Seller One', {
        payments: 3, ...deposits(190_000, 400_000, 47.5), ...balances(150_000, 300_000, 50), amountSen: 340_000, chargeSen: 2_400, chargePct: 0.71,
        children: [
          node('merchant', 'Merchant', {
            payments: 1, ...deposits(200_000, 400_000, 50), amountSen: 200_000, chargeSen: 2_400, chargePct: 1.2,
            children: [node('bank:aeon|plan:12', 'AEON · 12 months', {
              payments: 1, ...deposits(200_000, 400_000, 50), amountSen: 200_000, chargeSen: 2_400, chargePct: 1.2,
              lines: [line('p1', 'SO-1', 200_000, { chargeSen: 2_400, chargePct: 1.2, salesSen: 400_000, salesPct: 50 })],
            })],
          }),
          node('transfer', 'Bank transfer / DuitNow', {
            payments: 1, ...balances(150_000, 300_000, 50), amountSen: 150_000,
            children: [node('type:bank transfer', 'Bank Transfer', {
              payments: 1, ...balances(150_000, 300_000, 50), amountSen: 150_000,
              lines: [line('p10', 'SO-10', 150_000, { kind: 'balance', orderPaidPct: null, salesSen: 300_000, salesPct: 50, note: 'part moved to SO-11' })],
            })],
          }),
          node('refund', 'Refunds', {
            payments: 1, depositSen: -10_000, amountSen: -10_000,
            lines: [line('p6', 'SO-6', -10_000, { note: 'Refunded by HRF-2607-001', orderPaidPct: null })],
          }),
          node('voucher', 'Voucher', {
            outside: true, payments: 1, depositSen: 40_000, amountSen: 40_000,
            lines: [line('p7', 'SO-7', 40_000, { note: 'order cancelled', orderPaidPct: null })],
          }),
        ],
      }),
      node('seller:B', 'Seller Two', {
        payments: 2, ...deposits(170_000, 600_000, 28.3), amountSen: 170_000, notMatched: 1, notMatchedSen: 150_000, under: 2,
        children: [
          node('merchant', 'Merchant', {
            payments: 1, ...deposits(150_000, 500_000, 30), amountSen: 150_000, notMatched: 1, notMatchedSen: 150_000, under: 1,
            children: [node('bank:public|plan:once', 'Public', {
              payments: 1, ...deposits(150_000, 500_000, 30), amountSen: 150_000, notMatched: 1, notMatchedSen: 150_000, under: 1,
              lines: [line('p3', 'SO-3', 150_000, {
                salesperson: 'Seller Two', chargeSen: null, note: 'keyed as PBB', orderPaidPct: 30, under: true, salesSen: 500_000, salesPct: 30,
              })],
            })],
          }),
          node('cash', 'Cash', {
            payments: 1, ...deposits(20_000, 100_000, 20), amountSen: 20_000, under: 1,
            lines: [line('p5', 'SO-5', 20_000, { salesperson: 'Seller Two', orderPaidPct: 20, under: true, salesSen: 100_000, salesPct: 20 })],
          }),
        ],
      }),
    ],
    total: node('total', 'Total', {
      payments: 5, ...deposits(360_000, 1_000_000, 36), ...balances(150_000, 300_000, 50), amountSen: 510_000, chargeSen: 2_400, chargePct: 0.47, notMatched: 1, notMatchedSen: 150_000, under: 2,
    }),
    outside: [],
  },
  deposit: {
    groups: [
      node('merchant', 'Merchant', {
        payments: 3, amountSen: 450_000, chargeSen: 3_300, chargePct: 0.73, notMatched: 1, notMatchedSen: 150_000, under: 1,
        children: [
          node('bank:aeon', 'AEON', {
            payments: 2, amountSen: 300_000, chargeSen: 3_300, chargePct: 1.1,
            children: [node('plan:12', '12 months', {
              payments: 2, amountSen: 300_000, chargeSen: 3_300, chargePct: 1.1,
              lines: [
                line('p1', 'SO-1', 200_000, { chargeSen: 2_400, chargePct: 1.2 }),
                line('p2', 'SO-2', 100_000, { chargeSen: 900, chargePct: 0.9, orderPaidPct: 80 }),
              ],
            })],
          }),
          node('bank:public', 'Public', {
            payments: 1, amountSen: 150_000, notMatched: 1, notMatchedSen: 150_000, under: 1,
            children: [node('plan:once', 'One Shot', {
              payments: 1, amountSen: 150_000, notMatched: 1, notMatchedSen: 150_000, under: 1,
              lines: [line('p3', 'SO-3', 150_000, { chargeSen: null, chargePct: null, note: 'keyed as PBB', orderPaidPct: 30, under: true })],
            })],
          }),
        ],
      }),
      node('transfer', 'Bank transfer / DuitNow', {
        payments: 1, amountSen: 80_000,
        children: [node('type:duitnow', 'DuitNow', { payments: 1, amountSen: 80_000, lines: [line('p4', 'SO-4', 80_000, { orderPaidPct: 100 })] })],
      }),
      node('cash', 'Cash', {
        payments: 1, amountSen: 20_000, under: 1,
        lines: [line('p5', 'SO-5', 20_000, { salesperson: 'Seller Two', orderPaidPct: 20, under: true })],
      }),
      node('refund', 'Refunds', {
        payments: 1, amountSen: -10_000,
        lines: [line('p6', 'SO-6', -10_000, { note: 'Refunded by HRF-2607-001', orderPaidPct: null })],
      }),
    ],
    total: node('total', 'Total', { payments: 6, amountSen: 540_000, chargeSen: 3_300, chargePct: 0.61, notMatched: 1, notMatchedSen: 150_000, under: 2 }),
    outside: [
      node('voucher', 'Voucher', { outside: true, payments: 1, amountSen: 40_000, lines: [line('p7', 'SO-7', 40_000, { note: 'order cancelled', orderPaidPct: null })] }),
      node('converted', 'Convert from another SO', {
        outside: true, payments: 2, amountSen: 0,
        lines: [
          line('p8', 'SO-8', -50_000, { note: 'Moved to SO-9', orderPaidPct: null }),
          line('p9', 'SO-9', 50_000, { note: 'From SO-8', orderPaidPct: null }),
        ],
      }),
    ],
  },
  balance: {
    groups: [node('transfer', 'Bank transfer / DuitNow', {
      payments: 1, amountSen: 150_000,
      children: [node('type:bank transfer', 'Bank Transfer', {
        payments: 1, amountSen: 150_000, lines: [line('p10', 'SO-10', 150_000, { kind: 'balance', orderPaidPct: null })],
      })],
    })],
    total: node('total', 'Total', { payments: 1, amountSen: 150_000 }),
    outside: [],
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
vi.mock('./MerchantChargesReport', () => ({
  MerchantChargesTab: ({ viewTool }: { viewTool: ReactNode }) => <div>{viewTool}<p>by bank body</p></div>,
}));
const xlsx = vi.fn(async (..._a: unknown[]) => {});
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));

const { CollectionTab, collectionCsv, collectionSheet, collectionTiles } = await import('./CollectionReport');

const Where = () => <output aria-label="address">{useLocation().search}</output>;
const JULY = '?tab=collection&from=2026-07-01&to=2026-07-31';
const DEPOSIT = `${JULY}&cview=deposit`;
const draw = (search = JULY) => render(
  <MemoryRouter initialEntries={[`/scm/accounting${search}`]}><CollectionTab /><Where /></MemoryRouter>,
);
const grid = () => within(screen.getByRole('table', { name: /^Collection & merchant · / }));
const nodes = () => [...document.querySelectorAll<HTMLElement>('[data-node]')].map((r) => r.getAttribute('data-node'));
const nodeRow = (path: string) => document.querySelector<HTMLElement>(`[data-node="${path}"]`)!;
const paymentRow = (id: string) => document.querySelector<HTMLElement>(`[data-payment="${id}"]`)!;
const cellOf = (row: HTMLElement, text: string) => within(row).getByText(text).closest('[role="cell"]')!;
const cells = (row: HTMLElement) => [...row.querySelectorAll('[role="cell"]')].map((c) => c.textContent);
const heads = () => grid().getAllByRole('columnheader').map((h) => [h.textContent, Number(h.getAttribute('aria-colspan') ?? 1)]);
const address = () => screen.getByLabelText('address').textContent;
const pressed = (name: string) => screen.getByRole('button', { name }).getAttribute('aria-pressed');

beforeEach(() => { xlsx.mockClear(); });

describe('the Collection & merchant tab, By salesman', () => {
  test('opens on By salesman: a salesman a line, Deposit and Balance side by side, each with its orders\' amount and its % of that, the total the Cash Flow\'s Deposit and Settlement', () => {
    draw();
    expect(pressed('By salesman')).toBe('true');
    expect(address()).not.toContain('cview');
    expect(lastPath.value).toBe('2026-07-01|2026-07-31|50|');
    expect(screen.queryByLabelText('Salesman')).toBeNull();
    expect(screen.getByRole('table', { name: 'Collection & merchant · By salesman' })).toBeTruthy();
    expect(nodes()).toEqual(['salesman/seller:A', 'salesman/seller:B']);
    expect(cells(nodeRow('salesman/seller:A'))).toEqual(
      ['Seller One', '3', '4,000.00', '1,900.00', '47.5%', '3,000.00', '1,500.00', '50.0%', '3,400.00', '24.00', '0.71%', '', '0'],
    );
    expect(cells(nodeRow('salesman/seller:B'))).toEqual(
      ['Seller Two', '2', '6,000.00', '1,700.00', '28.3%', '', '', '', '1,700.00', '0.00', '0.00%', '1', '2'],
    );
    expect(nodeRow('salesman/seller:B').querySelectorAll('[role="cell"]')[12]!.className).toMatch(/under/);
    const total = grid().getAllByRole('row').find((r) => /^Total/.test(r.textContent))!;
    expect(cells(total)).toEqual(
      ['Total', '5', '10,000.00', '3,600.00', '36.0%', '3,000.00', '1,500.00', '50.0%', '5,100.00', '24.00', '0.47%', '1', '2'],
    );
    expect(grid().queryByText('Not in the total')).toBeNull();
    const tiles = screen.getByRole('group', { name: 'Collection figures' }).textContent;
    expect(tiles).toContain('Deposit in3,600.006 payments · 36.0% of 10,000.00');
    expect(tiles).toContain('Balance in1,500.001 payment · 50.0% of 3,000.00');
    expect(tiles).toContain('Charges24.000.47% of the money in');
    expect(tiles).toContain('Not matched1card payments · 1,500.00');
    expect(tiles).toContain('Under 50%2orders paid under the line by the end');
    expect(collectionTiles(report, 'salesman').map((t) => t.key)).toEqual(['deposit', 'balance', 'charges', 'unmatched', 'under']);
  });

  test('Deposit collection and Balance collection each head their Sales amount, money and %; the other views carry no such heading', () => {
    const first = draw();
    expect(heads()).toEqual([
      ['Deposit collection', 3], ['Balance collection', 3],
      ['Salesman / method / detail / payment', 1], ['Payments', 1],
      ['Sales amount', 1], ['Deposit', 1], ['Deposit %', 1], ['Sales amount', 1], ['Balance', 1], ['Balance %', 1],
      ['Total', 1], ['Charges', 1], ['Charge %', 1], ['Not matched', 1], ['Under 50%', 1],
    ]);
    expect(screen.getByText(/Sales amount is the amount of the orders this money came in on, each order once, whatever month/)).toBeTruthy();
    first.unmount();
    draw(DEPOSIT);
    expect(heads().map(([text]) => text)).toEqual(['Method / detail / payment', 'Payments', 'Deposit', 'Charges', 'Charge %', 'Not matched', 'Under 50%']);
    expect(screen.queryByText(/Sales amount/)).toBeNull();
  });

  test('a salesman opens to the methods, a method to its detail, the detail to the payments; a payment in its own column; money in no total greyed under its salesman', () => {
    draw();
    fireEvent.click(screen.getByLabelText('Show Seller One'));
    expect(nodes()).toEqual([
      'salesman/seller:A', 'salesman/seller:A/merchant', 'salesman/seller:A/transfer', 'salesman/seller:A/refund', 'salesman/seller:A/voucher', 'salesman/seller:B',
    ]);
    const voucher = nodeRow('salesman/seller:A/voucher');
    expect(voucher.className).toMatch(/outside/);
    expect(cells(voucher)).toEqual(['Voucher · in no total', '1', '', '400.00', '', '', '', '', '', '', '', '', '']);
    expect(cells(nodeRow('salesman/seller:A/refund'))).toEqual(['Refunds', '1', '', '(100.00)', '', '', '', '', '(100.00)', '0.00', '0.00%', '', '0']);
    expect(cells(nodeRow('salesman/seller:A/merchant')).slice(0, 5)).toEqual(['Merchant', '1', '4,000.00', '2,000.00', '50.0%']);
    fireEvent.click(screen.getByLabelText('Show Seller One · Merchant'));
    fireEvent.click(screen.getByLabelText('Show Seller One · Merchant · AEON · 12 months'));
    const p1 = paymentRow('p1');
    expect(within(p1).getByText('SO-1').getAttribute('href')).toBe('/scm/sales-orders/SO-1');
    expect(p1.textContent).toContain('SO-1 · 2026/07/02 · order 60.0% paid');
    expect(p1.textContent).not.toContain('Seller One');
    expect(cells(p1).slice(1)).toEqual(['', '4,000.00', '2,000.00', '50.0%', '', '', '', '', '24.00', '1.20%', '', '']);
    fireEvent.click(screen.getByLabelText('Show Seller One · Bank transfer / DuitNow'));
    fireEvent.click(screen.getByLabelText('Show Seller One · Bank transfer / DuitNow · Bank Transfer'));
    expect(cells(paymentRow('p10'))).toEqual(['SO-10 · 2026/07/02 · part moved to SO-11', '', '', '', '', '3,000.00', '1,500.00', '50.0%', '', '', '', '', '']);
    fireEvent.click(screen.getByLabelText('Show Seller One · Refunds'));
    expect(cells(paymentRow('p6')).slice(1, 5)).toEqual(['', '', '(100.00)', '']);
    fireEvent.click(screen.getByLabelText('Show Seller One · Voucher'));
    expect(cells(paymentRow('p7')).slice(1, 5)).toEqual(['', '', '400.00', '']);
    expect(paymentRow('p7').className).toMatch(/outside/);
    fireEvent.click(screen.getByLabelText('Hide Seller One'));
    expect(paymentRow('p1')).toBeNull();
    expect(nodes()).toEqual(['salesman/seller:A', 'salesman/seller:B']);
  });

  test('"only under" keeps the salesmen and orders under the line; the threshold travels, the salesman never does', () => {
    draw();
    fireEvent.click(screen.getByRole('button', { name: 'Only under 50%' }));
    expect(nodes()).toEqual(['salesman/seller:B']);
    fireEvent.click(screen.getByLabelText('Show Seller Two'));
    expect(nodes()).toEqual(['salesman/seller:B', 'salesman/seller:B/merchant', 'salesman/seller:B/cash']);
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '60' } });
    expect(lastPath.value).toBe('2026-07-01|2026-07-31|60|');
  });

  test('the CSV writes every salesman at every level, Deposit and Balance apart with their sales amount and %, then every payment', () => {
    const csv = collectionCsv(report, 'salesman', false);
    const rows = csv.split('\n');
    expect(rows[0]).toBe('"Salesman / method / detail","In total","Payments","Deposit sales amount","Deposit","Deposit %","Balance sales amount","Balance","Balance %","Total","Charges","Charge %","Not matched","Under 50%"');
    expect(csv).toContain('"Seller One","yes","3","4,000.00","1,900.00","47.5%","3,000.00","1,500.00","50.0%","3,400.00","24.00","0.71%","0","0"');
    expect(csv).toContain('"Seller One / Merchant / AEON · 12 months","yes","1","4,000.00","2,000.00","50.0%","0.00","0.00","","2,000.00","24.00","1.20%","0","0"');
    expect(csv).toContain('"Seller One / Voucher","no","1","","400.00","","","0.00","","","0.00","0.00%","0",""');
    expect(csv).toContain('"Total","yes","5","10,000.00","3,600.00","36.0%","3,000.00","1,500.00","50.0%","5,100.00","24.00","0.47%","1","2"');
    expect(csv).toContain('"Salesman / method / detail","In total","SO","Paid on","Customer","Sales amount","Deposit","Deposit %","Balance","Balance %","Charges","Charge %","Not matched","Order paid %","Under 50%","Note"');
    expect(csv).toContain('"Seller One / Bank transfer / DuitNow / Bank Transfer","yes","SO-10","2026-07-02","Customer A","3,000.00","","","1,500.00","50.0%","","","","","","part moved to SO-11"');
    expect(csv).toContain('"Seller Two / Merchant / Public","yes","SO-3","2026-07-02","Customer A","5,000.00","1,500.00","30.0%","","","","","not matched","30.0%","under","keyed as PBB"');
    expect(csv).toContain('"Seller One / Voucher","no","SO-7","2026-07-02","Customer A","","400.00","","","","","","","","","order cancelled"');
    const under = collectionCsv(report, 'salesman', true);
    expect(under).toContain('"SO-3"');
    expect(under).not.toContain('"Seller One');
  });

  test('Excel draws By salesman as shown, the two headings over their columns', async () => {
    draw();
    fireEvent.click(screen.getByLabelText('Show Seller One'));
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalledTimes(1));
    const [sheet, file] = xlsx.mock.calls[0]! as [ReportSheet, string];
    expect(file).toBe('collection-salesman-2026-07-01-2026-07-31.xlsx');
    expect(sheet.title).toBe('Collection & merchant · By salesman');
    const [table] = sheet.tables;
    expect(table!.columns.map((c) => [c.group ?? '', c.label, c.kind])).toEqual([
      ['', 'Payments', 'text'],
      ['Deposit collection', 'Sales amount', 'amount'], ['Deposit collection', 'Deposit', 'amount'], ['Deposit collection', 'Deposit %', 'pct'],
      ['Balance collection', 'Sales amount', 'amount'], ['Balance collection', 'Balance', 'amount'], ['Balance collection', 'Balance %', 'pct'],
      ['', 'Total', 'amount'], ['', 'Charges', 'amount'], ['', 'Charge %', 'pct'], ['', 'Not matched', 'text'], ['', 'Under 50%', 'text'],
    ]);
    expect(table!.rows.map((r) => [r.label, r.depth, r.kind])).toEqual([
      ['Seller One', 0, 'row'], ['Merchant', 1, 'row'], ['Bank transfer / DuitNow', 1, 'row'], ['Refunds', 1, 'row'], ['Voucher', 1, 'row'],
      ['Seller Two', 0, 'row'], ['Total', 0, 'total'],
    ]);
    expect(table!.rows.at(-1)!.cells).toEqual(['5', 1_000_000, 360_000, 36, 300_000, 150_000, 50, 510_000, 2_400, 0.47, '1', '2']);
    const open = new Set(['salesman/seller:A', 'salesman/seller:A/transfer', 'salesman/seller:A/transfer/type:bank transfer']);
    const shown = collectionSheet(report, 'salesman', false, open, 'July').tables[0]!.rows.find((r) => r.label.startsWith('SO-10'))!;
    expect([shown.label, shown.depth, ...shown.cells]).toEqual(
      ['SO-10 · 2026/07/02 · part moved to SO-11', 3, null, null, null, null, 300_000, 150_000, 50, null, null, null, null, null],
    );
  });
});

describe('the Collection & merchant tab, Deposit and Balance', () => {
  test('Deposit: a method a line with its money, charges, charge % and not matched; the total is the Cash Flow\'s Deposit; vouchers and moves sit under it, not in it', () => {
    draw(DEPOSIT);
    expect(pressed('Deposit')).toBe('true');
    expect(lastPath.value).toBe('2026-07-01|2026-07-31|50|');
    expect(nodes()).toEqual(['deposit/merchant', 'deposit/transfer', 'deposit/cash', 'deposit/refund', 'deposit:out/voucher', 'deposit:out/converted']);
    expect(grid().getByText('Under 50%')).toBeTruthy();
    const merchant = nodeRow('deposit/merchant');
    for (const text of ['4,500.00', '33.00', '0.73%']) expect(within(merchant).getByText(text)).toBeTruthy();
    expect(within(merchant).getAllByText('1').map((c) => c.closest('[role="cell"]')!.className).every((c) => /under/.test(c))).toBe(true);
    expect(within(nodeRow('deposit/refund')).getByText('(100.00)')).toBeTruthy();
    const total = grid().getAllByRole('row').find((r) => /^Total/.test(r.textContent))!;
    for (const text of ['5,400.00', '33.00', '0.61%', '2']) expect(within(total).getByText(text)).toBeTruthy();
    expect(grid().getByText('Not in the total')).toBeTruthy();
    const voucher = nodeRow('deposit:out/voucher');
    expect(voucher.className).toMatch(/outside/);
    expect(within(voucher).getByText('400.00')).toBeTruthy();
    expect(within(voucher).queryByText('0.00%')).toBeNull();
    const tiles = screen.getByRole('group', { name: 'Collection figures' });
    expect(tiles.textContent).toContain('Deposit in5,400.006 payments · the Cash Flow\'s Deposit');
    expect(tiles.textContent).toContain('Charges33.000.61% of the deposit');
    expect(tiles.textContent).toContain('Not matched1card payments · 1,500.00');
    expect(tiles.textContent).toContain('Under 50%2orders paid under the line by the end');
  });

  test('a method opens to its bank, the bank to its plan, the plan to its payments — each opening its sales order; cash opens straight to its payments', () => {
    draw(DEPOSIT);
    fireEvent.click(screen.getByLabelText('Show Merchant'));
    expect(nodes().slice(0, 3)).toEqual(['deposit/merchant', 'deposit/merchant/bank:aeon', 'deposit/merchant/bank:public']);
    fireEvent.click(screen.getByLabelText('Show Merchant · Public'));
    fireEvent.click(screen.getByLabelText('Show Merchant · Public · One Shot'));
    const p3 = paymentRow('p3');
    expect(within(p3).getByText('SO-3').getAttribute('href')).toBe('/scm/sales-orders/SO-3');
    expect(p3.textContent).toContain('SO-3 · Seller One · 2026/07/02 · order 30.0% paid · keyed as PBB');
    expect(cellOf(p3, 'not matched').className).toMatch(/under/);
    expect(cellOf(p3, 'under').className).toMatch(/under/);
    fireEvent.click(screen.getByLabelText('Show Merchant · AEON'));
    fireEvent.click(screen.getByLabelText('Show Merchant · AEON · 12 months'));
    const p1 = paymentRow('p1');
    for (const text of ['2,000.00', '24.00', '1.20%']) expect(within(p1).getByText(text)).toBeTruthy();
    expect(within(p1).queryByText('not matched')).toBeNull();
    fireEvent.click(screen.getByLabelText('Show Cash'));
    expect(paymentRow('p5').textContent).toContain('Seller Two · 2026/07/02 · order 20.0% paid');
    expect(within(paymentRow('p5')).queryByText('0.00')).toBeNull();
    fireEvent.click(screen.getByLabelText('Show Voucher'));
    expect(paymentRow('p7').className).toMatch(/outside/);
    expect(paymentRow('p7').textContent).toContain('order cancelled');
    fireEvent.click(screen.getByLabelText('Hide Merchant'));
    expect(paymentRow('p1')).toBeNull();
    expect(nodes()).not.toContain('deposit/merchant/bank:aeon');
  });

  test('"only under" keeps the orders under the line; the threshold — a choice or Other… — and the salesman travel to the server', () => {
    draw(DEPOSIT);
    fireEvent.click(screen.getByRole('button', { name: 'Only under 50%' }));
    expect(nodes()).toEqual(['deposit/merchant', 'deposit/cash']);
    fireEvent.click(screen.getByLabelText('Show Merchant'));
    expect(nodes()).toEqual(['deposit/merchant', 'deposit/merchant/bank:public', 'deposit/cash']);
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '60' } });
    expect(lastPath.value).toMatch(/\|60\|$/);
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: 'other' } });
    fireEvent.change(screen.getByLabelText('Deposit percent to reach'), { target: { value: '35' } });
    expect(lastPath.value).toMatch(/\|35\|$/);
    expect(within(screen.getByLabelText('Salesman')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Every salesman', 'Seller One', 'Seller Two']);
    fireEvent.change(screen.getByLabelText('Salesman'), { target: { value: 'B' } });
    expect(lastPath.value).toMatch(/\|B$/);
  });

  test('Balance is the Cash Flow\'s Settlement with no threshold; the view is in the address; By bank is a view of the same tab', () => {
    draw();
    fireEvent.click(screen.getByRole('button', { name: 'Deposit' }));
    expect(address()).toContain('cview=deposit');
    fireEvent.click(screen.getByRole('button', { name: 'Balance' }));
    expect(address()).toContain('cview=balance');
    expect(screen.getByRole('table', { name: 'Collection & merchant · Balance' })).toBeTruthy();
    expect(screen.queryByLabelText('Threshold')).toBeNull();
    expect(grid().queryByText(/^Under/)).toBeNull();
    expect(nodes()).toEqual(['balance/transfer']);
    expect(screen.getByRole('group', { name: 'Collection figures' }).textContent).toContain('Balance in1,500.001 payment · the Cash Flow\'s Settlement');
    expect(collectionTiles(report, 'balance').map((t) => t.key)).toEqual(['in', 'charges', 'unmatched']);
    fireEvent.click(screen.getByRole('button', { name: 'By bank' }));
    expect(address()).toContain('cview=bank');
    expect(screen.getByText('by bank body')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'By salesman' }));
    expect(address()).not.toContain('cview');
    expect(screen.getByRole('table', { name: 'Collection & merchant · By salesman' })).toBeTruthy();
  });

  test('an old Merchant charges link, moved to ?cview=bank, opens on By bank; an old By salesman link opens on By salesman', () => {
    const first = draw(`${JULY}&cview=bank`);
    expect(screen.getByText('by bank body')).toBeTruthy();
    expect(pressed('By bank')).toBe('true');
    first.unmount();
    draw(`${JULY}&cview=salesman`);
    expect(pressed('By salesman')).toBe('true');
  });

  test('the CSV writes every group at every level and every payment; "only under" as the screen', () => {
    const csv = collectionCsv(report, 'deposit', false);
    const rows = csv.split('\n');
    expect(rows[0]).toBe('"Method / detail","In total","Payments","Deposit","Charges","Charge %","Not matched","Under 50%"');
    expect(csv).toContain('"Merchant / Public / One Shot","yes","1","1,500.00","0.00","0.00%","1","1"');
    expect(csv).toContain('"Total","yes","6","5,400.00","33.00","0.61%","1","2"');
    expect(csv).toContain('"Voucher","no","1","400.00","0.00","0.00%","0",""');
    expect(csv).toContain('"Method / detail","In total","SO","Paid on","Salesman","Customer","Amount","Charges","Charge %","Not matched","Order paid %","Under 50%","Note"');
    expect(csv).toContain('"Merchant / Public / One Shot","yes","SO-3","2026-07-02","Seller One","Customer A","1,500.00","","","not matched","30.0%","under","keyed as PBB"');
    expect(csv).toContain('"Merchant / AEON / 12 months","yes","SO-1","2026-07-02","Seller One","Customer A","2,000.00","24.00","1.20%","","60.0%","",""');
    expect(csv).toContain('"Convert from another SO","no","SO-8","2026-07-02","Seller One","Customer A","(500.00)","","","","","","Moved to SO-9"');
    const under = collectionCsv(report, 'deposit', true);
    expect(under).toContain('"SO-3"');
    expect(under).toContain('"SO-5"');
    expect(under).not.toContain('"SO-4"');
    expect(under).not.toContain('"Voucher"');
    const balance = collectionCsv(report, 'balance', false);
    expect(balance.split('\n')[0]).toBe('"Method / detail","In total","Payments","Balance","Charges","Charge %","Not matched"');
    expect(balance).toContain('"Bank transfer / DuitNow / Bank Transfer","yes","SO-10"');
  });

  test('Excel draws the view as shown — the opened groups\' levels and payments included, the groups not in the total after it', async () => {
    draw(DEPOSIT);
    fireEvent.click(screen.getByLabelText('Show Merchant'));
    fireEvent.click(screen.getByLabelText('Show Merchant · AEON'));
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    await waitFor(() => expect(xlsx).toHaveBeenCalledTimes(1));
    const [sheet, file] = xlsx.mock.calls[0]! as [{ title: string; tables: Array<{ columns: Array<{ label: string }>; rows: Array<{ label: string; depth: number; kind: string }> }> }, string];
    expect(file).toBe('collection-deposit-2026-07-01-2026-07-31.xlsx');
    expect(sheet.title).toBe('Collection & merchant · Deposit');
    expect(sheet.tables[0]!.columns.map((c) => c.label)).toEqual(['Payments', 'Deposit', 'Charges', 'Charge %', 'Not matched', 'Under 50%']);
    expect(sheet.tables[0]!.rows.map((r) => [r.label, r.depth, r.kind])).toEqual([
      ['Merchant', 0, 'row'], ['AEON', 1, 'row'], ['12 months', 2, 'row'], ['Public', 1, 'row'],
      ['Bank transfer / DuitNow', 0, 'row'], ['Cash', 0, 'row'], ['Refunds', 0, 'row'], ['Total', 0, 'total'],
      ['Not in the total', 0, 'block'], ['Voucher', 0, 'row'], ['Convert from another SO', 0, 'row'],
    ]);
    const open = new Set(['deposit/merchant', 'deposit/merchant/bank:public', 'deposit/merchant/bank:public/plan:once']);
    const shown = collectionSheet(report, 'deposit', false, open, 'July').tables[0]!.rows.find((r) => r.label.startsWith('SO-3'))!;
    expect([shown.label, shown.depth, ...shown.cells]).toEqual(['SO-3 · Seller One · 2026/07/02 · order 30.0% paid · keyed as PBB', 3, null, 150_000, null, null, 'not matched', 'under']);
  });
});
