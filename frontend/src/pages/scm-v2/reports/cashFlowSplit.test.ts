/* The Cash Flow's Settlement / Deposit view (owner 2026-11-09, his Receipt & Payment
   workbook: 「就是一行settlement一行deposit」). Pinned: Total stays whole with its %, each
   month becomes Settlement | Deposit under the month's name, each with its mark (owner
   2026-11-10: 做好看一点 — Settlement petrol, Deposit gold); a split line fills both, a line not
   split prints one figure across the month (a month without it, one empty cell across); a
   split running subtotal gets its two figures added up on a line under it. Each figure with its
   % of its month's side (owner 2026-12-22 「cash flow 好像没有百分比」), a forecast in its colour. */

import { describe, expect, test } from 'vitest';
import type { LaidNode } from '../../../vendor/scm/lib/report-layout';
import type { RpReport } from '../../../vendor/scm/lib/rp-report-queries';
import { DOC_TOTALS_HINT, DOC_TOTALS_ID, DOC_TOTALS_LABEL, SPLIT_SUM_LABEL, docTotalsLine, splitColumns, splitKey, splitLines, splitPctBase } from './cashFlowSplit';
import type { StatementColumn, StatementLine } from './statementColumns';

const total: StatementColumn = { key: 'total', label: 'Total', sub: '2 months', kind: 'total', from: '2026-09-01', to: '2026-10-31', pct: true };
const oct: StatementColumn = { key: '2026-10', label: 'Oct 2026', sub: 'to 09/11/2026 *', kind: 'period', from: '2026-10-01', to: '2026-10-31', pct: true };
const sep: StatementColumn = { key: '2026-09', label: 'Sep 2026', kind: 'period', from: '2026-09-01', to: '2026-09-30', pct: true };
const sd = (settlementSen: number, depositSen: number) => ({ settlementSen, depositSen });

describe('the columns', () => {
  test('Total as it is; each month as Settlement then Deposit under the month, newest first, each with its % and its mark', () => {
    const cols = splitColumns([total, oct, sep]);
    expect(cols.map((c) => c.key)).toEqual(['total', '2026-10:S', '2026-10:D', '2026-09:S', '2026-09:D']);
    expect(cols[0]).toBe(total);
    expect(cols[1]).toEqual({
      key: '2026-10:S', label: 'Settlement', kind: 'period', from: '2026-10-01', to: '2026-10-31', pct: true,
      group: { key: '2026-10', label: 'Oct 2026', sub: 'to 09/11/2026 *' }, mark: 'petrol',
    });
    expect(cols[4]).toMatchObject({ label: 'Deposit', group: { key: '2026-09', label: 'Sep 2026' }, mark: 'gold' });
    expect(cols[0]).not.toHaveProperty('mark');
    expect(cols.some((c) => c.tint !== undefined)).toBe(false);
    expect(cols[4]!.group).not.toHaveProperty('sub');
    expect(splitKey('2026-10', 'D')).toBe('2026-10:D');
    expect(cols.some((c) => c.printTogether !== undefined)).toBe(false);
  });

  /* Owner 2026-12-21: the forecast in this view too. */
  test("with the forecast each of a month's columns becomes the two under the month and its own name, kept together on paper, in the forecast's colour; the small line stays with the actual", () => {
    const group = { key: '2026-10', label: 'Oct 2026', sub: 'to 09/11/2026 *' };
    const cols = splitColumns([
      total, { ...oct, label: 'Actual', group, mark: 'petrol' }, { ...oct, sub: undefined, key: 'fp:2026-10', label: 'P&L forecast', group, mark: 'violet', tint: 'forecast' },
    ]);
    expect(cols.slice(1).map((c) => [c.key, c.group, c.label, c.mark, c.tint ?? null, c.printTogether])).toEqual([
      ['2026-10:S', { key: '2026-10', label: 'Oct 2026 · Actual', sub: 'to 09/11/2026 *' }, 'Settlement', 'petrol', null, '2026-10'],
      ['2026-10:D', { key: '2026-10', label: 'Oct 2026 · Actual', sub: 'to 09/11/2026 *' }, 'Deposit', 'gold', null, '2026-10'],
      ['fp:2026-10:S', { key: 'fp:2026-10', label: 'Oct 2026 · P&L forecast' }, 'Settlement', 'petrol', 'forecast', '2026-10'],
      ['fp:2026-10:D', { key: 'fp:2026-10', label: 'Oct 2026 · P&L forecast' }, 'Deposit', 'gold', 'forecast', '2026-10'],
    ]);
  });
});

