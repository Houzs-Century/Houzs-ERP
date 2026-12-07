/* The Collection & merchant tab (owner 2026-12-07: Collection balance = Cash flow
   settlement amount, Collection Deposit = Cash flow deposit; by the sales order's
   method, then the detail, several levels; Merchant charges moved in). Pinned: the
   Deposit and Balance views list the money by method — a method opening to its bank,
   the bank to its plan, the plan to its payments; a transfer to its type; cash
   straight to its payments — with charges, charge % and the card payments not
   matched yet; the total is the Cash Flow's line and the tiles say so; vouchers and
   moves between orders sit under the total, not in it; Deposit marks the orders
   under the threshold and "only under" keeps them; the view is in the address, By
   salesman and By bank are views of the same tab; the CSV and Excel carry the view.
   The server half is backend/tests/collectionReport.test.ts. */

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { CollectionLine, CollectionNode, CollectionReport } from '../../vendor/scm/lib/collection-report-queries';

const line = (id: string, docNo: string, amountSen: number, over: Partial<CollectionLine> = {}): CollectionLine => ({
  id, docNo, paidOn: '2026-07-02', salesperson: 'Seller One', customer: 'Customer A', amountSen,
  chargeSen: 0, chargePct: null, note: '', orderPaidPct: 60, under: false, ...over,
});
const node = (key: string, label: string, over: Partial<CollectionNode>): CollectionNode => ({
  key, label, payments: 0, amountSen: 0, chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0, under: 0, children: [], lines: [], ...over,
});

const report: CollectionReport = {
  from: '2026-07-01', to: '2026-07-31', thresholdPct: 50,
  salespeople: [{ id: 'A', name: 'Seller One' }, { id: 'B', name: 'Seller Two' }],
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
      node('voucher', 'Voucher', { payments: 1, amountSen: 40_000, lines: [line('p7', 'SO-7', 40_000, { note: 'order cancelled', orderPaidPct: null })] }),
      node('converted', 'Convert from another SO', {
        payments: 2, amountSen: 0,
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
      children: [node('type:bank transfer', 'Bank Transfer', { payments: 1, amountSen: 150_000, lines: [line('p10', 'SO-10', 150_000, { orderPaidPct: null })] })],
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
vi.mock('./CollectionMethods', () => ({
  CollectionMethods: ({ viewTool }: { viewTool: ReactNode }) => <div>{viewTool}<p>by salesman body</p></div>,
}));
vi.mock('./MerchantChargesReport', () => ({
  MerchantChargesTab: ({ viewTool }: { viewTool: ReactNode }) => <div>{viewTool}<p>by bank body</p></div>,
}));
const xlsx = vi.fn(async (..._a: unknown[]) => {});
vi.mock('../../vendor/scm/lib/report-sheet-xlsx', () => ({ downloadReportXlsx: (...a: unknown[]) => xlsx(...a) }));

const { CollectionTab, collectionCsv, collectionSheet, collectionTiles } = await import('./CollectionReport');

const Where = () => <output aria-label="address">{useLocation().search}</output>;
const draw = (search = '?tab=collection&from=2026-07-01&to=2026-07-31') => render(
  <MemoryRouter initialEntries={[`/scm/accounting${search}`]}><CollectionTab /><Where /></MemoryRouter>,
);
const grid = () => within(screen.getByRole('table', { name: /^Collection & merchant · / }));
const nodes = () => [...document.querySelectorAll<HTMLElement>('[data-node]')].map((r) => r.getAttribute('data-node'));
const nodeRow = (path: string) => document.querySelector<HTMLElement>(`[data-node="${path}"]`)!;
const paymentRow = (id: string) => document.querySelector<HTMLElement>(`[data-payment="${id}"]`)!;
const cellOf = (row: HTMLElement, text: string) => within(row).getByText(text).closest('[role="cell"]')!;
const address = () => screen.getByLabelText('address').textContent;

beforeEach(() => { xlsx.mockClear(); });

describe('the Collection & merchant tab', () => {
  test('opens on Deposit: a method a line with its money, charges, charge % and not matched; the total is the Cash Flow\'s Deposit; vouchers and moves sit under it, not in it', () => {
    draw();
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
    draw();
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
    draw();
    fireEvent.click(screen.getByRole('button', { name: 'Only under 50%' }));
    expect(nodes()).toEqual(['deposit/merchant', 'deposit/cash']);
    fireEvent.click(screen.getByLabelText('Show Merchant'));
    expect(nodes()).toEqual(['deposit/merchant', 'deposit/merchant/bank:public', 'deposit/cash']);
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: '60' } });
    expect(lastPath.value).toMatch(/\|60\|$/);
    fireEvent.change(screen.getByLabelText('Threshold'), { target: { value: 'other' } });
    fireEvent.change(screen.getByLabelText('Deposit threshold percent'), { target: { value: '35' } });
    expect(lastPath.value).toMatch(/\|35\|$/);
    expect(within(screen.getByLabelText('Salesman')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Every salesman', 'Seller One', 'Seller Two']);
    fireEvent.change(screen.getByLabelText('Salesman'), { target: { value: 'B' } });
    expect(lastPath.value).toMatch(/\|B$/);
  });

  test('Balance is the Cash Flow\'s Settlement with no threshold; the view is in the address; By salesman and By bank are views of the same tab', () => {
    draw();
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
    expect(screen.getByText('by salesman body')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deposit' }));
    expect(address()).not.toContain('cview');
  });

  test('an old Merchant charges link, moved to ?cview=bank, opens on By bank', () => {
    draw('?tab=collection&cview=bank&from=2026-07-01&to=2026-07-31');
    expect(screen.getByText('by bank body')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'By bank' }).getAttribute('aria-pressed')).toBe('true');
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
    draw();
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
