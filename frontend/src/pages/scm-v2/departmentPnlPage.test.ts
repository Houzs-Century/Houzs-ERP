/* What a department's page adds up, and in which columns (owner 2026-12-16: 「showroom PNL 我要
   可以单看一个showroom，或多个showroom」). Figures from DepartmentPnlShowrooms.fixture.json, the
   server's replies for a made-up company of two showrooms (backend/tests/departmentShowrooms.test.ts).
     • at first every showroom is ticked and Others not; the address keeps only what differs;
     • a column per ticked showroom then their Total; one ticked is one column, named; by month the
       Total then each month, the newest leftmost, each split by showroom when asked;
     • the ticked showrooms' figures alone, adding up to the whole Showroom's with all ticked;
     • a row none of the ticked showrooms has is left out; what Others holds while not ticked;
     • its own sales, and what Others holds, wherever the layout has their lines (owner 2026-12-29). */

import { describe, expect, test } from 'vitest';
import { OTHERS, unitMonth, type DepartmentView, type DeptNode } from '../../vendor/scm/lib/department-queries';
import fixture from './DepartmentPnlShowrooms.fixture.json';
import { PNL_READS, eachPnlBlock, senIn, type PnlBlock, type PnlLaid } from '../../vendor/shared/report-laying';
import { monthsIn, namesOf, othersLeftOut, pageColumns, pageFigures, sumIn, tickedOf, tickedParam } from './departmentPnlPage';

const page = fixture.showroom as unknown as DepartmentView;
const rooms = page.showrooms!;
const units = rooms.units;
const [EAST, WEST, REST] = units as [(typeof units)[number], (typeof units)[number], (typeof units)[number]];
const MONTHS = ['2026-09', '2026-10'];
const columnsOf = (over: Partial<Parameters<typeof pageColumns>[0]>) => pageColumns({ months: MONTHS, mode: 'single', split: false, showPct: false, ticked: units, ...over });

describe('the showrooms ticked', () => {
  test('at first every showroom, Others not; what the address names, in the page order; none when it names none', () => {
    expect(tickedOf(null, units)).toEqual([EAST, WEST]);
    expect(tickedOf('others,10', units)).toEqual([EAST, REST]);
    expect(tickedOf('', units)).toEqual([]);
    expect(tickedOf('99', units)).toEqual([EAST, WEST]);
    expect(tickedOf(null, [REST])).toEqual([REST]);
  });

  test('the address keeps the ticks only when they are not as at first', () => {
    expect(tickedParam(['10', '11'], units)).toBeNull();
    expect(tickedParam(['10'], units)).toBe('10');
    expect(tickedParam([], units)).toBe('');
    expect(namesOf([EAST, REST], ' + ')).toBe('Store East + Others');
  });
});

describe('the columns', () => {
  test('whole range: one per ticked showroom, then their Total', () => {
    const { columns, scopes } = columnsOf({ ticked: [EAST, WEST] });
    expect(columns.map((c) => [c.key, c.label, c.sub, c.total ?? false])).toEqual([
      ['T:10', 'Store East', 'Sep 2026 – Oct 2026', false], ['T:11', 'Store West', 'Sep 2026 – Oct 2026', false], ['T', 'Total', 'Sep 2026 – Oct 2026', true],
    ]);
    expect([...scopes]).toEqual([['T:10', { months: MONTHS, units: ['10'] }], ['T:11', { months: MONTHS, units: ['11'] }], ['T', { months: MONTHS, units: ['10', '11'] }]]);
  });

  test('one ticked: one column, its name', () => {
    expect(columnsOf({ ticked: [WEST] }).columns.map((c) => [c.key, c.label])).toEqual([['T', 'Store West']]);
    expect(columnsOf({ ticked: [WEST], mode: 'months', split: true }).columns.map((c) => [c.key, c.label, c.group])).toEqual([['T', 'Total', undefined], ['2026-10', 'Oct 2026', undefined], ['2026-09', 'Sep 2026', undefined]]);
  });

  test('by month: the Total, then each month, the newest leftmost; split, each by showroom then its own total', () => {
    expect(columnsOf({ mode: 'months' }).columns.map((c) => c.key)).toEqual(['T', '2026-10', '2026-09']);
    const { columns, scopes } = columnsOf({ mode: 'months', split: true, ticked: [EAST, WEST] });
    expect(columns.map((c) => [c.group, c.label])).toEqual([
      ['Sep 2026 – Oct 2026', 'Store East'], ['Sep 2026 – Oct 2026', 'Store West'], ['Sep 2026 – Oct 2026', 'Total'],
      ['Oct 2026', 'Store East'], ['Oct 2026', 'Store West'], ['Oct 2026', 'Total'], ['Sep 2026', 'Store East'], ['Sep 2026', 'Store West'], ['Sep 2026', 'Total'],
    ]);
    expect(scopes.get('2026-10:11')).toEqual({ months: ['2026-10'], units: ['11'] });
  });

  test('any other page: one Total, or the Total then each month', () => {
    expect([...columnsOf({ ticked: null }).scopes]).toEqual([['T', { months: MONTHS, units: null }]]);
    expect(columnsOf({ ticked: null, mode: 'months', split: true }).columns.map((c) => [c.key, c.label, c.sub])).toEqual([['T', 'Total', 'Sep 2026 – Oct 2026'], ['2026-10', 'Oct 2026', undefined], ['2026-09', 'Sep 2026', undefined]]);
  });
});

