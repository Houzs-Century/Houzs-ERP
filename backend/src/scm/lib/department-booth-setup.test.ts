import { describe, expect, it } from 'vitest';
import type { BoothSetup } from '../../services/fairForecastMonths';
import { FAIR_SOURCE, boothSetupLabel, deptBoothSetup } from './department-booth-setup';
import { deptLines, type DeptLinesInput, type DeptMonthSplit } from './department-pnl';

const fair = (id: number, start: string, sen: number, source: BoothSetup['source']): BoothSetup => ({ id, name: `FAIR ${id}`, start, month: start.slice(0, 7), sen, source });
const FAIRS = [
  fair(1, '2026-10-03', 1_000, 'actual'), fair(2, '2026-10-30', 250, 'actual'),
  fair(3, '2026-12-04', 600, 'last_event'), fair(4, '2026-12-11', 70, 'forecast'), fair(5, '2026-12-18', 8, 'actual'),
];
const ACCOUNT = { code: '900-B003', name: 'BOOTH SET UP' };

describe('deptBoothSetup', () => {
  it("adds the fairs up by the month each starts, a fair with no figure of its own an estimate", () => {
    expect(deptBoothSetup(FAIRS, ACCOUNT, 1_234)).toEqual({
      ...ACCOUNT, cells: { '2026-10': 1_250, '2026-12': 678 }, estimated: { '2026-12': 670 }, bookedSen: 1_234,
    });
    expect(deptBoothSetup([], ACCOUNT, 0)).toEqual({ ...ACCOUNT, cells: {}, estimated: {}, bookedSen: 0 });
  });

  it('names the account, where the figure is from and what its bills had booked', () => {
    expect(boothSetupLabel({ ...ACCOUNT, bookedSen: 123_400 })).toBe("900-B003 · BOOTH SET UP — Project Overview's Setup, each fair in the month it starts (RM 1,234.00 booked)");
    expect(FAIR_SOURCE).toEqual({ actual: 'fair', forecast: 'fair_forecast', last_event: 'fair_last_event' });
  });
});

describe("on a department's own P&L", () => {
  const month = (ym: string, expenses: DeptMonthSplit['blocks']['expenses']): DeptMonthSplit =>
    ({ month: ym, blocks: { tradingIncome: [], costOfSales: [], otherIncome: [], expenses, taxation: [] } });
  const split = [
    month('2026-10', [{ code: '900-R032', name: 'RENTAL', cells: { exhibition: 40 } }]),
    month('2026-11', [{ code: '900-B003', name: 'BOOTH SET UP', cells: { exhibition: 90 } }]),
    month('2026-12', []),
  ];
  const input = (booth: DeptLinesInput['booth'], dept: DeptLinesInput['dept'] = 'exhibition'): DeptLinesInput =>
    ({ dept, months: ['2026-10', '2026-11', '2026-12'], split, moved: new Set(), orders: null, merchandise: null, booth, opex: null, between: [], rebates: null, teams: null });

  it('stands on its account beside what no fair claims there, estimates marked; every other line as booked', () => {
    const got = deptLines(input(deptBoothSetup(FAIRS, ACCOUNT, 500)));
    const on = new Map(got.blocks.expenses.lines.map((l) => [l.code, l]));
    expect(on.get('900-B003')).toMatchObject({ cells: { '2026-10': 1_250, '2026-11': 90, '2026-12': 678 }, label: boothSetupLabel({ ...ACCOUNT, bookedSen: 500 }) });
    expect(on.get('900-R032')!.cells).toEqual({ '2026-10': 40 });
    expect(got.estimated).toEqual({ '900-B003': { '2026-12': 670 } });
  });

  it('without it the account is as booked', () => {
    const got = deptLines(input(null));
    const line = got.blocks.expenses.lines.find((l) => l.code === '900-B003')!;
    expect([line.cells, line.name, line.label, got.estimated]).toEqual([{ '2026-11': 90 }, 'BOOTH SET UP', undefined, {}]);
  });
});
