/* A company's fairs read by the month each starts (services/fairForecastMonths.ts), over a stubbed
   env.DB and made-up figures: the Setup the Department P&L's Performance takes (owner 2026-12-15:
   「Performance PNL 的booth set up 可能要拿project overview的」), and the Forecast P&L's months, which
   read the same fairs the same way. Pinned:
     • each fair's Setup by Project Overview's layers - its own, its typed Forecast, the last same
       fair's - in the month it starts, a fair over two months in its first;
     • an estimate only up to the running month, a fair's own figure in any month;
     • the fairs it is kept for: every live one since the orders became the record, whatever the range;
     • live fairs of the company only, a Showroom none; a failed read says why. */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { eventPnl } from '../src/services/eventPnl';
import type { PnlWithLines } from '../src/services/eventPnlBatch';
import type { Env } from '../src/types';

const { pnlRead } = vi.hoisted(() => ({ pnlRead: vi.fn() }));
vi.mock('../src/services/eventPnlBatch', async (importOriginal) => ({ ...(await importOriginal() as object), pnlAndLinesForProjects: pnlRead }));
const { boothSetups, fairForecastByMonth } = await import('../src/services/fairForecastMonths');

const TODAY = '2026-12-16';
type Fair = { id: number; name: string; start: string | null; end?: string; organizer: string; setup?: number; sales?: number };
const FAIRS: Fair[] = [
  { id: 1, name: 'SEPTEMBER', start: '2026-09-05', organizer: 'ORG A', setup: 1_000, sales: 50_000 },
  { id: 2, name: 'OVER TWO MONTHS', start: '2026-10-30 00:00:00', end: '2026-11-02', organizer: 'ORG B', setup: 2_000.5 },
  { id: 3, name: 'TYPED', start: '2026-12-18', organizer: 'ORG C' },
  { id: 4, name: 'SAME AS SEPTEMBER', start: '2026-12-25', organizer: 'ORG A' },
  { id: 5, name: 'NEXT YEAR, NOTHING YET', start: '2027-01-08', organizer: 'ORG B' },
  { id: 6, name: 'NEXT YEAR, PAID', start: '2027-01-15', organizer: 'ORG D', setup: 700 },
  { id: 7, name: 'AUGUST', start: '2026-08-08', organizer: 'ORG E', setup: 9_999 },
  { id: 8, name: 'NO DATE', start: null, organizer: 'ORG F', setup: 5 },
  { id: 9, name: 'NO SETUP', start: '2026-11-07', organizer: 'ORG G' },
];
const pnlOf = (f: Fair): PnlWithLines => {
  const lines = [
    ...(f.setup === undefined ? [] : [{ kind: 'cost', category: 'setup', amount: f.setup }]),
    ...(f.sales === undefined ? [] : [{ kind: 'income', category: 'sales', amount: f.sales }]),
  ];
  return { lines, booksRows: [], pnl: eventPnl({ lines, booksRows: new Set(), lumpSales: null, so: null, rate: null }) };
};

const asked: Array<{ sql: string; binds: unknown[] }> = [];
const env = {
  DB: {
    prepare: (sql: string) => ({
      bind: (...binds: unknown[]) => ({
        all: async () => {
          asked.push({ sql, binds });
          if (sql.includes('project_forecast')) return { results: [{ project_id: 3, line_key: 'setup', amount_sen: 300_000 }] };
          return {
            results: FAIRS.map((f) => ({
              id: String(f.id), company_id: '1', code: `CODE-${f.id}`, name: f.name, brand: 'BRAND', organizer: f.organizer, venue: 'HALL',
              start_date: f.start, end_date: f.end ?? f.start, total_sales: null, income: 0,
            })),
          };
        },
      }),
    }),
  },
} as unknown as Env;
const idsRead = () => (pnlRead.mock.calls[0]![1] as Array<{ id: number }>).map((r) => r.id).sort((a, b) => a - b);

beforeEach(() => {
  asked.length = 0;
  pnlRead.mockReset();
  pnlRead.mockImplementation(async (_env: unknown, rows: Array<{ id: number }>) => ({
    ok: true, byId: new Map(rows.map((r) => [r.id, pnlOf(FAIRS.find((f) => f.id === r.id)!)] as const)),
  }));
});

const read = async (from: string, to: string) => {
  const got = await boothSetups(env, 1, from, to, TODAY);
  if (!got.ok) throw new Error(got.reason);
  return got;
};

