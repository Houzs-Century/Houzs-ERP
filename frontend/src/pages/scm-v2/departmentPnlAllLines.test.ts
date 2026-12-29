/* All departments laid out as the company's P&L prints them, the Total only (owner 2026-12-03:
   「all department 就和overall 一样先吧…就是每个account的 detail」; 2026-12-04: 「all department 我只想看
   total，不要显示每个department的」). Figures from DepartmentPnl.fixture.json.
     • each block, its tree, its total (which opens its accounts' lines); gross profit; net profit;
     • the same product group under sales and under cost of sales are two lines, not one;
     • the Total's figure alone in each line, no department's; the charges between departments come
       out even in the Total, so they are no line of it;
     • PROFIT BEFORE TAX and Taxation only when something is taxed;
     • a line the layout has in another block says whose it is, and every % stays of the company's own sales (owner
       2026-12-29: 「PNL 大组拖着大组分类可以做了」);
     • by month (owner 2026-12-08: 「为什么all department 没有by month?」): each read's Total in a column of
       its own, each % of its own column's sales, a line only some months hold placed where they put it. */

import { describe, expect, test } from 'vitest';
import type { DepartmentsAll, DeptNode } from '../../vendor/scm/lib/department-queries';
import fixture from './DepartmentPnl.fixture.json';
import { allLines, allLinesBy, isAllLaidOut } from './departmentPnlAllLines';

const actual = fixture.allActual as unknown as DepartmentsAll;
const performance = fixture.all as unknown as DepartmentsAll;

