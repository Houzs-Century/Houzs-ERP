/* All departments laid out as the company's P&L prints them, the Total only (owner 2026-12-03:
   「all department 就和overall 一样先吧…就是每个account的 detail」; 2026-12-04: 「all department 我只想看
   total，不要显示每个department的」). Figures from DepartmentPnl.fixture.json.
     • each block, its tree, its total (which opens its accounts' lines); gross profit; net profit;
     • the same product group under sales and under cost of sales are two lines, not one;
     • the Total's figure alone in each line, no department's; the charges between departments come
       out even in the Total, so they are no line of it;
     • PROFIT BEFORE TAX and Taxation only when something is taxed. */

import { describe, expect, test } from 'vitest';
import type { DepartmentsAll, DeptNode } from '../../vendor/scm/lib/department-queries';
import fixture from './DepartmentPnl.fixture.json';
import { allLines, isAllLaidOut } from './departmentPnlAllLines';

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

  test("an older server's reply is not All's shape", () => {
    expect(isAllLaidOut(actual)).toBe(true);
    expect(isAllLaidOut({ departments: [] } as unknown as DepartmentsAll)).toBe(false);
  });
});
