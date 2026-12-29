
import { useLayoutEffect } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, test, vi } from 'vitest';

const ledger = vi.hoisted(() => ({ calls: [] as Array<{ from: string; to: string; accounts?: string[] }>, boxAtFirst: [] as string[] }));
vi.mock('../../../vendor/scm/lib/ledger-queries', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useLedger: (p: { from: string; to: string; accounts?: string[] }) => {
    ledger.calls.push(p);
    useLayoutEffect(() => {
      ledger.boxAtFirst.push(document.querySelector<HTMLElement>('[style*="--st-visible"]')?.style.getPropertyValue('--st-visible') ?? 'not measured');
    }, []);
    return {
      isLoading: false, isError: false,
      data: {
        blocks: [{
          code: p.accounts?.[0], name: 'X', type: 'EXPENSE', openingSen: 0, debitSen: 12_000, creditSen: 0, closingSen: 12_000,
          lines: [{ lineId: 'l1', date: p.from, jeNo: 'JE-1', journal: 'GENERAL', counter: { code: '310-0010', name: 'BANK', more: 0 }, doc: 'PV-1', doc2: null, document: { kind: 'PV', id: 'pv-id-1', number: 'PV-1' }, description: 'Advert', who: null, debitSen: 12_000, creditSen: 0, balanceSen: 12_000, reversal: '' }],
        }],
      },
    };
  },
}));

import { useReportTree } from '../ReportLayoutTree';
import { linesVisible } from '../../../vendor/scm/lib/report-layout';
import type { FlatLine } from '../../../vendor/scm/lib/report-monthly';
import {
  monthColumns, periodLabel, pnlColumns, statementLines,
  type StatementColumn, type StatementLine,
} from './statementColumns';
import { StatementTable, codesUnder, nameOf } from './StatementTable';
import { estimateText } from './pnlEstimates';

describe('the columns a statement shows', () => {
  test('a whole month reads as the month, any other range as its two days', () => {
    expect(periodLabel('2026-10-01', '2026-10-31')).toBe('October 2026');
    expect(periodLabel('2026-10-01', '2026-10-29')).toBe('2026/10/01 – 2026/10/29');
  });

  test('By month: Total leftmost over the months, then each month newest first; the month still running says so', () => {
    const cols = monthColumns('2026-10-29', 3, '2026-10-29', true);
    expect(cols.map((c) => c.key)).toEqual(['total', '2026-10', '2026-09', '2026-08']);
    expect(cols[0]).toMatchObject({ label: 'Total', sub: '3 months', kind: 'total', from: '2026-08-01', to: '2026-10-31' });
    expect(cols[1]).toMatchObject({ label: 'Oct 2026', sub: 'to 2026/10/29 *', from: '2026-10-01', to: '2026-10-31' });
    expect(cols[2]!.sub).toBeUndefined();
    expect(monthColumns('2026-10-29', 3, '2026-10-29', false).map((c) => c.key)).toEqual(['2026-10', '2026-09', '2026-08']);
  });

  test('the P&L: the range as one column, or By month its months with their Total (no Compare, owner 2026-12-04); lines merged by id', () => {
    expect(pnlColumns('single', '2026-10-01', '2026-10-31', '2026-11-03', 6)).toEqual([
      { key: 'cur', label: 'October 2026', kind: 'period', from: '2026-10-01', to: '2026-10-31', pct: true },
    ]);
    const cols = pnlColumns('month', '2026-10-01', '2026-10-31', '2026-11-03', 2);
    expect(cols.map((c) => c.key)).toEqual(['total', '2026-10', '2026-09']);
    const oct: FlatLine[] = [{ id: 'acc:a', label: 'a', kind: 'row', depth: 1, amountSen: 500, pct: 50 }];
    const sep: FlatLine[] = [{ id: 'acc:a', label: 'a', kind: 'row', depth: 1, amountSen: 200, pct: 20 }, { id: 'acc:b', label: 'b', kind: 'row', depth: 1, amountSen: 100, pct: 10 }];
    const lines = statementLines(cols, { '2026-10': oct, '2026-09': sep });
    expect(lines.map((l) => l.id)).toEqual(['acc:a', 'acc:b']);
    expect(lines[0]!.cells).toEqual({ '2026-10': { amountSen: 500, pct: 50 }, '2026-09': { amountSen: 200, pct: 20 } });
    expect(lines[1]!.cells).toEqual({ '2026-09': { amountSen: 100, pct: 10 } });
  });

  test('an account line prints its code apart from its name; a category stands for every account under it', () => {
    expect(nameOf({ label: '900-A001 · ADVERT', code: '900-A001' })).toBe('ADVERT');
    expect(nameOf({ label: 'Lim Kah Hoe', code: '300-0000' })).toBe('Lim Kah Hoe');
    const lines = [
      { id: 'c', label: 'Ops', kind: 'category' as const, depth: 1, cells: {} },
      { id: 'a', label: '900-A001 · ADVERT', kind: 'row' as const, depth: 2, code: '900-A001', cells: {} },
      { id: 'b', label: '900-A002 · PRINT', kind: 'row' as const, depth: 2, code: '900-A002', cells: {} },
      { id: 't', label: 'Total', kind: 'total' as const, depth: 0, cells: {} },
    ];
    expect(codesUnder(lines, 0)).toEqual(['900-A001', '900-A002']);
  });
});