describe('allLines', () => {
  test("the P&L's order: each block, its tree and its total; net profit — no charges between departments", () => {
    const { lines } = allLines(actual);
    const top = lines.filter((l) => l.depth === 0).map((l) => l.id);
    expect(top).toEqual([
      'blk:tradingIncome', 'tot:tradingIncome', 'blk:costOfSales', 'tot:costOfSales', 'net:gross', 'blk:otherIncome', 'tot:otherIncome',
      'blk:expenses', 'tot:expenses', 'net:net',
    ]);
    expect(lines.some((l) => l.id.startsWith('between|'))).toBe(false);
    expect(lines.filter((l) => l.id.startsWith('tot:')).map((l) => [l.id, l.drill === true])).toEqual([
      ['tot:tradingIncome', true], ['tot:costOfSales', true], ['tot:otherIncome', true], ['tot:expenses', true],
    ]);
    expect(lines.find((l) => l.id === 'expenses|acc:900-R004')).toMatchObject({ kind: 'row', depth: 2, code: '900-R004' });
  });

  test('a total opens every account under its block', () => {
    const { of } = allLines(actual);
    expect(of.get('tot:tradingIncome')).toEqual({ block: 'tradingIncome', keys: ['501-0000', '503-0000'] });
    expect(of.get('expenses|acc:900-R000')).toEqual({ block: 'expenses', keys: ['900-R004', '900-R005', '900-R009'] });
  });

  test('the same product group under sales and under cost of sales is two lines', () => {
    const { lines, of } = allLines(performance);
    expect(lines.filter((l) => l.label === 'Bedframe').map((l) => l.id)).toEqual(['tradingIncome|order:bedframe', 'costOfSales|order:bedframe']);
    expect(of.get('costOfSales|order:bedframe')).toEqual({ block: 'costOfSales', keys: ['order:bedframe'] });
  });

  test("the Total's figure alone in each line, an empty one left out; each % is of the company's sales", () => {
    const booth = allLines(actual).lines.find((l) => l.id === 'expenses|acc:900-B003')!;
    expect(booth.cells).toEqual({ total: { amountSen: 850_000, pct: 9 } });
    for (const l of allLines(performance).lines) expect(Object.keys(l.cells).filter((k) => k !== 'total'), l.id).toEqual([]);
    expect(allLines(performance).lines.find((l) => l.id === 'net:net')!.cells).toEqual({ total: { amountSen: -337_500, pct: -7.8 } });
  });

  test('PROFIT BEFORE TAX and Taxation only when something is taxed', () => {
    const tax: DeptNode = { kind: 'account', id: 'acc:950-0000', label: '950-0000 · TAXATION', code: '950-0000', key: '950-0000', amountSen: 9_000, pct: null, cells: { ga: 9_000, total: 9_000 }, children: [] };
    const { lines } = allLines({ ...actual, blocks: { ...actual.blocks, taxation: [tax] } });
    expect(lines.filter((l) => l.depth === 0).map((l) => l.id).slice(-5)).toEqual(['tot:expenses', 'net:pbt', 'blk:taxation', 'tot:taxation', 'net:net']);
    expect(allLines(actual).lines.some((l) => l.id === 'net:pbt')).toBe(false);
  });

  test("a line the layout has in another block stands there and says whose it is, and every % stays of the company's own sales; a tax among the expenses keeps Taxation shown, to take it back", () => {
    const [bedframe, ...others] = performance.blocks.tradingIncome;
    const cost: DeptNode = { kind: 'account', id: 'acc:900-Z001', label: '900-Z001 · MOVED', code: '900-Z001', key: '900-Z001', amountSen: -43_000, pct: null, cells: { total: -43_000 }, children: [], home: 'expenses' };
    const { lines, of } = allLines({
      ...performance, blocks: { ...performance.blocks, tradingIncome: others, otherIncome: [...performance.blocks.otherIncome, cost, { ...bedframe!, home: 'tradingIncome' }] },
    });
    expect(lines.find((l) => l.id === 'otherIncome|acc:900-Z001')).toMatchObject({ home: 'expenses', cells: { total: { amountSen: -43_000, pct: -1 } } });
    expect(of.get('tot:otherIncome')!.keys.slice(-2)).toEqual(['900-Z001', 'order:bedframe']);
    expect(lines.find((l) => l.id === 'net:net')).toEqual(allLines(performance).lines.find((l) => l.id === 'net:net'));
    const tax: DeptNode = { ...cost, id: 'acc:950-0000', code: '950-0000', key: '950-0000', home: 'taxation' };
    const taxed = allLines({ ...actual, blocks: { ...actual.blocks, expenses: [...actual.blocks.expenses, tax] } });
    expect(taxed.lines.filter((l) => l.depth === 0).map((l) => l.id).slice(-5)).toEqual(['tot:expenses', 'net:pbt', 'blk:taxation', 'tot:taxation', 'net:net']);
  });

  test("owner 2026-12-16 (fairs told apart from the showrooms): departments' parts that come to nothing are no row of the Total, nor a category left with none", () => {
    const moved: DeptNode = { kind: 'account', id: 'acc:900-Z001', label: '900-Z001 · MOVED', code: '900-Z001', key: '900-Z001', amountSen: 0, pct: null, cells: { exhibition: 5_000, ga: -5_000, total: 0 }, children: [] };
    const empty: DeptNode = { kind: 'category', id: 'cat:moved', label: 'MOVED ONES', amountSen: 0, pct: null, cells: { total: 0 }, children: [{ ...moved, id: 'acc:900-Z002', code: '900-Z002', key: '900-Z002' }] };
    const laid = allLines({ ...performance, blocks: { ...performance.blocks, expenses: [moved, empty, ...performance.blocks.expenses] } });
    expect(laid.lines.filter((l) => l.id.startsWith('expenses|')).map((l) => l.id)).toEqual(allLines(performance).lines.filter((l) => l.id.startsWith('expenses|')).map((l) => l.id));
    expect(laid.of.has('expenses|acc:900-Z001')).toBe(false);
  });

  test("an older server's reply is not All's shape", () => {
    expect(isAllLaidOut(actual)).toBe(true);
    expect(isAllLaidOut({ departments: [] } as unknown as DepartmentsAll)).toBe(false);
  });
});

