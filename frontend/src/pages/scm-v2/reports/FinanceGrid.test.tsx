/* The finance table's levels, and its figures typed in place (owner 2026-12-21: 「也要可以有level，总之就是actual PNL
   有的function forecast actual ， forecast performance 都要有」), and the file each table makes (logisticsColumns gridSheet). */

import { readFileSync } from 'node:fs';
import { useLayoutEffect } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, test, vi } from 'vitest';
const { paper } = vi.hoisted(() => ({ paper: { rows: [] as string[] } }));
vi.mock('../../../lib/printFrame', () => ({
  printFrameAs: (frame: HTMLIFrameElement) => { paper.rows = [...frame.contentDocument!.querySelectorAll('tr')].map((tr) => tr.textContent!.trim()); },
}));
import { noteReturn } from '../../../lib/returnState';
import { sheetWithTotalsBelow } from '../../../vendor/scm/lib/report-sheet';
import { gridSheet } from '../logisticsColumns';
import { useReportTree, type Level } from '../ReportLayoutTree';
import { FinanceGrid, type GridColumn, type GridFigure, type GridRow } from './FinanceGrid';

const COLUMNS: GridColumn[] = [{ key: 'T', label: 'Total', kind: 'money', width: 130, total: true }, { key: '2026-12', label: 'Dec 2026', kind: 'money', width: 120 }];
const both = (sen: number) => ({ T: sen, '2026-12': sen });
const ROWS: GridRow[] = [
  {
    id: 'expenses', label: 'EXPENSES', totalLabel: 'Total expenses', kind: 'block', cells: both(60_000), kids: [
      {
        id: 'staff', label: 'STAFF', totalLabel: 'Total STAFF', cells: both(50_000), kids: [
          { id: 'salary', label: 'Salary', cells: both(40_000) },
          { id: 'welfare', label: 'WELFARE', totalLabel: null, cells: both(10_000), kids: [{ id: 'meals', label: 'Meals', cells: both(10_000) }] },
        ],
      },
      { id: 'rent', label: 'Rent', cells: both(10_000) },
    ],
  },
  { id: 'net', label: 'PROFIT', kind: 'final', cells: both(-60_000) },
];

function Levelled({ level, rows = ROWS, columns = COLUMNS }: { level: Level; rows?: GridRow[]; columns?: GridColumn[] }) {
  const { open, toggle } = useReportTree(level);
  return <FinanceGrid layoutKey="test" nameColumn={{ label: 'Account', width: 300 }} columns={columns} rows={rows} fold={{ level, open, toggle }} title="Test" ariaLabel="Test" />;
}
const css = readFileSync('src/pages/scm-v2/reports/FinanceGrid.module.css', 'utf8');
const cssRule = (selector: string): string => css.split(`\n${selector} {`)[1]?.split('}')[0] ?? '';
const names = () => within(screen.getByRole('table', { name: 'Test' })).getAllByRole('row').slice(1).map((tr) => within(tr).getAllByRole('cell')[0]!.textContent);
const rowOf = (label: string) => screen.getByText(label, { selector: 'span[title]' }).closest('tr')!;

beforeEach(() => window.localStorage.clear());