describe('the figures', () => {
  const leaves = (nodes: readonly DeptNode[]): DeptNode[] => nodes.flatMap((n) => (n.children.length > 0 ? leaves(n.children) : [n]));
  const at = (ticked: typeof units) => ({ months: MONTHS, units: ticked.map((u) => u.key) });

  test('all ticked is the whole Showroom, figure by figure; the showrooms add up', () => {
    const whole = pageFigures(page, null, []);
    const all = pageFigures(page, rooms, units);
    for (const figure of ['salesSen', 'costOfSalesSen', 'grossSen', 'otherIncomeSen', 'expensesSen', 'betweenSen', 'netSen'] as const) {
      const sen = sumIn(all.of((m) => m[figure]), at(units));
      expect(sen, figure).toBe(sumIn(whole.of((m) => m[figure]), { months: MONTHS, units: null }));
      expect(units.reduce((t, u) => t + sumIn(all.of((m) => m[figure]), at([u])), 0), figure).toBe(sen);
    }
    const net = (ticked: typeof units) => sumIn(all.of((m) => m.netSen), at(ticked));
    expect([net([EAST]), net([WEST]), net([REST])]).toEqual([347_990, 304_860, -52_241]);
    expect([whole.name, all.name]).toEqual(['Showroom', 'Showroom']);
    expect(all.orders).toEqual(page.orders);
  });

  test('one showroom: its own rows and orders, named', () => {
    const west = pageFigures(page, rooms, [WEST]);
    expect(west.name).toBe('Store West');
    expect(leaves(west.tree.tradingIncome).map((n) => n.label)).toEqual(['Bedframe']);
    expect(leaves(west.tree.expenses).map((n) => n.code)).toEqual(['900-A001', '900-T009', '900-U001']);
    expect(west.tree.otherIncome).toEqual([]);
    expect(west.orders).toEqual({ counted: 1, notDelivered: rooms.orders['11']!.notDelivered });
    expect(monthsIn(leaves(west.tree.expenses)[0]!.cells!, at([WEST]))).toEqual({ '2026-09': 0, '2026-10': 7_000 });
  });

  test('an estimate counts as the page\'s only when a ticked showroom holds it', () => {
    const estimated = { ...page, showrooms: { ...rooms, estimated: { '900-A001': { [unitMonth('11', '2026-10')]: 7_000 } } } };
    expect([[EAST], [WEST]].map((ticked) => pageFigures(estimated, estimated.showrooms, ticked).anyEstimate)).toEqual([false, true]);
  });

  test("its own sales and what Others holds are the same with their lines in another block, and a block's rows follow", () => {
    const into = (n: DeptNode, from: PnlBlock, to: PnlBlock): DeptNode => ({
      ...n, amountSen: senIn(n.amountSen, from, to), cells: Object.fromEntries(Object.entries(n.cells ?? {}).map(([k, sen]) => [k, senIn(sen, from, to)])),
      ...(n.children.length > 0 ? { children: n.children.map((k) => into(k, from, to)) } : { home: from }),
    });
    /** Every line of the sales among the other income, and of the expenses under Cost of sales. */
    const moved = (tree: PnlLaid): PnlLaid => eachPnlBlock((b) => (b === 'tradingIncome' || b === 'expenses' ? []
      : [...tree[b], ...(b === 'otherIncome' ? tree.tradingIncome.map((n) => into(n, 'tradingIncome', b)) : b === 'costOfSales' ? tree.expenses.map((n) => into(n, 'expenses', b)) : [])]));
    const there = { ...rooms, tree: moved(rooms.tree) };
    expect([PNL_READS.tradingIncome, PNL_READS.expenses]).toEqual([PNL_READS.otherIncome, PNL_READS.costOfSales]);
    expect(pageFigures({ ...page, tree: moved(page.tree) }, null, []).sales).toEqual(pageFigures(page, null, []).sales);
    expect(pageFigures(page, there, [WEST]).sales).toEqual(pageFigures(page, rooms, [WEST]).sales);
    expect(leaves(pageFigures(page, there, [WEST]).tree.costOfSales).map((n) => n.code ?? n.key).filter((k) => k?.startsWith('900-'))).toEqual(['900-A001', '900-T009', '900-U001']);
    expect(othersLeftOut(there, [EAST])).toEqual(othersLeftOut(rooms, [EAST]));
  });

  test('what Others holds is said while it is not ticked, and only then', () => {
    expect(othersLeftOut(rooms, [EAST])).toEqual({ expensesSen: 69_041, otherIncomeSen: 0 });
    expect(othersLeftOut(rooms, [EAST, REST])).toBeNull();
    expect(othersLeftOut({ ...rooms, perMonth: rooms.perMonth.filter((m) => m.unit !== OTHERS) }, [EAST])).toBeNull();
  });
});