describe("boothSetups: each fair's Setup in the month it starts", () => {
  test('its own figure, its typed Forecast, the last same fair’s; nothing for a fair with no Setup, nor an estimate past the running month', async () => {
    const got = await read('2026-07', '2027-01');
    expect(got.fairs).toEqual([
      { id: 1, name: 'SEPTEMBER', start: '2026-09-05', month: '2026-09', sen: 100_000, source: 'actual' },
      { id: 2, name: 'OVER TWO MONTHS', start: '2026-10-30', month: '2026-10', sen: 200_050, source: 'actual' },
      { id: 3, name: 'TYPED', start: '2026-12-18', month: '2026-12', sen: 300_000, source: 'forecast' },
      { id: 4, name: 'SAME AS SEPTEMBER', start: '2026-12-25', month: '2026-12', sen: 100_000, source: 'last_event' },
      { id: 6, name: 'NEXT YEAR, PAID', start: '2027-01-15', month: '2027-01', sen: 70_000, source: 'actual' },
    ]);
  });

  test('the fairs it is kept for are every live one since the orders became the record, whatever the range; only the range’s figures are read', async () => {
    const got = await read('2026-10', '2026-10');
    expect(got.fairs.map((f) => f.id)).toEqual([2]);
    expect([...got.counted].sort()).toEqual([1, 2, 3, 4, 5, 6, 9]);
    expect(idsRead()).toEqual([2]);
    pnlRead.mockClear();
    const before = await read('2026-06', '2026-08');
    expect([before.fairs, [...before.counted].sort()]).toEqual([[], [1, 2, 3, 4, 5, 6, 9]]);
    expect(pnlRead).not.toHaveBeenCalled();
  });

  test('the company’s live fairs only: not archived, not cancelled, no Showroom', async () => {
    await read('2026-09', '2026-12');
    const { sql, binds } = asked[0]!;
    expect(binds).toEqual([1]);
    for (const part of ['p.company_id = ?', 'p.archived_at IS NULL', "<> 'cancelled'", "st.slug = 'showroom'"]) expect(sql).toContain(part);
    expect(pnlRead.mock.calls[0]![2]).toBe(1);
  });

  test('a failed read says why', async () => {
    pnlRead.mockResolvedValue({ ok: false, reason: 'the books: boom' });
    expect(await boothSetups(env, 1, '2026-09', '2026-12', TODAY)).toEqual({ ok: false, reason: "the fairs' figures: the books: boom" });
    expect(await boothSetups({} as Env, 1, '2026-09', '2026-12', TODAY)).toMatchObject({ ok: false });
  });
});

test("the Forecast's months read the same fairs: every fair of the range with its estimates, the last events beside them", async () => {
  const got = await fairForecastByMonth(env, 1, '2026-08', '2027-01', TODAY);
  if (!got.ok) throw new Error(got.reason);
  expect(got.months.map((m) => [m.month, m.events, m.estimated, m.amounts.setup])).toEqual([
    ['2026-08', 1, 0, 999_900], ['2026-09', 1, 0, 100_000], ['2026-10', 1, 0, 200_050], ['2026-11', 1, 0, 0], ['2026-12', 2, 2, 400_000], ['2027-01', 2, 1, 270_050],
  ]);
  expect(idsRead()).toEqual([1, 2, 3, 4, 5, 6, 7, 9]);
});

test("each fair on its own, in the order they start: whose figure each line is, a month's fairs adding up to the month", async () => {
  const got = await fairForecastByMonth(env, 1, '2026-08', '2027-01', TODAY);
  if (!got.ok) throw new Error(got.reason);
  expect(got.fairs.map((f) => [f.id, f.start, f.month, f.lines.setup])).toEqual([
    [7, '2026-08-08', '2026-08', { sen: 999_900, source: 'actual' }], [1, '2026-09-05', '2026-09', { sen: 100_000, source: 'actual' }],
    [2, '2026-10-30', '2026-10', { sen: 200_050, source: 'actual' }], [9, '2026-11-07', '2026-11', undefined],
    [3, '2026-12-18', '2026-12', { sen: 300_000, source: 'forecast' }], [4, '2026-12-25', '2026-12', { sen: 100_000, source: 'last_event' }],
    [5, '2027-01-08', '2027-01', { sen: 200_050, source: 'last_event' }], [6, '2027-01-15', '2027-01', { sen: 70_000, source: 'actual' }],
  ]);
  for (const m of got.months) {
    for (const key of Object.keys(m.amounts) as Array<keyof typeof m.amounts>) {
      expect(got.fairs.filter((f) => f.month === m.month).reduce((s, f) => s + (f.lines[key]?.sen ?? 0), 0), `${m.month} ${key}`).toBe(m.amounts[key]);
    }
  }
});
