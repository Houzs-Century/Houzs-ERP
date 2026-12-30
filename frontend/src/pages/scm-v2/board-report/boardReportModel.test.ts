import { describe, expect, it } from 'vitest';
import { balanceSheetLines, mergeColumns, pnlLines } from '../../../vendor/scm/lib/report-monthly';
import { FAKE_BOOKS, fakeAging, fakeBalance, fakePeriod, fakePnl, fakeSales } from './boardReport.testutil';
import { boardMonth, changeText, finishedMonths, fitLines, inBooks, owedRows, periodCell, salesTable, type SalesDimension } from './boardReportModel';
import { balanceSentence, cashSentence, resultSentence, trendSentence } from './boardReportWords';

const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
const MONTH = '2026-11';
const plain = (sentence: string): string => sentence.replace(/\u00a0/g, ' ');

describe('the month', () => {
  it('is the last finished one unless the address names another finished one', () => {
    expect(boardMonth(null, '2026-12-30')).toBe('2026-11');
    expect(boardMonth('2026-09', '2026-12-30')).toBe('2026-09');
    expect(boardMonth('2026-12', '2026-12-30')).toBe('2026-11');
    expect(boardMonth('nonsense', '2026-12-30')).toBe('2026-11');
    expect(boardMonth(null, '2027-01-01')).toBe('2026-12');
    expect(finishedMonths('2026-12-30')).toHaveLength(12);
  });
});

describe('a change', () => {
  it('is a % of the earlier figure, points between percentages, and unsigned when nothing moved', () => {
    const v = (value: number) => ({ kind: 'value' as const, value });
    expect(changeText(v(120), v(100), 'sen')).toBe('+20.0%');
    expect(changeText(v(-50), v(-100), 'sen')).toBe('+50.0%');
    expect(changeText(v(100_001), v(100_000), 'sen')).toBe('0.0%');
    expect(changeText(v(5), v(0), 'sen')).toBe('—');
    expect(changeText(v(9.5), v(11), 'pct')).toBe('-1.5 pts');
  });
});

describe('orders taken', () => {
  const [now, before] = [fakeSales(MONTH), fakeSales('2026-10')];
  const dims: SalesDimension[] = ['venue', 'branding', 'salesperson'];
  it.each(dims)('by %s add up to the source orders and to the report total, to the sen', (by) => {
    const t = salesTable(now, before, by, 6);
    expect(t.rows.length).toBeLessThanOrEqual(6);
    expect(sum(t.rows.map((r) => r.sen))).toBe(sum(now.rows.map((r) => r.amount_sen)));
    expect(sum(t.rows.map((r) => r.sen))).toBe(t.total.sen);
    expect(sum(t.rows.map((r) => r.orders))).toBe(now.rows.length);
    expect(sum(t.rows.map((r) => r.beforeSen ?? 0))).toBe(before.summary.total_amount_sen);
  });
  it('each row is its own orders, spelling and spaces aside, and an order with no showroom is named as that', () => {
    const [first, second, ...rest] = now.rows;
    const spelt = { ...now, rows: [{ ...first!, venue: 'ZZTEST  hall a ' }, { ...second!, venue: 'ZZTEST Hall A' }, ...rest.map((r) => ({ ...r, venue: null }))] };
    const t = salesTable(spelt, null, 'venue', 9);
    expect(t.rows).toHaveLength(2);
    expect(t.rows.find((r) => r.key === 'ZZTEST HALL A')?.sen).toBe(first!.amount_sen + second!.amount_sen);
    expect(t.rows.find((r) => r.key === '')?.name).toBe('No showroom on the order');
    expect(t.rows.every((r) => r.beforeSen === null)).toBe(true);
  });
});

describe('who owes whom', () => {
  it.each(['ar', 'ap'] as const)('%s rows with the folded ones add up to the aging report, column by column', (side) => {
    const r = fakeAging(side, MONTH);
    const rows = owedRows(r, 8);
    expect(rows).toHaveLength(8);
    expect(sum(rows.map((x) => x.balanceSen))).toBe(r.totals.balanceSen);
    expect(sum(rows.map((x) => x.unappliedSen))).toBe(r.totals.unappliedSen);
    r.totals.cells.forEach((c, i) => expect(sum(rows.map((x) => x.cells[i]!))).toBe(c));
  });
});

