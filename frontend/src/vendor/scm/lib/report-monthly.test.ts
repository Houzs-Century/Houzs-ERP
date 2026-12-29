/* A Finance report month by month (owner 2026-09-14, docs/bugs/0916: 能看每个月的;
   his sample: 累计 leftmost, newest month on the left, older to the right, a %
   toggle). Pinned: the months and their columns; the merge of columns whose
   trees differ; each report as lines in the order its screen prints; the CSV. */

import { describe, expect, test } from 'vitest';
import type { LaidNode } from './report-layout';
import {
  balanceSheetLines, mergeColumns, monthBefore, monthColumns, monthEnd, monthLabel, monthlyCsv, monthlyDepth, monthlyLinesAtLevel,
  monthsBack, pnlLines, rpLines, treeLines, type FlatLine,
} from './report-monthly';

const acc = (code: string, amountSen: number, pct: number | null = null, cells?: Record<string, number>): LaidNode =>
  ({ kind: 'account', id: `acc:${code}`, label: `${code} — ${code}`, code, key: code, amountSen, pct, cells, children: [] });
const cat = (id: string, label: string, children: LaidNode[], pct: number | null = null): LaidNode =>
  ({ kind: 'category', id, label, amountSen: children.reduce((s, n) => s + n.amountSen, 0), pct, children });

describe('months', () => {
  test('monthEnd knows February and the leap year; monthBefore crosses the year', () => {
    expect(monthEnd('2026-09')).toBe('2026-09-30');
    expect(monthEnd('2026-02')).toBe('2026-02-28');
    expect(monthEnd('2028-02')).toBe('2028-02-29');
    expect(monthEnd('2026-12')).toBe('2026-12-31');
    expect(monthBefore('2026-01', 1)).toBe('2025-12');
    expect(monthBefore('2026-03', 14)).toBe('2025-01');
    expect(monthBefore('2026-03', 0)).toBe('2026-03');
  });

  test('monthsBack is newest first; monthColumns puts 累计 leftmost, or not at all', () => {
    expect(monthsBack('2026-09', 3)).toEqual(['2026-09', '2026-08', '2026-07']);
    expect(monthsBack('2026-09', 0)).toEqual(['2026-09']);
    const cols = monthColumns('2026-09', 3, true);
    expect(cols.map((c) => c.key)).toEqual(['cumulative', '2026-09', '2026-08', '2026-07']);
    expect(cols[0]).toMatchObject({ label: 'Cumulative 07/2026 – 09/2026', from: '2026-07-01', to: '2026-09-30', cumulative: true });
    expect(cols[1]).toMatchObject({ label: '09/2026', from: '2026-09-01', to: '2026-09-30', cumulative: false });
    expect(cols[3]).toMatchObject({ from: '2026-07-01', to: '2026-07-31' });
    expect(monthColumns('2026-09', 2, false).map((c) => c.key)).toEqual(['2026-09', '2026-08']);
    expect(monthLabel('2026-01')).toBe('01/2026');
  });
});