const COLS: StatementColumn[] = [
  { key: 'total', label: 'Total', sub: '2 months', kind: 'total', from: '2026-09-01', to: '2026-10-31', pct: true },
  { key: '2026-10', label: 'Oct 2026', kind: 'period', from: '2026-10-01', to: '2026-10-31', pct: true },
  { key: '2026-09', label: 'Sep 2026', kind: 'period', from: '2026-09-01', to: '2026-09-30', pct: true },
];
const LINES = [
  { id: 'blk:expenses', label: 'Expenses', kind: 'block' as const, depth: 0, cells: {} },
  { id: 'cat:ops', label: 'Operating expense', kind: 'category' as const, depth: 1, cells: { total: { amountSen: 30_000, pct: 30 }, '2026-10': { amountSen: 20_000, pct: 20 }, '2026-09': { amountSen: 10_000, pct: 10 } } },
  { id: 'acc:900-A001', label: '900-A001 · ADVERT', kind: 'row' as const, depth: 2, code: '900-A001', cells: { total: { amountSen: 30_000, pct: 30 }, '2026-10': { amountSen: 20_000, pct: 20 }, '2026-09': { amountSen: 10_000, pct: 10 } } },
  { id: 'acc:900-A014', label: '900-A014 · REFUND', kind: 'row' as const, depth: 2, code: '900-A014', cells: { total: { amountSen: -1_500, pct: -1.5 }, '2026-10': { amountSen: -1_500, pct: -1.5 } } },
  { id: 'tot:expenses', label: 'Total expenses', kind: 'total' as const, depth: 0, cells: { total: { amountSen: 28_500, pct: 28.5 } } },
  { id: 'net:net', label: 'NET PROFIT', kind: 'net' as const, depth: 0, cells: { total: { amountSen: 71_500, pct: 71.5 } } },
];

function Table({ showPct = true, showCodes = true, onCategoryFigure = vi.fn() }: { showPct?: boolean; showCodes?: boolean; onCategoryFigure?: (codes: string[], col: StatementColumn) => void }) {
  const tree = useReportTree('all');
  return (
    <MemoryRouter initialEntries={['/scm/accounting?tab=pnl']}>
      <StatementTable
        widthsKey="month" head="Account" columns={COLS} lines={LINES} shown={linesVisible(LINES, 'all', tree.open)}
        level="all" tree={tree} showPct={showPct} showCodes={showCodes} finalId="net:net" onCategoryFigure={onCategoryFigure}
        note="A note." drillKey="k" ariaLabel="P&L"
        drag={null}
      />
    </MemoryRouter>
  );
}

beforeEach(() => {
  ledger.calls = [];
  window.sessionStorage.clear();
  window.localStorage.removeItem('fin-reports-colw-v2');
});