describe('the lines', () => {
  const months = [total, oct, sep];
  const line = (id: string, kind: StatementLine['kind'], cells: StatementLine['cells'], depth = 1): StatementLine => ({ id, label: id, kind, depth, cells });

  test('a split line fills Settlement and Deposit in each month it has, a nil share no figure; Total stays whole with its %', () => {
    const [l] = splitLines([line('in:acc:300-0000', 'row', {
      total: { amountSen: 140_000, pct: 100 },
      '2026-10': { amountSen: 90_000, pct: 100, sd: sd(50_000, 40_000) },
      '2026-09': { amountSen: 50_000, pct: 100, sd: sd(0, 50_000) },
    })], months, null);
    expect(l!.cells).toEqual({
      total: { amountSen: 140_000, pct: 100 },
      '2026-10:S': { amountSen: 50_000, pct: null }, '2026-10:D': { amountSen: 40_000, pct: null },
      '2026-09:D': { amountSen: 50_000, pct: null },
    });
    expect(l!.spans).toBeUndefined();
  });

  test('a line not split prints one figure across each month, with its By month %; a month without it, one empty cell across', () => {
    const [l] = splitLines([line('out:acc:910-0000', 'row', { total: { amountSen: 5_000, pct: 2.5 }, '2026-10': { amountSen: 5_000, pct: 2.5 } })], months, null);
    expect(l!.cells).toEqual({ total: { amountSen: 5_000, pct: 2.5 }, '2026-10:S': { amountSen: 5_000, pct: 2.5 } });
    expect(l!.spans).toEqual({ '2026-10:S': 2, '2026-09:S': 2 });
  });

  test('a split line missing a month leaves that month\'s two columns empty each; a block title stays bare', () => {
    const out = splitLines([
      line('blk:cf:in', 'block', {}, 0),
      line('in:acc:300-0000', 'row', { total: { amountSen: 9, pct: null }, '2026-10': { amountSen: 9, pct: null, sd: sd(9, 0) } }),
    ], months, null);
    expect(out[0]).toEqual({ id: 'blk:cf:in', label: 'blk:cf:in', kind: 'block', depth: 0, cells: {} });
    expect(out[1]!.cells['2026-09:S']).toBeUndefined();
    expect(out[1]!.spans).toBeUndefined();
  });

  test('a split running subtotal gets Settlement + Deposit on a quiet line under it; a side\'s total does not', () => {
    const out = splitLines([
      line('tot:cf:in', 'total', { total: { amountSen: 90_000, pct: 100 }, '2026-10': { amountSen: 90_000, pct: 100, sd: sd(50_000, 40_000) } }, 0),
      line('cf:sub:ops', 'net', { total: { amountSen: 60_000, pct: null }, '2026-10': { amountSen: 60_000, pct: null, sd: sd(40_000, 20_000) } }, 0),
      line('net:surplus', 'net', { total: { amountSen: 55_000, pct: 61.1 }, '2026-10': { amountSen: 55_000, pct: 61.1 } }, 0),
    ], months, null);
    expect(out.map((l) => l.id)).toEqual(['tot:cf:in', 'cf:sub:ops', 'cf:sub:ops:sum', 'net:surplus']);
    expect(out[2]).toEqual({
      id: 'cf:sub:ops:sum', label: SPLIT_SUM_LABEL, kind: 'memo', depth: 1,
      cells: { total: { amountSen: 60_000, pct: null }, '2026-10:S': { amountSen: 60_000, pct: null } },
      spans: { '2026-10:S': 2, '2026-09:S': 2 },
    });
    expect(out[3]!.spans).toEqual({ '2026-10:S': 2, '2026-09:S': 2 });
  });
});