describe('mergeColumns', () => {
  const line = (id: string, amountSen: number, depth = 1, kind: FlatLine['kind'] = 'row'): FlatLine => ({ id, label: id, kind, depth, amountSen, pct: null });

  test('the union by id, each column\'s figure in its cell, a line one column lacks left empty there', () => {
    const merged = mergeColumns([
      { key: 'cumulative', lines: [line('a', 30), line('b', 20), line('tot', 50, 0, 'total')] },
      { key: '2026-09', lines: [line('a', 10), line('tot', 10, 0, 'total')] },
      { key: '2026-08', lines: [line('a', 20), line('b', 20), line('tot', 40, 0, 'total')] },
    ]);
    expect(merged.map((l) => l.id)).toEqual(['a', 'b', 'tot']);
    expect(merged[1]!.cells).toEqual({ cumulative: { amountSen: 20, pct: null }, '2026-08': { amountSen: 20, pct: null } });
    expect(merged[1]!.cells['2026-09']).toBeUndefined();
    expect(merged[2]!.kind).toBe('total');
  });

  test('a line only a later column has lands right after the line before it in that column', () => {
    const merged = mergeColumns([
      { key: 'cumulative', lines: [line('blk', 0, 0, 'block'), line('a', 30), line('c', 5), line('tot', 35, 0, 'total')] },
      { key: '2026-09', lines: [line('blk', 0, 0, 'block'), line('a', 10), line('x', -15), line('c', 5), line('tot', 0, 0, 'total')] },
      { key: '2026-08', lines: [line('blk', 0, 0, 'block'), line('a', 20), line('x', 15), line('tot', 35, 0, 'total')] },
    ]);
    expect(merged.map((l) => l.id)).toEqual(['blk', 'a', 'x', 'c', 'tot']);
    expect(merged[2]!.cells).toEqual({ '2026-09': { amountSen: -15, pct: null }, '2026-08': { amountSen: 15, pct: null } });
  });

  test('a line or a group only a later column has never splits a group: what follows in the group it goes behind stays in it', () => {
    const merged = mergeColumns([
      { key: 'actual', lines: [line('blk', 0, 0, 'block'), line('pay', 3, 1, 'category'), line('a', 1, 2), line('b', 1, 2), line('c', 1, 2), line('z', 5), line('tot', 8, 0, 'total')] },
      { key: 'forecast', lines: [line('blk', 0, 0, 'block'), line('pay', 1, 1, 'category'), line('a', 1, 2), line('office', 2, 1, 'category'), line('d', 2, 2), line('tot', 3, 0, 'total'), line('net', 3, 0, 'net')] },
    ]);
    expect(merged.map((l) => l.id)).toEqual(['blk', 'pay', 'a', 'b', 'c', 'office', 'd', 'z', 'tot', 'net']);
  });

  test('a first line a later column adds goes to the top; no columns is no lines', () => {
    const merged = mergeColumns([{ key: 'a', lines: [line('x', 1)] }, { key: 'b', lines: [line('y', 2), line('x', 1)] }]);
    expect(merged.map((l) => l.id)).toEqual(['y', 'x']);
    expect(mergeColumns([])).toEqual([]);
  });

  test('levels fold by depth, the fixed lines always stay', () => {
    const merged = mergeColumns([{ key: 'k', lines: [line('blk', 0, 0, 'block'), line('c1', 1, 1, 'category'), line('r', 1, 2), line('tot', 1, 0, 'total')] }]);
    expect(monthlyDepth(merged)).toBe(2);
    expect(monthlyLinesAtLevel(merged, 1).map((l) => l.id)).toEqual(['blk', 'c1', 'tot']);
    expect(monthlyLinesAtLevel(merged, 'all').map((l) => l.id)).toEqual(['blk', 'c1', 'r', 'tot']);
  });
});