describe('the statement table', () => {
  test('heads: each period with its sub-line and its % caption; the Total column tinted and ruled', () => {
    render(<Table />);
    const heads = screen.getAllByRole('columnheader');
    expect(heads.map((h) => h.textContent)).toEqual(['Account', 'Total2 months%', 'Oct 2026%', 'Sep 2026%']);
    expect(heads[1]!.className).toMatch(/colTotal/);
    render(<Table showPct={false} />);
    expect(screen.getAllByRole('columnheader').slice(4).map((h) => h.textContent)).toEqual(['Account', 'Total2 months', 'Oct 2026', 'Sep 2026']);
  });

  test('rows: the code before the name, % beside every figure, a blank where a month has nothing, brackets for a credit', () => {
    render(<Table />);
    const refund = screen.getByText('REFUND').closest('tr')!;
    expect(within(refund).getByText('900-A014')).toBeTruthy();
    expect(refund.textContent).toContain('(15.00)');
    expect(refund.textContent).toContain('-1.5%');
    /* Owner 2026-11-27: the "- -" made the by-month P&L busy. */
    expect([...refund.querySelectorAll('td')].at(-1)!.textContent).toBe('');
    expect(screen.getByText('NET PROFIT').closest('tr')!.className).toMatch(/rowFinal/);
    expect(screen.getByText('Total expenses').closest('tr')!.className).toMatch(/rowSubtotal/);
  });

  test('codes off (the Codes switch, owner 2026-11-27): an account prints its name alone and still opens its lines', () => {
    render(<Table showCodes={false} />);
    const refund = screen.getByText('REFUND').closest('tr')!;
    expect(within(refund).queryByText('900-A014')).toBeNull();
    expect(refund.querySelector('th')!.textContent).toBe('REFUND');
    fireEvent.click(screen.getByRole('button', { name: 'Lines of 900-A001 · ADVERT' }));
    expect(ledger.calls.at(-1)).toMatchObject({ accounts: ['900-A001'] });
  });

  test('an account’s name opens its lines for the whole span, a figure that column’s; again closes; several may be open', () => {
    render(<Table />);
    fireEvent.click(screen.getByRole('button', { name: 'Lines of 900-A001 · ADVERT' }));
    const lines = screen.getByRole('region', { name: 'Lines of 900-A001 ADVERT' });
    expect(ledger.calls.at(-1)).toMatchObject({ from: '2026-09-01', to: '2026-10-31', accounts: ['900-A001'] });
    expect(within(lines).getByText(/2026\/09\/01 – 2026\/10\/31/)).toBeTruthy();
    expect(within(lines).getByText('Advert')).toBeTruthy();
    const gl = within(lines).getByRole('link', { name: /Open in General ledger/ });
    expect(gl.getAttribute('href')).toBe('/scm/accounting?tab=gl&accounts=900-A001&from=2026-09-01&to=2026-10-31&in=reports');
    fireEvent.click(screen.getByRole('button', { name: '900-A001 · ADVERT · Oct 2026' }));
    expect(ledger.calls.at(-1)).toMatchObject({ from: '2026-10-01', to: '2026-10-31' });
    fireEvent.click(screen.getByRole('button', { name: '900-A014 · REFUND · Oct 2026' }));
    expect(screen.getAllByRole('region', { name: /^Lines of/ })).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: '900-A001 · ADVERT · Oct 2026' }));
    expect(screen.getAllByRole('region', { name: /^Lines of/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close the lines' }));
    expect(screen.queryByRole('region', { name: /^Lines of/ })).toBeNull();
  });

  test("a line's document opens from it, and Back finds the table as it stood: the figure's lines open, the group folded (owner 2026-12-29: 退回也是退回从哪里打开)", () => {
    const page = render(<Table />);
    fireEvent.click(screen.getByRole('button', { name: '900-A014 · REFUND · Oct 2026' }));
    fireEvent.click(screen.getByRole('button', { name: '900-A001 · ADVERT · Oct 2026' }));
    const [first] = screen.getAllByRole('link', { name: 'PV-1' });
    expect(first!.getAttribute('href')).toBe('/scm/payment-vouchers/pv-id-1');
    fireEvent.click(first!);
    page.unmount();

    const back = render(<Table />);
    expect(screen.getAllByRole('region', { name: /^Lines of/ }).map((r) => r.getAttribute('aria-label'))).toEqual(['Lines of 900-A001 ADVERT', 'Lines of 900-A014 REFUND']);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Operating expense' }));
    fireEvent.click(screen.getByRole('button', { name: 'Expand Operating expense' }));
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Operating expense' }));
    expect(screen.queryByRole('link', { name: 'PV-1' })).toBeNull();
    back.unmount();

    render(<Table />);
    expect(screen.getByText('ADVERT')).toBeTruthy();
    expect(screen.queryByRole('region', { name: /^Lines of/ })).toBeNull();
  });

  test("a figure's lines are drawn into a box already measured, so on the way back their columns are as wide as they were (owner 2026-12-29: 退回也是退回从哪里打开)", () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
    const page = render(<Table />);
    fireEvent.click(screen.getByRole('button', { name: '900-A001 · ADVERT · Oct 2026' }));
    fireEvent.click(screen.getByRole('link', { name: 'PV-1' }));
    page.unmount();
    ledger.boxAtFirst = [];
    render(<Table />);
    expect(screen.getByRole('link', { name: 'PV-1' })).toBeTruthy();
    expect(ledger.boxAtFirst).toEqual(['900px']);
    width.mockRestore();
  });

  test('a category folds by its chevron or its name; its figure hands its accounts to the General ledger', () => {
    const onCategoryFigure = vi.fn();
    render(<Table onCategoryFigure={onCategoryFigure} />);
    /* Open, the group's figures sit on its Total line below (owner 2026-11-05). */
    fireEvent.click(screen.getByRole('button', { name: 'Total Operating expense · Sep 2026' }));
    expect(onCategoryFigure).toHaveBeenCalledWith(['900-A001', '900-A014'], COLS[2]);
    fireEvent.click(screen.getByRole('button', { name: 'Collapse Operating expense' }));
    expect(screen.queryByText('ADVERT')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Operating expense' }));
    expect(screen.getByText('ADVERT')).toBeTruthy();
  });

  test('a dragged edge keeps its width per view; a double-click puts that column back; Reset puts them all back', () => {
    render(<Table />);
    expect(screen.queryByRole('button', { name: 'Reset column widths' })).toBeNull();
    const [accEdge, totalEdge] = screen.getAllByRole('separator');
    expect(accEdge!.getAttribute('title')).toBe('Drag to resize · double-click to reset');
    fireEvent.mouseDown(accEdge!, { clientX: 100 });
    fireEvent.mouseMove(document, { clientX: 360 });
    fireEvent.mouseUp(document);
    fireEvent.mouseDown(totalEdge!, { clientX: 0 });
    fireEvent.mouseMove(document, { clientX: 150 });
    fireEvent.mouseUp(document);
    expect(JSON.parse(window.localStorage.getItem('fin-reports-colw-v2')!)).toEqual({ month: { acc: 260, total: 150 } });
    fireEvent.doubleClick(totalEdge!);
    expect(JSON.parse(window.localStorage.getItem('fin-reports-colw-v2')!)).toEqual({ month: { acc: 260 } });
    fireEvent.click(screen.getByRole('button', { name: 'Reset column widths' }));
    expect(window.localStorage.getItem('fin-reports-colw-v2')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reset column widths' })).toBeNull();
  });

  test('columns under a shared heading: the heading over them on a row of its own; a cell may run across two columns (owner 2026-11-09)', () => {
    const month = { key: '2026-10', label: 'Oct 2026', sub: 'to 2026/11/09 *' };
    const cols: StatementColumn[] = [
      COLS[0]!,
      { key: '2026-10:S', label: 'Settlement', kind: 'period', from: '2026-10-01', to: '2026-10-31', pct: false, group: month },
      { key: '2026-10:D', label: 'Deposit', kind: 'period', from: '2026-10-01', to: '2026-10-31', pct: false, group: month },
    ];
    const lines: StatementLine[] = [
      { id: 'in', label: 'Deposit received', kind: 'row' as const, depth: 1, cells: { total: { amountSen: 90_000, pct: 100 }, '2026-10:S': { amountSen: 50_000, pct: null }, '2026-10:D': { amountSen: 40_000, pct: null } } },
      { id: 'tax', label: 'Taxation', kind: 'row' as const, depth: 1, cells: { total: { amountSen: 5_000, pct: 2.5 }, '2026-10:S': { amountSen: 5_000, pct: null } }, spans: { '2026-10:S': 2 } },
      { id: 'fin', label: 'Finance cost', kind: 'row' as const, depth: 1, cells: { total: { amountSen: 700, pct: null } }, spans: { '2026-10:S': 2 } },
    ];
    render(<Grid columns={cols} lines={lines} />);
    const [top, parts] = screen.getAllByRole('rowgroup')[0]!.querySelectorAll('tr');
    expect([...top!.querySelectorAll('th')].map((h) => [h.textContent, h.getAttribute('colspan'), h.getAttribute('rowspan')])).toEqual([
      ['Account', null, '2'], ['Total2 months%', null, '2'], ['Oct 2026to 2026/11/09 *', '2', null],
    ]);
    expect([...parts!.querySelectorAll('th')].map((h) => h.textContent)).toEqual(['Settlement', 'Deposit']);
    const cellsOf = (name: string) => [...screen.getByText(name).closest('tr')!.querySelectorAll('td')];
    expect(cellsOf('Deposit received').map((td) => td.textContent)).toEqual(['900.00100.0%', '500.00', '400.00']);
    const tax = cellsOf('Taxation');
    expect(tax.map((td) => [td.textContent, td.getAttribute('colspan')])).toEqual([['50.002.5%', null], ['50.00', '2']]);
    expect(tax[1]!.className).toMatch(/cellAcross/);
    /* A month without the line: one empty cell across it (owner 2026-11-10: the dashes made it busy). */
    expect(cellsOf('Finance cost').map((td) => [td.textContent, td.getAttribute('colspan')])).toEqual([['7.00—', null], ['', '2']]);
    expect(screen.getByRole('columnheader', { name: 'Settlement' }).className).not.toMatch(/colRule/);
  });

  /* Owner 2026-11-10 (the Cash Flow's Settlement / Deposit view: 这个顺便可以做好看一点吗? → 做, on the
     mock): every other month on a faint band, a firm rule between months and a faint dashed one
     between Settlement | Deposit, the month's name underlined across its two columns, a petrol mark
     before Settlement and a gold one before Deposit, no dash where a share is nil (nor in Total since
     2026-11-27), and a block title as a shaded band rather than a row of empty cells. */
  test('the Settlement / Deposit look: month bands, rules, marks, empty shares, title bands', () => {
    const oct = { key: '2026-10', label: 'Oct 2026' };
    const sep = { key: '2026-09', label: 'Sep 2026' };
    const part = (month: typeof oct, p: 'S' | 'D'): StatementColumn => ({
      key: `${month.key}:${p}`, label: p === 'S' ? 'Settlement' : 'Deposit', kind: 'period', from: `${month.key}-01`, to: `${month.key}-28`,
      pct: false, group: month, mark: p === 'S' ? 'petrol' : 'gold',
    });
    const cols: StatementColumn[] = [COLS[0]!, part(oct, 'S'), part(oct, 'D'), part(sep, 'S'), part(sep, 'D')];
    const lines: StatementLine[] = [
      { id: 'blk:in', label: 'CASH IN', kind: 'block' as const, depth: 0, cells: {} },
      { id: 'dep', label: 'Deposit received', kind: 'row' as const, depth: 1, cells: { total: { amountSen: 9_000, pct: 100 }, '2026-10:D': { amountSen: 4_000, pct: null }, '2026-09:D': { amountSen: 5_000, pct: null } } },
      { id: 'adv', label: 'Supplier advances', kind: 'row' as const, depth: 1, cells: { '2026-10:S': { amountSen: 300, pct: null } }, spans: { '2026-10:S': 2, '2026-09:S': 2 } },
    ];
    render(<Grid columns={cols} lines={lines} />);
    const table = screen.getByRole('table', { name: 'Cash flow' });
    expect(table.className).toMatch(/tableGrouped/);

    const [top, parts] = screen.getAllByRole('rowgroup')[0]!.querySelectorAll('tr');
    const monthHeads = [...top!.querySelectorAll('th[data-group]')];
    expect(monthHeads.map((h) => [h.getAttribute('data-group'), /band/.test(h.className)])).toEqual([['2026-10', true], ['2026-09', false]]);
    expect([...parts!.querySelectorAll('[data-mark]')].map((m) => m.getAttribute('data-mark'))).toEqual(['petrol', 'gold', 'petrol', 'gold']);
    expect(screen.getAllByRole('columnheader', { name: 'Settlement' })).toHaveLength(2);

    const tds = (name: string) => [...screen.getByText(name).closest('tr')!.querySelectorAll('td')];
    const dep = tds('Deposit received');
    expect(dep.map((td) => td.textContent)).toEqual(['90.00100.0%', '', '40.00', '', '50.00']);
    expect(dep.map((td) => /band/.test(td.className))).toEqual([false, true, true, false, false]);
    expect(dep.map((td) => (/partRule/.test(td.className) ? 'part' : /groupRule/.test(td.className) ? 'month' : ''))).toEqual(['', 'part', 'month', 'part', '']);
    const adv = tds('Supplier advances');
    expect(adv.map((td) => [td.textContent, td.getAttribute('colspan')])).toEqual([['', null], ['3.00', '2'], ['', '2']]);
    expect(/band/.test(adv[1]!.className)).toBe(true);
    const block = screen.getByText('CASH IN').closest('tr')!;
    expect(block.className).toMatch(/rowBlock/);
    expect([...block.querySelectorAll('td')].some((td) => /band/.test(td.className))).toBe(false);
  });
});

/* Owner 2026-12-28 「帮我把月份这样放，我比较容易看的出哪里一些是12月的」: the month alone on the top row over
   everything of it, Actual | Upcoming | … under it, Settlement | Deposit under each of those. */
describe('a month over its Actual, Upcoming …, each over Settlement | Deposit', () => {
  const dec = { key: '2026-12', label: 'Dec 2026', sub: 'to 2026/12/28 *' };
  const nov = { key: '2026-11', label: 'Nov 2026' };
  const halves = (month: typeof nov, key: string, label: string, tint?: StatementColumn['tint']): StatementColumn[] => (['S', 'D'] as const).map((p) => ({
    key: `${key}:${p}`, label: p === 'S' ? 'Settlement' : 'Deposit', kind: 'period', from: `${month.key}-01`, to: `${month.key}-30`, pct: false,
    over: month, group: { key, label }, mark: p === 'S' ? 'petrol' : 'gold', ...(tint ? { tint } : {}),
  }));
  const cols: StatementColumn[] = [
    COLS[0]!, ...halves(dec, '2026-12', 'Actual'), ...halves(dec, 'up:2026-12', 'Upcoming', 'upcoming'), ...halves(dec, 'fp:2026-12', 'P&L forecast', 'forecast'),
    ...halves(nov, '2026-11', 'Actual'), ...halves(nov, 'fp:2026-11', 'P&L forecast', 'forecast'),
  ];
  const lines: StatementLine[] = [
    { id: 'dep', label: 'Deposit received', code: '300-0000', kind: 'row', depth: 1, cells: { 'up:2026-12:D': { amountSen: 4_000, pct: null } } },
    { id: 'adv', label: 'Supplier advances', code: '330-0000', kind: 'row', depth: 1, cells: { 'fp:2026-12:S': { amountSen: 300, pct: null } }, spans: Object.fromEntries(cols.slice(1).filter((_, i) => i % 2 === 0).map((c) => [c.key, 2])) },
  ];
  const ruleOf = (el: Element): string => (/monthRule/.test(el.className) ? 'month' : /groupRule/.test(el.className) ? 'kind' : /partRule/.test(el.className) ? 'part' : '');

  test('three rows of headings: the month once over all its columns, its kinds in their colours, then the two parts', () => {
    render(<Grid columns={cols} lines={lines} />);
    const rows = [...screen.getAllByRole('rowgroup')[0]!.querySelectorAll('tr')].map((tr) => [...tr.querySelectorAll('th')]);
    expect(rows).toHaveLength(3);
    expect(rows[0]!.map((h) => [h.textContent, h.getAttribute('colspan'), h.getAttribute('rowspan')])).toEqual([
      ['Account', null, '3'], ['Total2 months%', null, '3'], ['Dec 2026to 2026/12/28 *', '6', null], ['Nov 2026', '4', null],
    ]);
    expect(rows[1]!.map((h) => [h.textContent, h.getAttribute('colspan'), h.getAttribute('data-tint')])).toEqual([
      ['Actual', '2', null], ['Upcoming', '2', 'upcoming'], ['P&L forecast', '2', 'forecast'], ['Actual', '2', null], ['P&L forecast', '2', 'forecast'],
    ]);
    expect(rows[2]!.map((h) => h.textContent)).toEqual(Array.from({ length: 5 }, () => ['Settlement', 'Deposit']).flat());
  });

  test('the firmest line and the band go by the month, all the way down; a figure names its month and its kind', () => {
    render(<Grid columns={cols} lines={lines} />);
    const rows = [...screen.getAllByRole('rowgroup')[0]!.querySelectorAll('tr')].map((tr) => [...tr.querySelectorAll('th')]);
    expect(rows[0]!.slice(2).map(ruleOf)).toEqual(['month', '']);
    expect(rows[1]!.map(ruleOf)).toEqual(['kind', 'kind', 'month', 'kind', '']);
    const tds = (name: string) => [...screen.getByText(name).closest('tr')!.querySelectorAll('td')].slice(1);
    const inDec = [true, true, true, true, true, true, false, false, false, false];
    expect(tds('Deposit received').map(ruleOf)).toEqual(['part', 'kind', 'part', 'kind', 'part', 'month', 'part', 'kind', 'part', '']);
    expect(tds('Deposit received').map((td) => /band/.test(td.className))).toEqual(inDec);
    expect(rows[2]!.map((h) => /band/.test(h.className))).toEqual(inDec);
    expect(tds('Supplier advances').map(ruleOf)).toEqual(['kind', 'kind', 'month', 'kind', '']);
    expect(screen.getByRole('button', { name: 'Deposit received · Dec 2026 · Upcoming Deposit' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Supplier advances · Dec 2026 · P&L forecast' })).toBeTruthy();
  });
});

function Grid({ columns, lines }: { columns: StatementColumn[]; lines: StatementLine[] }) {
  const tree = useReportTree('all');
  return (
    <MemoryRouter>
      <StatementTable widthsKey="cf-split" head="Account" columns={columns} lines={lines} shown={lines} level="all" tree={tree} showPct showCodes drillKey="k" ariaLabel="Cash flow" drag={null} />
    </MemoryRouter>
  );
}

describe('hover text a line carries (owner 2026-12-03: the Cash Flow’s SI / SO reference line)', () => {
  test('a line’s hint on its name, a cell’s own title on its figure; a line without either has none', () => {
    const lines: StatementLine[] = [
      { id: 'ref', label: 'For reference', kind: 'memo', depth: 0, hint: 'What the line is.', cells: { '2026-10': { amountSen: 64_000, pct: null, title: '4 sales invoices' } } },
      { id: 'dep', label: 'Deposit received', kind: 'row', depth: 1, cells: { '2026-10': { amountSen: 4_000, pct: null } } },
    ];
    render(<Grid columns={COLS.map((c) => ({ ...c, pct: false }))} lines={lines} />);
    const ref = screen.getByText('For reference').closest('tr')!;
    expect(ref.querySelector('th')!.getAttribute('title')).toBe('What the line is.');
    expect(ref.className).toMatch(/rowMuted/);
    expect([...ref.querySelectorAll('td')].map((td) => [td.textContent, td.getAttribute('title')])).toEqual([['', null], ['640.00', '4 sales invoices'], ['', null]]);
    const dep = screen.getByText('Deposit received').closest('tr')!;
    expect(dep.querySelector('th')!.hasAttribute('title')).toBe(false);
    expect([...dep.querySelectorAll('td')].some((td) => td.hasAttribute('title'))).toBe(false);
  });
});

describe('a figure that is an estimate (owner 2026-12-02: 如果没有amount的话可以自动拿上个月的amount吗？像hookka这样)', () => {
  const ADVERT_NOV = [{ code: '900-A001', name: 'ADVERT', ym: '2026-10', sen: 20_000, fromYm: '2026-09', partly: false, release: null }];

  test('the hover text names the month, the amount and the month it came from, on an account row only', () => {
    const advert = LINES.find((l) => l.id === 'acc:900-A001')!;
    expect(estimateText(ADVERT_NOV, advert)).toBe("Estimate, not posted. Nothing recorded yet, so last month's amount is shown (Oct 2026: 200.00, Sep 2026's amount).");
    expect(estimateText(ADVERT_NOV, LINES.find((l) => l.id === 'cat:ops')!)).toBeNull();
    expect(estimateText(ADVERT_NOV, LINES.find((l) => l.id === 'acc:900-A014')!)).toBeNull();
    expect(estimateText(undefined, advert)).toBeNull();
  });

  test('owner 2026-12-07 (要，照这样做): an account with something recorded that month says the estimate is its payroll teams with nothing recorded', () => {
    const advert = LINES.find((l) => l.id === 'acc:900-A001')!;
    expect(estimateText([{ ...ADVERT_NOV[0]!, partly: true }], advert))
      .toBe("Includes an estimate, not posted: the payroll teams with nothing recorded yet show last month's amount (Oct 2026: 200.00, Sep 2026's amount).");
  });

  test('owner 2026-12-07 (只显示估算): commission estimated by its release says the months whose orders stand in at their Event Commission amounts', () => {
    const advert = LINES.find((l) => l.id === 'acc:900-A001')!;
    const released = [
      { ...ADVERT_NOV[0]!, ym: '2026-09', sen: 5_000, fromYm: '2026-09', partly: true, release: { standIn: ['2026-09'] } },
      { ...ADVERT_NOV[0]!, ym: '2026-10', sen: 7_000, fromYm: '2026-10', partly: false, release: { standIn: ['2026-09', '2026-10'] } },
    ];
    expect(estimateText(released, advert)).toBe('Includes an estimate, not posted: the monthly commission release still to post, worked out from sales so far, orders of Sep 2026 and Oct 2026 at their Event Commission amounts while no commission bill is keyed for them (Sep 2026: 50.00; Oct 2026: 70.00).');
  });

  test('the table shades that one figure and explains it on hover; the rest stay plain', () => {
    function Shaded() {
      const tree = useReportTree('all');
      return (
        <MemoryRouter>
          <StatementTable
            widthsKey="month" head="Account" columns={COLS} lines={LINES} shown={linesVisible(LINES, 'all', tree.open)}
            level="all" tree={tree} showPct showCodes drillKey="k" ariaLabel="P&L"
            estimateOf={(l, c) => (c.key === '2026-10' ? estimateText(ADVERT_NOV, l) : null)}
            drag={null}
          />
        </MemoryRouter>
      );
    }
    const { container } = render(<Shaded />);
    const shaded = [...container.querySelectorAll('td[data-estimate]')];
    expect(shaded).toHaveLength(1);
    expect(shaded[0]!.className).toMatch(/estimate/);
    expect(shaded[0]!.getAttribute('title')).toContain('Oct 2026: 200.00');
    expect(within(screen.getByText('ADVERT').closest('tr')!).getAllByRole('cell').filter((td) => td.hasAttribute('data-estimate'))).toHaveLength(1);
  });
});