/* Owner 2026-12-22 「cash flow 好像没有百分比」: the Settlement / Deposit view had a % only beside Total. Each
   figure now carries its % of its month's side, on the server's bases (report-layout): a receipt of the month's
   first In category (Total Cash In), a payment of the month's payments; so a line's two add up to its By month %. */
describe("each figure's %", () => {
  const node = (id: string, amountSen: number, extra: Partial<LaidNode> = {}): LaidNode => ({ kind: 'category', id, label: id, amountSen, pct: null, children: [], ...extra });
  const report = (tree: LaidNode[]): RpReport => ({ layout: { stored: true, tree, inSen: 0, outSen: 0 } }) as unknown as RpReport;
  const line = (id: string, kind: StatementLine['kind'], cells: StatementLine['cells'], depth = 1): StatementLine => ({ id, label: id, kind, depth, cells });
  const octRead = report([
    node('cf:in', 100_000, { flow: 'in', children: [node('in:acc:300-0000', 90_000, { kind: 'account' }), node('in:acc:301-0000', 10_000, { kind: 'account' })] }),
    node('cf:funding', 20_000, { flow: 'in', children: [node('in:acc:460-0009', 20_000, { kind: 'account' })] }),
    node('cf:sub:ops', 0, { kind: 'subtotal' }),
    node('cf:out', 60_000, { flow: 'out', children: [node('out:acc:910-0000', 60_000, { kind: 'account' })] }),
    node('unassigned:out', 5_000, { kind: 'unassigned', flow: 'out', children: [node('out:acc:999-0000', 5_000, { kind: 'account' })] }),
  ]);
  const fpRead = report([node('cf:in', 200_000, { flow: 'in' }), node('cf:out', 50_000, { flow: 'out' })]);

  test('the bases: In the first In category, Out every Out category; the side of each category, its total line and every line under it; a running subtotal on neither', () => {
    const base = splitPctBase({ '2026-10': octRead, 'fp:2026-10': fpRead, '2026-09': undefined });
    expect(base.bases).toEqual({ '2026-10': { in: 100_000, out: 65_000 }, 'fp:2026-10': { in: 200_000, out: 50_000 } });
    expect(['cf:in', 'tot:cf:in', 'in:acc:300-0000', 'in:acc:460-0009', 'cf:out', 'tot:cf:out', 'out:acc:999-0000', 'cf:sub:ops'].map((id) => base.sideOf.get(id) ?? null))
      .toEqual(['in', 'in', 'in', 'in', 'out', 'out', 'out', null]);
  });

  test('a first In category with nothing in it is no base, as on the server, even when a later one has money', () => {
    expect(splitPctBase({ '2026-10': report([node('cf:in', 0, { flow: 'in' }), node('cf:funding', 20_000, { flow: 'in' })]) }).bases['2026-10']).toEqual({ in: null, out: null });
  });

  test("each part of its month's side, a forecast's of its own; across a month the By month %; a running subtotal and its sum none", () => {
    const fpOct: StatementColumn = { ...oct, key: 'fp:2026-10', label: 'P&L forecast' };
    const out = splitLines([
      line('in:acc:300-0000', 'row', {
        total: { amountSen: 90_000, pct: 90 },
        '2026-10': { amountSen: 90_000, pct: 90, sd: sd(52_500, 37_500) },
        'fp:2026-10': { amountSen: 150_000, pct: 75, sd: sd(50_000, 100_000) },
      }),
      line('tot:cf:in', 'total', { total: { amountSen: 100_000, pct: 100 }, '2026-10': { amountSen: 100_000, pct: 100, sd: sd(60_000, 40_000) } }, 0),
      line('out:acc:910-0000', 'row', { total: { amountSen: 60_000, pct: 92.3 }, '2026-10': { amountSen: 60_000, pct: 92.3 } }),
      line('cf:sub:ops', 'net', { total: { amountSen: 35_000, pct: null }, '2026-10': { amountSen: 35_000, pct: null, sd: sd(20_000, 15_000) } }, 0),
    ], [total, oct, fpOct], splitPctBase({ '2026-10': octRead, 'fp:2026-10': fpRead }));
    expect(out[0]!.cells).toEqual({
      total: { amountSen: 90_000, pct: 90 },
      '2026-10:S': { amountSen: 52_500, pct: 52.5 }, '2026-10:D': { amountSen: 37_500, pct: 37.5 },
      'fp:2026-10:S': { amountSen: 50_000, pct: 25 }, 'fp:2026-10:D': { amountSen: 100_000, pct: 50 },
    });
    expect([out[1]!.cells['2026-10:S']?.pct, out[1]!.cells['2026-10:D']?.pct]).toEqual([60, 40]);
    expect(out[2]!.cells['2026-10:S']).toEqual({ amountSen: 60_000, pct: 92.3 });
    expect([out[3]!.cells['2026-10:S']?.pct, out[3]!.cells['2026-10:D']?.pct]).toEqual([null, null]);
    expect(out[4]).toMatchObject({ id: 'cf:sub:ops:sum', cells: { '2026-10:S': { amountSen: 35_000, pct: null } } });
  });
});