describe('allLinesBy', () => {
  const account = (id: string, label: string, sen: number): DeptNode => ({ kind: 'account', id, key: id, label, amountSen: sen, pct: null, cells: { exhibition: sen, total: sen }, children: [] });
  const read = (salesSen: number, expenses: DeptNode[]): DepartmentsAll => {
    const expensesSen = expenses.reduce((t, n) => t + n.amountSen, 0);
    return {
      ...performance,
      blocks: { tradingIncome: [account('order:bedframe', 'Bedframe', salesSen)], costOfSales: [], otherIncome: [], expenses, taxation: [] },
      totals: { total: { tradingIncomeSen: salesSen, costOfSalesSen: 0, grossProfitSen: salesSen, otherIncomeSen: 0, expensesSen, betweenSen: 0, profitBeforeTaxSen: salesSen - expensesSen, taxationSen: 0, netProfitSen: salesSen - expensesSen } },
    };
  };
  const booth = (sen: number) => account('acc:900-B003', '900-B003 · BOOTH SET UP', sen);
  const fix = (sen: number) => account('acc:900-Z001', '900-Z001 · ADJUSTMENT', sen);
  const range = read(3_000_000, [booth(900_000)]);
  const oct = read(2_000_000, [booth(900_000), fix(-10_000)]);
  const sep = read(1_000_000, [fix(10_000)]);
  const laid = allLinesBy([{ key: 'total', p: range }, { key: '2026-10', p: oct }, { key: '2026-09', p: sep }]);
  const cellsOf = (id: string) => laid.lines.find((l) => l.id === id)!.cells;

  test("each read's Total in a column of its own; each % is of its own column's sales", () => {
    expect(cellsOf('tradingIncome|order:bedframe')).toEqual({
      total: { amountSen: 3_000_000, pct: 100 }, '2026-10': { amountSen: 2_000_000, pct: 100 }, '2026-09': { amountSen: 1_000_000, pct: 100 },
    });
    expect(cellsOf('expenses|acc:900-B003')).toEqual({ total: { amountSen: 900_000, pct: 30 }, '2026-10': { amountSen: 900_000, pct: 45 } });
    expect(cellsOf('net:net')).toEqual({
      total: { amountSen: 2_100_000, pct: 70 }, '2026-10': { amountSen: 1_110_000, pct: 55.5 }, '2026-09': { amountSen: 990_000, pct: 99 },
    });
  });

  test('a line that nets to nothing over the range still shows in its months, where its first month puts it', () => {
    expect(cellsOf('expenses|acc:900-Z001')).toEqual({ '2026-10': { amountSen: -10_000, pct: -0.5 }, '2026-09': { amountSen: 10_000, pct: 1 } });
    const ids = laid.lines.map((l) => l.id);
    expect(ids.slice(ids.indexOf('blk:expenses'), ids.indexOf('tot:expenses') + 1)).toEqual(['blk:expenses', 'expenses|acc:900-B003', 'expenses|acc:900-Z001', 'tot:expenses']);
    expect(ids.filter((id) => id === 'expenses|acc:900-Z001')).toHaveLength(1);
    expect(laid.of.get('expenses|acc:900-Z001')).toEqual({ block: 'expenses', keys: ['acc:900-Z001'] });
  });

  test('a group one month alone has goes behind the group before it, not into it', () => {
    const group = (id: string, children: DeptNode[]): DeptNode => ({ kind: 'category', id, label: id, amountSen: 0, pct: null, cells: { total: 1 }, children });
    const months = allLinesBy([
      { key: 'total', p: read(1, [group('pay', [booth(1), account('acc:900-S001', 'SALARY', 2)])]) },
      { key: '2026-10', p: read(1, [group('pay', [booth(1)]), group('office', [fix(3)])]) },
    ]);
    expect(months.lines.filter((l) => l.id.startsWith('expenses|')).map((l) => `${l.depth} ${l.id.slice('expenses|'.length)}`)).toEqual(['1 pay', '2 acc:900-B003', '2 acc:900-S001', '1 office', '2 acc:900-Z001']);
  });
});