describe('levels', () => {
  test('L1 stops at the groups under each block, L2 one deeper, All opens every one; a group folded keeps its figure on its own line', () => {
    const { rerender } = render(<Levelled level={1} />);
    expect(names()).toEqual(['EXPENSES', 'STAFF', 'Rent', 'Total expenses', 'PROFIT']);
    expect(rowOf('STAFF').textContent).toBe('STAFF500.00500.00');
    rerender(<Levelled level={2} />);
    expect(names()).toEqual(['EXPENSES', 'STAFF', 'Salary', 'WELFARE', 'Total STAFF', 'Rent', 'Total expenses', 'PROFIT']);
    expect(rowOf('STAFF').textContent).toBe('STAFF');
    rerender(<Levelled level="all" />);
    expect(names()).toEqual(['EXPENSES', 'STAFF', 'Salary', 'WELFARE', 'Meals', 'Total STAFF', 'Rent', 'Total expenses', 'PROFIT']);
  });

  test('a group is opened or closed by hand past the level; a new level takes them all again', () => {
    const { rerender } = render(<Levelled level={1} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open STAFF' }));
    expect(names()).toContain('Salary');
    fireEvent.click(screen.getByRole('button', { name: 'Close EXPENSES' }));
    expect(names()).toEqual(['EXPENSES', 'PROFIT']);
    rerender(<Levelled level={2} />);
    expect(names()).toContain('Salary');
  });

  test('the file folds as the screen does, and an open group prints one total', () => {
    const at = (level: Level, open: Record<string, boolean>) => sheetWithTotalsBelow(gridSheet({
      title: 'Test', subtitle: '', period: 'Dec 2026', nameLabel: 'Account', columns: COLUMNS, rows: ROWS, showPct: false, fold: { level, open, toggle: () => undefined },
    })).tables[0]!.rows.map((r) => `${r.depth} ${r.label} ${r.cells.join(' ')}`.trim());
    expect(at(1, {})).toEqual(['0 EXPENSES', '1 STAFF 50000 50000', '1 Rent 10000 10000', '0 Total expenses 60000 60000', '0 PROFIT -60000 -60000']);
    expect(at(1, { expenses: false })).toEqual(['0 EXPENSES 60000 60000', '0 PROFIT -60000 -60000']);
    expect(at('all', {})).toEqual([
      '0 EXPENSES', '1 STAFF', '2 Salary 40000 40000', '2 WELFARE', '3 Meals 10000 10000', '1 Total STAFF 50000 50000', '1 Rent 10000 10000', '0 Total expenses 60000 60000',
      '0 PROFIT -60000 -60000',
    ]);
  });
});

describe('a figure typed in place', () => {
  const typed = (sen: number, onChange: (v: string) => void): GridFigure => ({
    sen, look: null, title: null, boxes: <input type="text" aria-label="Dec 2026 salary" value={sen / 100} onChange={(e) => onChange(e.target.value)} />,
  });
  const rows = (onChange: (v: string) => void): GridRow[] => [
    {
      id: 'salary', label: 'Salary', cells: { T: 40_000, '2026-12': typed(40_000, onChange) }, lead: <button type="button">Suppliers</button>,
      detail: (col) => <section aria-label={`Behind ${col}`}>behind</section>,
      under: [{ id: 'sup', label: 'A supplier', cells: { T: 5_000, '2026-12': 5_000 } }, { id: 'add', label: 'Add a supplier', screenOnly: true, cells: {} }],
    },
    { id: 'avg', label: 'Rent', cells: { '2026-12': { sen: 10_000, look: 'average', title: 'The 3-month average', boxes: null } } },
  ];

  test('its box stands in the cell, its figure counts in the file; the button beside it and the plain figure open what is behind them', () => {
    const type = vi.fn();
    render(<Levelled level="all" rows={rows(type)} />);
    fireEvent.change(screen.getByLabelText('Dec 2026 salary'), { target: { value: '450' } });
    expect(type).toHaveBeenCalledWith('450');
    const source = screen.getByRole('button', { name: 'Where Salary, Dec 2026 comes from' });
    expect(source.tabIndex).toBe(-1);
    fireEvent.click(source);
    expect(screen.getByRole('region', { name: 'Behind 2026-12' })).toBeTruthy();
    fireEvent.click(within(rowOf('Salary')).getByRole('button', { name: '400.00' }));
    expect(screen.getByRole('region', { name: 'Behind T' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Behind 2026-12' })).toBeNull();
    expect(names()).toEqual(['SuppliersSalary', 'behind', 'A supplier', 'Add a supplier', 'Rent']);
    expect(within(rowOf('Rent')).getByTitle('The 3-month average').textContent).toBe('100.00');
    const file = gridSheet({ title: 'Test', subtitle: '', period: '', nameLabel: '', columns: COLUMNS, rows: rows(type), showPct: false, fold: null }).tables[0]!.rows;
    expect(file.map((r) => [r.depth, r.label, ...r.cells])).toEqual([[0, 'Salary', 40_000, 40_000], [1, 'A supplier', 5_000, 5_000], [0, 'Rent', '', 10_000]]);
  });

  test("what is behind a figure is drawn into a box already measured, so on the way back its columns are as wide as they were (owner 2026-12-29: 退回也是退回从哪里打开)", () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(900);
    window.sessionStorage.clear();
    const boxAtFirst: string[] = [];
    function Behind() {
      useLayoutEffect(() => {
        boxAtFirst.push(document.querySelector<HTMLElement>('[style*="--fg-visible"]')?.style.getPropertyValue('--fg-visible') ?? 'not measured');
      }, []);
      return <section aria-label="Behind">behind</section>;
    }
    const withLines: GridRow[] = [{ id: 'rent', label: 'Rent', cells: both(10_000), detail: () => <Behind /> }];
    const page = render(<Levelled level="all" rows={withLines} />);
    fireEvent.click(within(rowOf('Rent')).getAllByRole('button', { name: '100.00' })[0]!);
    noteReturn();
    page.unmount();
    boxAtFirst.length = 0;
    render(<Levelled level="all" rows={withLines} />);
    expect(screen.getByRole('region', { name: 'Behind' })).toBeTruthy();
    expect(boxAtFirst).toEqual(['900px']);
    width.mockRestore();
  });

  test('typing in a box keeps it in hand while rows come and go above it', () => {
    const view = render(<Levelled level="all" rows={[ROWS[1]!, ...rows(vi.fn())]} />);
    const box = screen.getByLabelText('Dec 2026 salary');
    box.focus();
    view.rerender(<Levelled level="all" rows={[{ id: 'new', label: 'New', cells: both(1) }, ROWS[1]!, ...rows(vi.fn())]} />);
    expect(screen.getByLabelText('Dec 2026 salary')).toBe(box);
    expect(document.activeElement).toBe(box);
  });

  test('months of one width are dragged together; what a heading holds beside its name is not a column of its own', () => {
    const months: GridColumn[] = ['2026-12', '2027-01'].map((key) => ({ key, label: key, kind: 'money', width: 200, widthKey: 'month', tools: <button type="button">Auto {key}</button> }));
    render(<Levelled level="all" columns={months} rows={[{ id: 'a', label: 'A', cells: {} }]} />);
    const table = screen.getByRole('table', { name: 'Test' });
    const widths = () => [...table.querySelectorAll('col')].map((c) => c.style.width);
    expect(widths()).toEqual(['300px', '200px', '200px']);
    expect(screen.getByRole('button', { name: 'Auto 2027-01' })).toBeTruthy();
    const handle = table.querySelectorAll('th')[2]!.querySelector('span[aria-hidden]')!;
    fireEvent(handle, new MouseEvent('pointerdown', { bubbles: true, clientX: 100 }));
    fireEvent(window, new MouseEvent('pointermove', { clientX: 130 }));
    fireEvent(window, new MouseEvent('pointerup'));
    expect(widths()).toEqual(['300px', '230px', '230px']);
  });
});

describe('lines between columns', () => {
  test('a group closes with a line down its last column, header and figures alike; a soft line parts the columns inside it (owner 2026-12-22: 「线条这些弄好来」)', () => {
    const columns: GridColumn[] = [
      { key: 'A', label: 'Actual', group: 'Dec 2026', kind: 'money', width: 120, softEdge: true },
      { key: 'F', label: 'Forecast', group: 'Dec 2026', kind: 'money', width: 120, softEdge: true },
      { key: 'D', label: 'Difference', group: 'Dec 2026', kind: 'money', width: 120, edge: true },
      { key: 'J', label: 'Jan 2027', kind: 'money', width: 120 },
    ];
    render(<Levelled level="all" columns={columns} rows={[{ id: 'a', label: 'A', cells: { A: 100, F: 100, D: 0, J: 100 } }]} />);
    const table = screen.getByRole('table', { name: 'Test' });
    const lineOf = (el: Element) => (/colSoftEdge/.test(el.className) ? 'soft' : /colEdge/.test(el.className) ? 'line' : 'none');
    expect(['A', 'F', 'D', 'J'].map((k) => lineOf(table.querySelector(`th[data-col="${k}"]`)!))).toEqual(['soft', 'soft', 'line', 'none']);
    expect(['A', 'F', 'D', 'J'].map((k) => lineOf(table.querySelector(`td[data-col="${k}"]`)!))).toEqual(['soft', 'soft', 'line', 'none']);
    expect(lineOf(screen.getByRole('columnheader', { name: 'Dec 2026' }))).toBe('line');
  });

  test("a column's colour runs down its heading and its figures; a column without one stays plain (owner 2026-12-22: 「帮我用颜色区分吧」)", () => {
    const columns: GridColumn[] = [
      { key: 'A', label: 'Actual', group: 'Dec 2026', kind: 'money', width: 120 },
      { key: 'F', label: 'Forecast', group: 'Dec 2026', kind: 'money', width: 120, tint: 'forecast' },
      { key: 'D', label: 'Difference', group: 'Dec 2026', kind: 'money', width: 120, tint: 'difference' },
    ];
    render(<Levelled level="all" columns={columns} rows={[{ id: 'a', label: 'A', cells: { A: 100, F: 100, D: 0 } }]} />);
    const table = screen.getByRole('table', { name: 'Test' });
    expect(['A', 'F', 'D'].map((k) => table.querySelector(`th[data-col="${k}"]`)!.getAttribute('data-tint'))).toEqual([null, 'forecast', 'difference']);
    expect(['A', 'F', 'D'].map((k) => table.querySelector(`td[data-col="${k}"]`)!.getAttribute('data-tint'))).toEqual([null, 'forecast', 'difference']);
    expect(screen.getByRole('columnheader', { name: 'Dec 2026' }).getAttribute('data-tint')).toBeNull();
  });
});

describe("a month over its showrooms (owner 2026-12-29: 「应该是一个 showroom 就一个 column 吧，然后才会有 monthly total」)", () => {
  const under = (key: string, group: string, more: Partial<GridColumn> = {}): GridColumn[] => [
    { key: `${key}A`, label: 'Actual', over: 'Nov 2026', group, kind: 'money', width: 120, softEdge: true, ...more },
    { key: `${key}D`, label: 'Difference', over: 'Nov 2026', group, kind: 'money', width: 120, edge: true, noPct: true, ...more },
  ];
  const columns: GridColumn[] = [
    ...under('n', 'North'), ...under('t', 'Total', { total: true }),
    { key: 'nx', label: 'North', over: 'Dec 2026', kind: 'money', width: 120, softEdge: true }, { key: 'tx', label: 'Total', over: 'Dec 2026', kind: 'money', width: 120, total: true, edge: true },
  ];
  const rent: GridRow = {
    id: 'rent', label: 'Rent', cells: Object.fromEntries(columns.map((c, i) => [c.key, (i + 1) * 100])), pct: Object.fromEntries(columns.map((c) => [c.key, 10])),
    detail: (key) => <section aria-label={`Behind ${key}`}>behind</section>,
  };
  const draw = () => render(<FinanceGrid layoutKey="over" nameColumn={{ label: 'Account', width: 300 }} columns={columns} rows={[rent]} fold={null} showPct title="Test" ariaLabel="Test" />);
  const heads = () => [...screen.getByRole('table', { name: 'Test' }).querySelectorAll<HTMLTableRowElement>('thead tr')].map((tr) => [...tr.cells].map((th) => [th.textContent, th.colSpan, th.rowSpan]));

  test('its name, then the showrooms, then the columns of each; the account runs down all three', () => {
    draw();
    expect(heads()).toEqual([
      [['Account', 1, 3], ['Nov 2026', 4, 1], ['Dec 2026', 2, 1]],
      [['North', 2, 1], ['Total', 2, 1], ['North', 1, 2], ['Total', 1, 2]],
      [['Actual', 1, 1], ['Difference', 1, 1], ['Actual', 1, 1], ['Difference', 1, 1]],
    ]);
    const lines = [...screen.getByRole('table', { name: 'Test' }).querySelectorAll('thead tr')[1]!.querySelectorAll('th')].map((th) => /colEdge/.test(th.className) && !/colSoftEdge/.test(th.className));
    expect(lines).toEqual([true, true, false, true]);
  });

  test('a figure says the month and the showroom it is under, and a column of no % keeps no place for one', () => {
    draw();
    fireEvent.click(within(rowOf('Rent')).getByRole('button', { name: '2.00' }));
    expect(screen.getByRole('region', { name: 'Behind nD' })).toBeTruthy();
    expect([...rowOf('Rent').querySelectorAll('td[data-col]')].slice(1).map((td) => td.textContent)).toEqual(['1.0010.0%', '2.00', '3.0010.0%', '4.00', '5.0010.0%', '6.0010.0%']);
    fireEvent.contextMenu(screen.getAllByRole('columnheader', { name: 'Actual' })[0]!);
    expect(screen.getAllByRole('checkbox').map((x) => x.closest('label')!.textContent)).toEqual([
      'Nov 2026 · North · Actual', 'Nov 2026 · North · Difference', 'Nov 2026 · Total · Actual', 'Nov 2026 · Total · Difference', 'Dec 2026 · North', 'Dec 2026 · Total',
    ]);
  });

  test('its headings stay in sight down the table, whose box ends on the screen with what is written under it; any other table is as tall as its rows', () => {
    draw();
    const box = screen.getByRole('table', { name: 'Test' }).parentElement!;
    expect(box.className).toMatch(/headStays/);
    expect(box.textContent).toContain('Drag a header edge to set its width');
    expect(cssRule('.headStays')).toMatch(/max-height:[^;]*var\(--page-header-offset/);
    expect(cssRule('.headStays > table > thead')).toMatch(/position: sticky; top: 0;/);
    cleanup();
    render(<FinanceGrid layoutKey="over" nameColumn={{ label: 'Account', width: 300 }} columns={columns.map((c) => ({ ...c, over: undefined }))} rows={[rent]} fold={null} showPct title="Test" ariaLabel="Test" />);
    const plain = screen.getByRole('table', { name: 'Test' }).parentElement!;
    expect(plain.className).not.toMatch(/headStays/);
    expect(plain.textContent).not.toContain('Drag a header edge');
    expect(screen.getByText(/Drag a header edge to set its width/)).toBeTruthy();
  });

  test('the wheel turned down over it moves the page first, until the table fills the screen; every other turn, and every other table, is left to the browser', () => {
    const page = document.body.appendChild(document.createElement('main'));
    page.style.overflowY = 'auto';
    for (const [k, v] of Object.entries({ scrollHeight: 1_260, clientHeight: 950 })) Object.defineProperty(page, k, { value: v });
    const turned = (turn: WheelEventInit) => {
      const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, ...turn });
      rowOf('Rent').dispatchEvent(e);
      return [page.scrollTop, e.defaultPrevented];
    };
    const grid = (over: boolean) => (
      <FinanceGrid layoutKey="over" nameColumn={{ label: 'Account', width: 300 }} columns={over ? columns : columns.map((c) => ({ ...c, over: undefined }))} rows={[rent]} fold={null} showPct title="Test" ariaLabel="Test" />
    );
    const { rerender } = render(grid(true), { container: page });
    expect([turned({ deltaY: 100 }), turned({ deltaY: 200, deltaX: 20 })]).toEqual([[100, true], [300, true]]);
    expect([turned({ deltaY: -100 }), turned({ deltaY: 100, shiftKey: true }), turned({ deltaY: 100, ctrlKey: true }), turned({ deltaY: 5, deltaX: 40 })]).toEqual(Array(4).fill([300, false]));
    page.scrollTop = 310;
    expect(turned({ deltaY: 100 })).toEqual([310, false]);
    page.scrollTop = 0;
    rerender(grid(false));
    expect(turned({ deltaY: 100 })).toEqual([0, false]);
  });

  test('the file keeps the headings, each over its own columns', () => {
    const { columns: file, rows } = gridSheet({ title: 'Test', subtitle: '', period: '', nameLabel: '', columns, rows: [rent], showPct: true, fold: null }).tables[0]!;
    expect(file.map((c) => [c.over, c.group, c.label])).toEqual([
      ...['North', 'Total'].flatMap((group) => ['Actual', '%', 'Difference'].map((label) => ['Nov 2026', group, label])), ...['North', '%', 'Total', '%'].map((label) => ['Dec 2026', undefined, label]),
    ]);
    expect(rows[0]!.cells).toEqual([100, 10, 200, 300, 10, 400, 500, 10, 600, 10]);
  });
});

describe('Print table', () => {
  test('a typed figure prints as its text, a box left empty as what it shows; the ticks, the buttons and the rows for the screen stay off the paper', () => {
    const box = (value: string, placeholder: string): GridFigure => ({
      sen: 0, look: null, title: null, boxes: <input type="text" aria-label={`box ${value || placeholder}`} value={value} placeholder={placeholder} readOnly />,
    });
    const columns: GridColumn[] = [{ key: '2026-12', label: 'Dec 2026', kind: 'money', width: 200, tools: <label><input type="checkbox" defaultChecked />Auto</label> }];
    render(<Levelled level="all" columns={columns} rows={[
      { id: 'a', label: 'Typed', cells: { '2026-12': box('450', '') }, detail: () => <p>behind</p> },
      { id: 'b', label: 'Left', cells: { '2026-12': box('', '1,200.00') } },
      { id: 'c', label: 'Add a supplier', screenOnly: true, cells: {} },
    ]} />);
    fireEvent.contextMenu(screen.getByRole('columnheader', { name: /Dec 2026/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Print table' }));
    expect(paper.rows).toEqual(['AccountDec 2026', 'Typed450', 'Left1,200.00']);
  });
});