/* Owner 2026-12-03: at the very top, above each month's Settlement its sales invoice total and above
   its Deposit its sales order total; for reference, in no total. */
describe('the SI / SO reference line', () => {
  const docs = (siSen: number, siCount: number, soSen: number, soCount: number) => ({ docTotals: { siSen, siCount, soSen, soCount } });

  test('each month: the invoices under Settlement, the orders under Deposit, each naming its count; Total blank; a muted memo at the top level', () => {
    const l = docTotalsLine([total, oct, sep], {
      total: docs(9, 9, 9, 9), '2026-10': docs(64_000, 4, 312_000, 1), '2026-09': docs(0, 0, 1_500, 1_234),
    });
    expect(l).toEqual({
      id: DOC_TOTALS_ID, label: DOC_TOTALS_LABEL, hint: DOC_TOTALS_HINT, kind: 'memo', depth: 0,
      cells: {
        '2026-10:S': { amountSen: 64_000, pct: null, title: '4 sales invoices' },
        '2026-10:D': { amountSen: 312_000, pct: null, title: '1 sales order' },
        '2026-09:S': { amountSen: 0, pct: null, title: '0 sales invoices' },
        '2026-09:D': { amountSen: 1_500, pct: null, title: '1,234 sales orders' },
      },
    });
    expect(DOC_TOTALS_LABEL).toBe('For reference: SI total / SO total');
    expect(DOC_TOTALS_HINT).toContain('Settlement column: sales invoices dated in the month (not draft or cancelled).');
    expect(DOC_TOTALS_HINT).toContain('Deposit column: sales orders dated in the month (not draft or cancelled).');
    expect(DOC_TOTALS_HINT).toContain('not part of any total');
  });

  test('a month whose read has no figures leaves its two cells empty; no month with them, no line', () => {
    const cols = [total, oct, sep];
    expect(Object.keys(docTotalsLine(cols, { '2026-10': docs(1, 1, 2, 1), '2026-09': {} })!.cells)).toEqual(['2026-10:S', '2026-10:D']);
    expect(docTotalsLine(cols, { total: docs(1, 1, 2, 1), '2026-10': {} })).toBeNull();
    expect(docTotalsLine(cols, {})).toBeNull();
  });
});