describe('each report as lines', () => {
  test('treeLines keeps the tree\'s ids, an account is a row, depth from 1', () => {
    const lines = treeLines([cat('c', 'C', [acc('900-A001', 5, 1.5)])]);
    expect(lines).toEqual([
      { id: 'c', label: 'C', kind: 'category', depth: 1, amountSen: 5, pct: null },
      { id: 'acc:900-A001', label: '900-A001 — 900-A001', kind: 'row', depth: 2, amountSen: 5, pct: 1.5, code: '900-A001' },
    ]);
  });

  test('the P&L: block, tree, total, per block; gross; the tax lines only when tax posted; net', () => {
    const r = {
      layout: { baseSen: 100_000, tradingIncome: [acc('501-0000', 100_000, 100)], costOfSales: [acc('601-0003', 60_000, 60)], otherIncome: [], expenses: [cat('acc:900-0000', 'Operating Expense', [acc('900-A001', 12_000, 12)], 12)], taxation: [] },
      totals: { tradingIncomeSen: 100_000, costOfSalesSen: 60_000, grossProfitSen: 40_000, otherIncomeSen: 0, expensesSen: 12_000, netProfitSen: 28_000 },
    };
    const ids = pnlLines(r).map((l) => `${l.id}@${l.depth}`);
    expect(ids).toEqual([
      'blk:tradingIncome@0', 'acc:501-0000@1', 'tot:tradingIncome@0',
      'blk:costOfSales@0', 'acc:601-0003@1', 'tot:costOfSales@0',
      'net:gross@0',
      'blk:otherIncome@0', 'tot:otherIncome@0',
      'blk:expenses@0', 'acc:900-0000@1', 'acc:900-A001@2', 'tot:expenses@0',
      'net:net@0',
    ]);
    const net = pnlLines(r).find((l) => l.id === 'net:net')!;
    expect(net).toMatchObject({ kind: 'net', amountSen: 28_000, pct: 28 });
    const withTax = pnlLines({ ...r, layout: { ...r.layout, taxation: [acc('950-0000', 3_000, 3)] }, totals: { ...r.totals, profitBeforeTaxSen: 28_000, taxationSen: 3_000, netProfitSen: 25_000 } });
    expect(withTax.map((l) => l.id)).toContain('net:pbt');
    expect(withTax.map((l) => l.id)).toContain('tot:taxation');
  });

  test('a line that stands in another block says which it is of; its own is printed, empty, for it to go back to (owner 2026-12-29)', () => {
    const lines = pnlLines({
      layout: { baseSen: 100_000, tradingIncome: [acc('501-0000', 100_000, 100)], costOfSales: [], otherIncome: [], expenses: [{ ...acc('950-0000', 3_000, 3), home: 'taxation' }], taxation: [] },
      totals: { tradingIncomeSen: 100_000, costOfSalesSen: 0, grossProfitSen: 100_000, otherIncomeSen: 0, expensesSen: 3_000, profitBeforeTaxSen: 97_000, taxationSen: 0, netProfitSen: 97_000 },
    });
    expect(lines.map((l) => l.id).slice(-6)).toEqual(['acc:950-0000', 'tot:expenses', 'net:pbt', 'blk:taxation', 'tot:taxation', 'net:net']);
    expect(lines.filter((l) => l.home).map((l) => [l.id, l.home])).toEqual([['acc:950-0000', 'taxation']]);
    expect(mergeColumns([{ key: 'a', lines: lines.slice(0, 2) }, { key: 'b', lines }]).find((l) => l.id === 'acc:950-0000')?.home).toBe('taxation');
  });

  const rest = (...kids: LaidNode[]): LaidNode => ({ ...cat('unassigned', 'Unassigned', kids), kind: 'unassigned' });
  const printed = (lines: FlatLine[][]) => mergeColumns(lines.map((l, i) => ({ key: String(i), lines: l }))).map((l) => [l.label, ...Object.values(l.cells).map((c) => c?.amountSen)]);

  test('the P&L: each block has an Unassigned of its own, its accounts under it, in one column and in several', () => {
    const month = (sales: number, rent: number, fee: number) => pnlLines({
      layout: { baseSen: sales, tradingIncome: [rest(acc('501-0000', sales))], costOfSales: [], otherIncome: [rest(acc('590-0000', rent))], expenses: [rest(acc('900-A001', fee))], taxation: [] },
      totals: { tradingIncomeSen: sales, costOfSalesSen: 0, grossProfitSen: sales, otherIncomeSen: rent, expensesSen: fee, netProfitSen: sales + rent - fee },
    });
    const rows = printed([month(300, 30, 20), month(100, 10, 5)]);
    expect(rows).toEqual([
      ['Trading income', 0, 0], ['Unassigned', 300, 100], ['501-0000 — 501-0000', 300, 100], ['Total income', 300, 100],
      ['Cost of sales', 0, 0], ['Total cost of sales', 0, 0], ['GROSS PROFIT', 300, 100],
      ['Other income', 0, 0], ['Unassigned', 30, 10], ['590-0000 — 590-0000', 30, 10], ['Total other income', 30, 10],
      ['Expenses', 0, 0], ['Unassigned', 20, 5], ['900-A001 — 900-A001', 20, 5], ['Total expenses', 20, 5], ['NET PROFIT', 310, 105],
    ]);
    expect(printed([month(300, 30, 20)])).toEqual(rows.map(([label, first]) => [label, first]));
  });

  test('the balance sheet: each block has an Unassigned of its own too', () => {
    const lines = balanceSheetLines({
      layout: { baseSen: 90, assets: [rest(acc('310-0010', 90))], liabilities: [rest(acc('400-0000', 60))], equity: [rest(acc('100-0000', 30))] },
      totals: { assetsSen: 90, liabilitiesSen: 60, equitySen: 30, earningsSen: 0, checkSen: 0 },
    });
    expect(printed([lines]).slice(0, 12)).toEqual([
      ['Assets', 0], ['Unassigned', 90], ['310-0010 — 310-0010', 90], ['Total assets', 90],
      ['Liabilities', 0], ['Unassigned', 60], ['400-0000 — 400-0000', 60], ['Total liabilities', 60],
      ['Equity', 0], ['Unassigned', 30], ['100-0000 — 100-0000', 30], ['Total equity', 30],
    ]);
  });

  test('the balance sheet: three blocks, earnings, the balanced line — every % of that column\'s total assets', () => {
    const r = {
      layout: { baseSen: 101_000, assets: [cat('sec:CURRENT ASSETS', 'CURRENT ASSETS', [acc('310-0010', 91_000, 90.1), acc('330-0000', 10_000, 9.9)], 100)], liabilities: [acc('400-0000', 60_000, 59.4)], equity: [] },
      totals: { assetsSen: 101_000, liabilitiesSen: 60_000, equitySen: 0, earningsSen: 41_000, checkSen: 0 },
    };
    const lines = balanceSheetLines(r);
    expect(lines.map((l) => l.id)).toEqual(['blk:assets', 'sec:CURRENT ASSETS', 'acc:310-0010', 'acc:330-0000', 'tot:assets', 'blk:liabilities', 'acc:400-0000', 'tot:liabilities', 'blk:equity', 'tot:equity', 'row:earnings', 'net:check']);
    expect(lines.find((l) => l.id === 'tot:liabilities')).toMatchObject({ amountSen: 60_000, pct: 59.4 });
    expect(lines.find((l) => l.id === 'row:earnings')).toMatchObject({ amountSen: 41_000, pct: 40.6 });
    expect(lines.find((l) => l.id === 'net:check')).toMatchObject({ label: 'BALANCED', amountSen: 101_000, pct: 100 });
    const out = balanceSheetLines({ ...r, totals: { ...r.totals, checkSen: 500 } }).find((l) => l.id === 'net:check')!;
    expect(out).toMatchObject({ label: 'OUT OF BALANCE', amountSen: 500, pct: null });
  });

  test('the Cash Flow: each top category as a block, its tree, its own subtotal name; a running subtotal; then Cash surplus / (deficit), Balance b/f, Balance c/f', () => {
    const top = (id: string, label: string, flow: 'in' | 'out', totalLabel: string, children: LaidNode[], pct: number | null, kind: LaidNode['kind'] = 'category'): LaidNode =>
      ({ ...cat(id, label, children, pct), kind, flow, totalLabel });
    const r = {
      layout: {
        inSen: 50_000, outSen: 70_000,
        tree: [
          top('side:in', 'RECEIPTS', 'in', 'Total receipts', [{ ...acc('300-0000', 50_000, 100, { '310-0010': 50_000 }), id: 'in:acc:300-0000', flow: 'in' as const }], 100),
          top('side:out', 'PAYMENTS', 'out', 'Total payments', [cat('out:cat:p', 'Purchases', [{ ...acc('601-0003', 40_000, 57.1), id: 'out:acc:601-0003', flow: 'out' as const }], 57.1)], 57.1),
          { kind: 'subtotal' as const, id: 'sub:ops', label: 'Net operation surplus / (deficit)', amountSen: 10_000, pct: null, children: [] },
          top('unassigned:out', 'Unassigned payments', 'out', 'Total unassigned payments', [{ ...acc('ADV', 30_000, 42.9), id: 'out:acc:ADV', flow: 'out' as const }], 42.9, 'unassigned'),
        ],
      },
      columns: [{ code: '310-0010', name: 'CASH AT BANK - MAYBANK' }, { code: 'CARD', name: 'Card money not yet in the bank' }],
      opening: { '310-0010': -12_300, CARD: 2_300 },
      totals: { openingTotalSen: -10_000, receiptsTotalSen: 50_000, paymentsTotalSen: 70_000, closingTotalSen: -30_000, closing: { '310-0010': -75_600, CARD: 45_600 } },
    };
    const lines = rpLines(r);
    expect(lines.map((l) => l.id)).toEqual([
      'blk:side:in', 'in:acc:300-0000', 'tot:side:in', 'blk:side:out', 'out:cat:p', 'out:acc:601-0003', 'tot:side:out', 'sub:ops',
      'blk:unassigned:out', 'out:acc:ADV', 'tot:unassigned:out', 'net:surplus',
      'bal:opening', 'bal:opening:bank', 'bal:opening:card', 'bal:closing', 'bal:closing:bank', 'bal:closing:card',
    ]);
    /* Each balance in two parts, the banks and the Card column (owner 2026-11-05). */
    expect(lines.find((l) => l.id === 'bal:opening:bank')).toMatchObject({ label: 'Bank', depth: 1, amountSen: -12_300, pct: null });
    expect(lines.find((l) => l.id === 'bal:closing:card')).toMatchObject({ label: 'Card money not yet in the bank', depth: 1, amountSen: 45_600, pct: null });
    expect(lines.find((l) => l.id === 'bal:closing:bank')).toMatchObject({ amountSen: -75_600 });
    expect(lines.find((l) => l.id === 'tot:side:in')).toMatchObject({ label: 'Total receipts', kind: 'total', amountSen: 50_000, pct: 100 });
    expect(lines.find((l) => l.id === 'sub:ops')).toMatchObject({ label: 'Net operation surplus / (deficit)', kind: 'net', amountSen: 10_000, pct: null });
    expect(lines.find((l) => l.id === 'tot:unassigned:out')).toMatchObject({ label: 'Total unassigned payments', kind: 'total', amountSen: 30_000, pct: 42.9 });
    expect(lines.find((l) => l.id === 'net:surplus')).toMatchObject({ label: 'Cash surplus / (deficit)', kind: 'net', amountSen: -20_000, pct: -40 });
    expect(lines.find((l) => l.id === 'bal:opening')).toMatchObject({ label: 'Balance b/f', kind: 'total', amountSen: -10_000 });
    expect(lines.find((l) => l.id === 'bal:closing')).toMatchObject({ label: 'Balance c/f', kind: 'net', amountSen: -30_000, pct: null });
    expect(lines.some((l) => 'sd' in l)).toBe(false);
  });

  test('the Cash Flow\'s Settlement / Deposit pair rides on the tree\'s lines, a side\'s total and a running subtotal; a column keeps it per cell (owner 2026-11-09)', () => {
    const sdOf = (settlementSen: number, depositSen: number) => ({ settlementSen, depositSen });
    const r = {
      layout: {
        inSen: 90_000, outSen: 30_000,
        tree: [
          { ...cat('cf:in', 'CASH IN', [{ ...acc('300-0000', 90_000, 100), id: 'in:acc:300-0000', flow: 'in' as const, sd: sdOf(50_000, 40_000) }], 100), flow: 'in' as const, totalLabel: 'Total Cash In', sd: sdOf(50_000, 40_000) },
          { ...cat('cf:ops', 'OPERATIONS', [{ ...acc('900-R002', 30_000, 100), id: 'out:acc:900-R002', flow: 'out' as const, sd: sdOf(10_000, 20_000) }], 100), flow: 'out' as const, sd: sdOf(10_000, 20_000) },
          { kind: 'subtotal' as const, id: 'cf:sub:ops', label: 'NET OPERATION SURPLUS / (DEFICIT)', amountSen: 60_000, pct: null, sd: sdOf(40_000, 20_000), children: [] },
          { ...cat('cf:tax', 'TAXATION', [{ ...acc('910-0000', 5_000, 100), id: 'out:acc:910-0000', flow: 'out' as const }], 100), flow: 'out' as const },
        ],
      },
      columns: [{ code: '310-0010', name: 'CASH AT BANK - MAYBANK' }],
      opening: { '310-0010': 0 },
      totals: { openingTotalSen: 0, receiptsTotalSen: 90_000, paymentsTotalSen: 35_000, closingTotalSen: 55_000, closing: { '310-0010': 55_000 } },
    };
    const lines = rpLines(r);
    const sdAt = (id: string) => lines.find((l) => l.id === id)?.sd;
    expect(sdAt('in:acc:300-0000')).toEqual(sdOf(50_000, 40_000));
    expect(sdAt('tot:cf:in')).toEqual(sdOf(50_000, 40_000));
    expect(sdAt('tot:cf:ops')).toEqual(sdOf(10_000, 20_000));
    expect(sdAt('cf:sub:ops')).toEqual(sdOf(40_000, 20_000));
    expect([sdAt('out:acc:910-0000'), sdAt('tot:cf:tax'), sdAt('blk:cf:in'), sdAt('net:surplus'), sdAt('bal:closing')]).toEqual([undefined, undefined, undefined, undefined, undefined]);
    const merged = mergeColumns([{ key: '2026-10', lines }, { key: '2026-09', lines: lines.map((l) => (l.id === 'cf:sub:ops' ? { ...l, amountSen: 1, sd: sdOf(1, 0) } : l)) }]);
    const sub = merged.find((l) => l.id === 'cf:sub:ops')!;
    expect(sub.cells['2026-10']).toEqual({ amountSen: 60_000, pct: null, sd: sdOf(40_000, 20_000) });
    expect(sub.cells['2026-09']).toEqual({ amountSen: 1, pct: null, sd: sdOf(1, 0) });
    expect(merged.find((l) => l.id === 'tot:cf:tax')!.cells['2026-10']).toEqual({ amountSen: 5_000, pct: 100 });
  });
});

