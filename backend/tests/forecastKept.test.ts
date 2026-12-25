/* Each month's forecast kept as it stood (owner 2026-12-22: Actual and the Forecast P&L are hard to compare month by month;
   「做」 to keeping each month and to rebuilding September to November, his A). Pinned: what the job keeps next, a month at a
   time — the running months first, then the months gone by oldest first, none before the books start, none twice — the
   months a rebuilt forecast is worked out over, and how the side-by-side P&L and the Dashboard count a month gone by at what
   was kept for it. */

import { describe, expect, test } from 'vitest';
import { KEPT_FROM, keptLines, keptToDo, rebuildWindow, withKept } from '../src/scm/lib/forecast-kept';
import type { CountedForecast } from '../src/scm/routes/accounting-forecast';

const company = (companyId: number, booksStart: string | null, ...kept: string[]) => ({ companyId, booksStart, kept: new Set(kept) });
const what = (todo: ReturnType<typeof keptToDo>) => todo.map((t) => `${t.companyId}/${t.month}${t.rebuilt ? ` over ${t.window.months.join(',')}` : ''}`);

describe('the months a rebuilt forecast is worked out over', () => {
  test('its 3 finished months, none before the books start; none left, nothing to rebuild it from', () => {
    expect(rebuildWindow('2026-11', null)).toEqual({ from: '2026-08-01', to: '2026-10-31', months: ['2026-08', '2026-09', '2026-10'] });
    expect(rebuildWindow('2026-11', '2026-09-01')).toEqual({ from: '2026-09-01', to: '2026-10-31', months: ['2026-09', '2026-10'] });
    expect(rebuildWindow('2026-10', '2026-09-15')).toEqual({ from: '2026-09-01', to: '2026-09-30', months: ['2026-09'] });
    expect(rebuildWindow('2026-09', '2026-09-01')).toBeNull();
    expect(rebuildWindow('2027-01', null)?.months).toEqual(['2026-10', '2026-11', '2026-12']);
  });
});

describe('what the job keeps next, one month a run', () => {
  test('the running months first, then each company’s months gone by since September, oldest first; Houzs’ September has no books before it', () => {
    expect(KEPT_FROM).toBe('2026-09');
    expect(what(keptToDo('2026-12-23', [company(1, '2026-09-01'), company(2, null)]))).toEqual([
      '1/2026-12', '2/2026-12',
      '1/2026-10 over 2026-09', '1/2026-11 over 2026-09,2026-10',
      '2/2026-09 over 2026-06,2026-07,2026-08', '2/2026-10 over 2026-07,2026-08,2026-09', '2/2026-11 over 2026-08,2026-09,2026-10',
    ]);
  });

  test('a month kept is never kept again; all kept, nothing is left', () => {
    expect(what(keptToDo('2026-12-23', [company(1, '2026-09-01', '2026-12', '2026-10'), company(2, null, '2026-12', '2026-09', '2026-10', '2026-11')])))
      .toEqual(['1/2026-11 over 2026-09,2026-10']);
    expect(keptToDo('2026-12-23', [company(1, '2026-09-01', '2026-10', '2026-11', '2026-12')])).toEqual([]);
  });

  test('on a 1st the new month is kept first, as the forecast stands that day; the month just ended is not rebuilt once it was kept', () => {
    const todo = keptToDo('2027-01-01', [company(1, '2026-09-01', '2026-10', '2026-11', '2026-12')]);
    expect(what(todo)).toEqual(['1/2027-01']);
    expect(todo[0]).toEqual({ companyId: 1, month: '2027-01', rebuilt: false });
  });
});

describe('a month gone by counted at what was kept for it', () => {
  type Counted = Extract<CountedForecast, { ok: true }>;
  const counted = {
    ok: true,
    grid: { '2026-11': { '500-0003': { amtSen: 5 } }, '2026-12': { '500-0003': { amtSen: 7 } } },
    suppliers: { '2026-11': { '601-0003': { 'sup-a': { amtSen: 3 } } }, '2026-12': { '601-0003': { 'sup-a': { amtSen: 4 } } } },
  } as unknown as Counted;
  const KEPT = [
    { month: '2026-10', lines: [{ code: '500-0003', amountSen: 8_000_000 }, { code: '601-0003', amountSen: 4_800_000 }] },
    { month: '2026-11', lines: [{ code: '500-0003', amountSen: 9_000_000 }] },
    { month: '2026-12', lines: [{ code: '500-0003', amountSen: 1 }] },
  ];

  test('each month before this one is its kept lines, whatever is typed for it now, with no supplier figures; this month and later as they are', () => {
    const got = withKept(counted, KEPT, '2026-12');
    expect(got.grid).toEqual({
      '2026-10': { '500-0003': { amtSen: 8_000_000 }, '601-0003': { amtSen: 4_800_000 } },
      '2026-11': { '500-0003': { amtSen: 9_000_000 } },
      '2026-12': { '500-0003': { amtSen: 7 } },
    });
    expect(got.suppliers).toEqual({ '2026-12': { '601-0003': { 'sup-a': { amtSen: 4 } } } });
    expect(counted.grid['2026-11']).toEqual({ '500-0003': { amtSen: 5 } });
  });

  test('nothing kept before this month leaves the forecast as it is', () => {
    expect(withKept(counted, KEPT.slice(2), '2026-12')).toBe(counted);
    expect(keptLines({ month: '2026-10', lines: [{ code: '900-S001', amountSen: -300 }] })).toEqual({ '900-S001': { amtSen: -300 } });
  });
});
