/* The Forecast P&L's Showroom page, side by side (owner 2026-12-29: 「应该是一个 showroom 就一个 column 吧，然后才会有
   monthly total」): the columns under every month and what each adds up, and a line's row across them. How the page draws and
   types them: ForecastActualShowrooms.test.tsx and ForecastPlaces.test.tsx. */
import { describe, expect, test, vi } from 'vitest';
import { compareColumns } from './forecastCompare';
import { columnsByShowroom, detailByShowroom, monthsByShowroom, rowByShowroom } from './forecastShowroomColumns';
import { forecastColumns } from './forecastTable';
import type { PrintedMonth } from './forecastPrinted';
import type { GridColumn } from './reports/FinanceGrid';

const UNITS = [{ key: '11', label: 'North' }, { key: '12', label: 'South' }];
const named = (c: GridColumn) => [c.key, [c.over, c.group, c.label].filter(Boolean).join(' > ')];
const lineAfter = (c: GridColumn) => (c.edge ? 'line' : c.softEdge ? 'soft' : 'none');

describe('the columns', () => {
  const ahead = (mode: 'single' | 'months', months: string[]) => forecastColumns({ months, mode, showPct: true, typing: true, tools: (m) => `Auto ${m}` });

  test('months ahead: under each the showrooms and the Total, each adding up its own months; the range the same, first', () => {
    const { columns, scopes } = columnsByShowroom(ahead('months', ['2026-12', '2027-01']), UNITS, true);
    expect(columns.map(named)).toEqual([
      ['11|T', 'Dec 2026 – Jan 2027 > North'], ['12|T', 'Dec 2026 – Jan 2027 > South'], ['T', 'Dec 2026 – Jan 2027 > Total'],
      ['11|2026-12', 'Dec 2026 > North'], ['12|2026-12', 'Dec 2026 > South'], ['2026-12', 'Dec 2026 > Total'],
      ['11|2027-01', 'Jan 2027 > North'], ['12|2027-01', 'Jan 2027 > South'], ['2027-01', 'Jan 2027 > Total'],
    ]);
    expect(columns.map((c) => scopes.get(c.key))).toEqual([
      ['11|2026-12', '11|2027-01'], ['12|2026-12', '12|2027-01'], ['2026-12', '2027-01'],
      ['11|2026-12'], ['12|2026-12'], ['2026-12'], ['11|2027-01'], ['12|2027-01'], ['2027-01'],
    ]);
  });

  test('the Total alone is no box wide, shaded, with the tools of its month; a line parts one month from the next', () => {
    const month = columnsByShowroom(ahead('months', ['2026-12', '2027-01']), UNITS, true).columns.slice(3, 6);
    expect(month.map((c) => [c.width, c.widthKey, c.total, c.tools, lineAfter(c)])).toEqual([
      [200, 'month', false, undefined, 'soft'], [200, 'month', false, undefined, 'soft'], [172, 'total', true, 'Auto 2026-12', 'line'],
    ]);
  });

  test('the whole range: a column each and the Total, under no heading; one month alone: under its name', () => {
    expect(columnsByShowroom(ahead('single', ['2026-12', '2027-01']), UNITS, true).columns.map((c) => [...named(c), c.sub])).toEqual([
      ['11|T', 'North', 'Dec 2026 – Jan 2027'], ['12|T', 'South', 'Dec 2026 – Jan 2027'], ['T', 'Total', 'Dec 2026 – Jan 2027'],
    ]);
    expect(columnsByShowroom(ahead('months', ['2026-12']), UNITS, true).columns.map(named)).toEqual([
      ['11|2026-12', 'Dec 2026 > North'], ['12|2026-12', 'Dec 2026 > South'], ['2026-12', 'Dec 2026 > Total'],
    ]);
  });

  test('a month beside its Actual: the three of each showroom together, then the three of the Total; a difference has no %', () => {
    const beside = compareColumns({
      past: [{ month: '2026-11', kept: { keptOn: '2026-11-01', rebuilt: false }, typed: false }], ahead: ['2026-12'], current: '2026-12', today: '2026-12-21', showPct: true, typing: true, tools: () => null,
    });
    const { columns, scopes } = columnsByShowroom(beside, UNITS, true);
    const three = (month: string, key: string, unit: string, name: string) =>
      [[`${unit}A:${key}`, `${month} > ${name} > Actual`], [`${unit}${key}`, `${month} > ${name} > Forecast`], [`${unit}D:${key}`, `${month} > ${name} > Difference`]];
    const of = (month: string, key: string) => [...three(month, key, '11|', 'North'), ...three(month, key, '12|', 'South'), ...three(month, key, '', 'Total')];
    expect(columns.map(named)).toEqual([...of('Nov 2026', '2026-11'), ...of('Dec 2026', '2026-12')]);
    expect([scopes.get('12|A:2026-11'), scopes.get('D:2026-12')]).toEqual([['12|A:2026-11'], ['D:2026-12']]);
    const november = columns.slice(0, 9);
    expect(november.map(lineAfter)).toEqual(Array.from({ length: 3 }, () => ['soft', 'soft', 'line']).flat());
    expect(november.map((c) => [c.width, c.noPct ?? false])).toEqual([
      [172, false], [200, false], [120, true], [172, false], [200, false], [120, true], [172, false], [172, false], [120, true],
    ]);
    expect(november.map((c) => c.tint)).toEqual(Array.from({ length: 3 }, () => [undefined, 'forecast', 'difference']).flat());
  });
});

describe('a line across them', () => {
  test("the department's own figures under the Total, each showroom's under its own; a zero is said where its own row says it", () => {
    const line = rowByShowroom('showroom', UNITS, (on) => ({
      showroom: { cells: { '2026-12': 500 }, pct: { '2026-12': 10 }, zeroShows: true },
      11: { cells: { '2026-12': 500 }, pct: { '2026-12': 25 }, estimate: { '2026-12': 'Estimated' } },
      12: { cells: { '2026-12': 0 }, pct: { '2026-12': 0 } },
    })[on]!);
    expect(line).toMatchObject({
      cells: { '2026-12': 500, '11|2026-12': 500, '12|2026-12': null }, pct: { '2026-12': 10, '11|2026-12': 25, '12|2026-12': 0 }, estimate: { '11|2026-12': 'Estimated' }, zeroShows: true,
    });
    expect(rowByShowroom('showroom', UNITS, () => ({ cells: { '2026-12': 0 }, zeroShows: true })).cells).toEqual({ '2026-12': 0, '11|2026-12': 0, '12|2026-12': 0 });
  });

  test("a figure opens what it opens on its own page: a showroom's by its month, the Total's the department's", () => {
    const close = vi.fn();
    const open = detailByShowroom('showroom', (on) => (on === '12' ? undefined : (key) => `${on}, ${key}`))!;
    expect([open('T', close), open('11|A:2026-11', close), open('12|2026-12', close)]).toEqual(['showroom, T', '11, A:2026-11', null]);
  });

  test("every month by its key in the table: the department's plain, a showroom's its own", () => {
    const month = (salesSen: number) => ({ salesSen }) as PrintedMonth;
    const tables = new Map([['showroom', { '2026-12': month(3) }], ['11', { '2026-12': month(1) }], ['12', { '2026-12': month(2) }]]);
    expect(monthsByShowroom(tables, 'showroom')).toEqual({ '2026-12': { salesSen: 3 }, '11|2026-12': { salesSen: 1 }, '12|2026-12': { salesSen: 2 } });
  });
});
