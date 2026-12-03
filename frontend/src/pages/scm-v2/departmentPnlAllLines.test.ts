/* All departments laid out as the Overall P&L prints them (owner 2026-12-03: 「all department
   就和overall 一样先吧…就是每个account的 detail」). Figures from DepartmentPnl.fixture.json.
     • each block, its tree, its total (which opens its accounts' lines; the charges' total, its
       rows right above, opens nothing); gross profit; net profit;
     • the same product group under sales and under cost of sales are two lines, not one;
     • the charges between departments a block of their own, 0 shown in the Total;
     • PROFIT BEFORE TAX and Taxation only when something is taxed;
     • a charge's figure in a column: + where it is paid, - where it pays, nothing elsewhere. */

import { describe, expect, test } from 'vitest';
import type { DepartmentsAll, DeptNode } from '../../vendor/scm/lib/department-queries';
import fixture from './DepartmentPnl.fixture.json';
import { allLines, chargeCells, isAllLaidOut } from './departmentPnlAllLines';

const actual = fixture.allActual as unknown as DepartmentsAll;
const performance = fixture.all as unknown as DepartmentsAll;

describe('allLines', () => {
  test("the Overall P&L's order: each block, its tree and its total; the charges; net profit", () => {
    const { lines } = allLines(actual);
    const top = lines.filter((l) => l.depth === 0).map((l) => l.id);
    expect(top).toEqual([
      'blk:tradingIncome', 'tot:tradingIncome', 'blk:costOfSales', 'tot:costOfSales', 'net:gross', 'blk:otherIncome', 'tot:otherIncome',
      'blk:expenses', 'tot:expenses', 'blk:between', 'tot:between', 'net:net',
    ]);
    expect(lines.filter((l) => l.id.startsWith('tot:')).map((l) => [l.id, l.drill === true])).toEqual([
      ['tot:tradingIncome', true], ['tot:costOfSales', true], ['tot:otherIncome', true], ['tot:expenses', true], ['tot:between', false],
    ]);
    expect(lines.find((l) => l.id === 'expenses|acc:900-R004')).toMatchObject({ kind: 'row', depth: 2, code: '900-R004' });
  });

  test('a total opens every account under its block; a charge stands on its own key', () => {
    const { of } = allLines(actual);
    expect(of.get('tot:tradingIncome')).toEqual({ block: 'tradingIncome', keys: ['501-0000', '503-0000'] });
    expect(of.get('expenses|acc:900-R000')).toEqual({ block: 'expenses', keys: ['900-R004', '900-R005', '900-R009'] });
    expect(of.get('between|charge:ga')).toEqual({ block: 'between', keys: ['charge:ga'] });
  });

  test('the same product group under sales and under cost of sales is two lines', () => {
    const { lines, of } = allLines(performance);
    expect(lines.filter((l) => l.label === 'Bedframe').map((l) => l.id)).toEqual(['tradingIncome|order:bedframe', 'costOfSales|order:bedframe']);
    expect(of.get('costOfSales|order:bedframe')).toEqual({ block: 'costOfSales', keys: ['order:bedframe'] });
  });

  test("a charge shows its 0 in the Total, an empty cell elsewhere stays out; each % is of the company's sales", () => {
    const ga = allLines(actual).lines.find((l) => l.id === 'between|charge:ga')!;
    expect(ga.cells).toEqual({ exhibition: { amountSen: -470_000, pct: -5 }, ga: { amountSen: 470_000, pct: 5 }, total: { amountSen: 0, pct: 0 } });
    const booth = allLines(actual).lines.find((l) => l.id === 'expenses|acc:900-B003')!;
    expect(Object.keys(booth.cells)).toEqual(['exhibition', 'total']);
  });

  test('PROFIT BEFORE TAX and Taxation only when something is taxed', () => {
    const tax: DeptNode = { kind: 'account', id: 'acc:950-0000', label: '950-0000 · TAXATION', code: '950-0000', key: '950-0000', amountSen: 9_000, pct: null, cells: { ga: 9_000, total: 9_000 }, children: [] };
    const { lines } = allLines({ ...actual, blocks: { ...actual.blocks, taxation: [tax] } });
    expect(lines.filter((l) => l.depth === 0).map((l) => l.id).slice(-5)).toEqual(['tot:between', 'net:pbt', 'blk:taxation', 'tot:taxation', 'net:net']);
    expect(allLines(actual).lines.some((l) => l.id === 'net:pbt')).toBe(false);
  });

  test("an older server's reply is not All's shape", () => {
    expect(isAllLaidOut(actual)).toBe(true);
    expect(isAllLaidOut({ departments: [] } as unknown as DepartmentsAll)).toBe(false);
  });
});

describe('chargeCells', () => {
  test('+ in the department paid, - in the one paying, nothing elsewhere', () => {
    const row = actual.betweenRows.find((r) => r.id === 'charge:logistics')!;
    expect(chargeCells(row, 'logistics')).toEqual({ '2026-09': 156_000, '2026-10': 126_000 });
    expect(chargeCells(row, 'operation')).toEqual({ '2026-09': -156_000, '2026-10': -126_000 });
    expect(chargeCells(row, 'exhibition')).toBeNull();
    expect(chargeCells(row, 'total')).toBeNull();
  });
});