describe('the CSV', () => {
  test('the columns as headings, the lines indented by depth, amounts or %, a block line blank', () => {
    const cols = monthColumns('2026-09', 2, true);
    const lines = mergeColumns([
      { key: 'cumulative', lines: [{ id: 'blk', label: 'Expenses', kind: 'block', depth: 0, amountSen: 0, pct: null }, { id: 'c', label: 'Ops', kind: 'category', depth: 1, amountSen: 3_000, pct: 30 }, { id: 'r', label: 'Rent, "big"', kind: 'row', depth: 2, amountSen: 3_000, pct: 30 }] },
      { key: '2026-09', lines: [{ id: 'blk', label: 'Expenses', kind: 'block', depth: 0, amountSen: 0, pct: null }, { id: 'c', label: 'Ops', kind: 'category', depth: 1, amountSen: 1_000, pct: 10 }, { id: 'r', label: 'Rent, "big"', kind: 'row', depth: 2, amountSen: 1_000, pct: 10 }] },
    ]);
    const fmt = (sen: number) => (sen / 100).toFixed(2);
    const pct = (p: number | null) => (p === null ? '—' : `${p.toFixed(1)}%`);
    const csv = monthlyCsv('P&L', cols, lines, false, fmt, pct);
    expect(csv.split('\r\n')[0]).toBe('P&L,Cumulative 08/2026 – 09/2026,09/2026,08/2026');
    expect(csv).toContain('Expenses,,,');
    expect(csv).toContain('Ops,30.00,10.00,');
    expect(csv).toContain('"  Rent, ""big""",30.00,10.00,');
    expect(monthlyCsv('P&L', cols, lines, true, fmt, pct)).toContain('Ops,30.0%,10.0%,');
  });
});