describe('a statement fitted to its page', () => {
  const lines = (crowded: boolean) => {
    const pnl = fakePnl(MONTH, { ...FAKE_BOOKS, crowded });
    return { pnl, merged: mergeColumns([{ key: 'now', lines: pnlLines(pnl) }]) };
  };
  it('is the P&L line for line where it fits', () => {
    const { pnl, merged } = lines(false);
    const f = fitLines(merged, 200, {});
    expect(f.summarised).toBe(false);
    expect(f.lines.map((l) => [l.id, l.cells.now?.amountSen])).toEqual(pnlLines(pnl).map((l) => [l.id, l.amountSen]));
  });
  it('opens the largest groups while they fit, whole or not at all', () => {
    const { pnl, merged } = lines(false);
    const f = fitLines(merged, merged.length - 3, {});
    expect(f.summarised).toBe(true);
    expect(f.lines.length).toBeLessThanOrEqual(merged.length - 3);
    expect(f.lines.length).toBeGreaterThan(merged.length - 7);
    expect(f.lines.map((l) => l.id)).toEqual(expect.arrayContaining(['acc:500-0001', 'acc:500-0002']));
    for (const g of pnl.layout.expenses) {
      const kids = g.children.filter((c) => f.lines.some((l) => l.id === c.id));
      expect([0, g.children.length]).toContain(kids.length);
      expect(f.lines.find((l) => l.id === g.id)?.cells.now?.amountSen).toBe(g.amountSen);
    }
  });
  it('folds the smallest groups when even the groups are too many, and every block still adds up to its total', () => {
    const { pnl, merged } = lines(true);
    const f = fitLines(merged, 25, { now: pnl.layout.baseSen });
    expect(f.summarised).toBe(true);
    expect(f.lines.length).toBeLessThanOrEqual(25);
    const at = (id: string) => f.lines.findIndex((l) => l.id === id);
    const inside = f.lines.slice(at('blk:expenses') + 1, at('tot:expenses'));
    expect(inside.some((l) => l.id === 'other:blk:expenses')).toBe(true);
    expect(sum(inside.map((l) => l.cells.now?.amountSen ?? 0))).toBe(pnl.totals.expensesSen);
    expect(f.lines[at('net:net')]?.cells.now?.amountSen).toBe(pnl.totals.netProfitSen);
  });
});

describe('a month the books do not hold', () => {
  const books = { ...FAKE_BOOKS, booksFrom: '2026-09' };
  const periods = [fakePeriod('2025-11', books), fakePeriod('2026-10', books), fakePeriod(MONTH, books)];
  it('is said, not printed as zero', () => {
    expect(inBooks(periods[0])).toBe(false);
    const r = { state: 'ready' as const, data: periods };
    expect(periodCell(r, '2025-11', (p) => p.actual?.salesSen)).toEqual({ kind: 'outside' });
    expect(periodCell(r, MONTH, (p) => p.actual?.salesSen)).toEqual({ kind: 'value', value: fakePnl(MONTH, books).totals.tradingIncomeSen });
    expect(changeText({ kind: 'value', value: 5 }, { kind: 'outside' }, 'sen')).toBe('—');
    expect(resultSentence(periods, '2025-11')).toBe('The books hold nothing for 11/2025.');
    expect(trendSentence([periods[2]!])).toBe('Only 11/2026 is in the books, so there is no trend to read yet.');
  });
});

describe('the sentences', () => {
  it('say what the figures say', () => {
    const p = fakePeriod(MONTH, FAKE_BOOKS);
    const at = (salesSen: number, netProfitSen: number) => ({ ...p, actual: { ...p.actual!, baseSen: salesSen, salesSen, netProfitSen } });
    const before = { ...at(80_000_00, 1), key: '2026-10' };
    expect(plain(resultSentence([before, at(100_000_00, 5_000_00)], MONTH))).toBe('Sales in the books were RM 100,000.00, 25.0% more than 10/2026, with a net profit of RM 5,000.00 (5.0% of sales).');
    expect(plain(resultSentence([before, at(60_000_00, -5_000_00)], MONTH))).toBe('Sales in the books were RM 60,000.00, 25.0% less than 10/2026, with a net loss of RM 5,000.00 (-8.3% of sales).');
    const flow = { ...p, cashFlow: { ...p.cashFlow!, netSen: -1_000_00, closingSen: -250_00 } };
    expect(plain(cashSentence([flow], MONTH))).toBe('In the month RM 1,000.00 more went out than came in, leaving an overdrawn balance of RM 250.00 in cash and bank.');
  });
  it('a balance sheet that does not balance is said first', () => {
    const b = fakeBalance(MONTH, FAKE_BOOKS);
    expect(plain(balanceSentence({ ...b, totals: { ...b.totals, checkSen: 12_34 } }))).toContain('out of balance by RM 12.34');
    expect(balanceSheetLines(b).find((l) => l.id === 'tot:assets')?.amountSen).toBe(b.totals.assetsSen);
  });
});
