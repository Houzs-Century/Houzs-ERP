/* The running month whole (owner 2026-12-28 「做」: 已经收付的 + 月底前还要收付的). Pinned: Actual and Upcoming added up
   line by line, a line only one has standing where that one has it; a line splits where both split it; each % of the
   sums; a running subtotal is everything above it; the month opens as Actual opened and closes as Upcoming closes;
   what is behind a figure is behind both. Made-up figures. */
import { describe, expect, test } from 'vitest';
import type { LaidNode, SettleDeposit } from '../../../vendor/scm/lib/report-layout';
import type { RpReport } from '../../../vendor/scm/lib/rp-report-queries';
import { monthTotal } from './cashFlowMonthTotal';

type Flow = 'in' | 'out';
const leaf = (flow: Flow, key: string, amountSen: number, sd?: SettleDeposit): LaidNode => (
  { kind: 'account', id: `${flow}:acc:${key}`, key, code: key, label: key, flow, amountSen, pct: 0, cells: { X: amountSen }, children: [], ...(sd ? { sd } : {}) });
const top = (flow: Flow, id: string, children: LaidNode[], sd?: SettleDeposit): LaidNode => (
  { kind: 'category', id, label: id, flow, totalLabel: `Total ${id}`, amountSen: children.reduce((n, k) => n + k.amountSen, 0), pct: 0, cells: {}, children, ...(sd ? { sd } : {}) });
const running = (amountSen: number, sd?: SettleDeposit): LaidNode => ({ kind: 'subtotal', id: 'sub', label: 'Surplus', amountSen, pct: null, children: [], ...(sd ? { sd } : {}) });
const parts = (settlementSen: number, depositSen: number): SettleDeposit => ({ settlementSen, depositSen });

const reportOf = (opening: number, inSen: number, outSen: number, tree: LaidNode[], over: Partial<RpReport> = {}): RpReport => ({
  from: '2026-12-01', to: '2026-12-31', byParty: false, columns: [{ code: 'BANK', name: 'Bank' }, { code: 'CARD', name: 'Card' }], opening: { BANK: opening },
  receipts: [], payments: [], entries: [], card: { takingsSen: 1, transitSen: 2, codes: ['C'] },
  totals: { receipts: {}, payments: {}, closing: {}, openingTotalSen: opening, receiptsTotalSen: inSen, paymentsTotalSen: outSen, closingTotalSen: opening + inSen - outSen },
  layout: { stored: true, tree, inSen, outSen },
  ...over,
});

const ACTUAL = reportOf(1_000, 900, 400, [
  top('in', 'cash-in', [leaf('in', 'sales', 600, parts(200, 400)), leaf('in', 'other', 300)]),
  top('out', 'purchases', [leaf('out', 'sofa', 300), leaf('out', 'beds', 100)]),
  running(500),
], {
  receipts: [{ key: 'sales', code: 'sales', name: 'sales', cells: { BANK: 600 }, totalSen: 600 }, { key: 'other', code: 'other', name: 'other', cells: { BANK: 300 }, totalSen: 300 }],
  entries: [{ jeNo: 'JE-1', entryDate: '2026-12-05', sourceType: 'PV', sourceDocNo: 'PV-1', orderNo: null, narration: null, party: 'A', side: 'P', rowKey: 'sofa', column: 'BANK', sen: 300 }],
});
const UPCOMING = reportOf(1_500, 200, 700, [
  top('in', 'cash-in', [leaf('in', 'sales', 200, parts(150, 50))]),
  top('out', 'purchases', [leaf('out', 'sofa', 200), leaf('out', 'chairs', 50), leaf('out', 'beds', 150)]),
  top('out', 'rent', [leaf('out', 'hall', 300)]),
  running(-500),
], {
  columns: [{ code: 'FORECAST', name: 'Upcoming' }], opening: { FORECAST: 1_500 },
  receipts: [{ key: 'sales', code: 'sales', name: 'sales', cells: { FORECAST: 200 }, totalSen: 200 }],
  payments: [{ key: 'hall', code: 'hall', name: 'hall', cells: { FORECAST: 300 }, totalSen: 300 }],
  entries: [{ jeNo: '', entryDate: '2026-12-01', sourceType: 'FORECAST_BILL', sourceDocNo: 'B-1', orderNo: null, narration: 'due', party: 'A', side: 'P', rowKey: 'sofa', column: 'FORECAST', sen: 200 }],
});
const flat = (nodes: LaidNode[]): Array<[string, number]> => nodes.flatMap((n) => [[n.id, n.amountSen] as [string, number], ...flat(n.children)]);
const find = (nodes: LaidNode[], id: string): LaidNode => nodes.flatMap(function all(n): LaidNode[] { return [n, ...n.children.flatMap(all)]; }).find((n) => n.id === id)!;

describe('Month total = Actual + Upcoming', () => {
  const total = monthTotal(ACTUAL, UPCOMING);

  test('every line added up, a line only Upcoming has standing after the line before it there; the subtotal is all above it', () => {
    expect(flat(total.layout.tree)).toEqual([
      ['cash-in', 1_100], ['in:acc:sales', 800], ['in:acc:other', 300],
      ['purchases', 800], ['out:acc:sofa', 500], ['out:acc:chairs', 50], ['out:acc:beds', 250],
      ['rent', 300], ['out:acc:hall', 300],
      ['sub', 0],
    ]);
  });

  test('a line splits into Settlement and Deposit where both split it; one the other leaves whole stays whole', () => {
    expect(find(total.layout.tree, 'in:acc:sales').sd).toEqual(parts(350, 450));
    expect(find(total.layout.tree, 'cash-in').sd).toBeUndefined();
    const whole = monthTotal(
      reportOf(0, 10, 0, [top('in', 'cash-in', [leaf('in', 'sales', 10)], undefined)]),
      reportOf(0, 5, 0, [top('in', 'cash-in', [leaf('in', 'sales', 5, parts(5, 0))], parts(5, 0))]),
    );
    expect(find(whole.layout.tree, 'in:acc:sales').sd).toBeUndefined();
    const both = monthTotal(
      reportOf(0, 10, 0, [top('in', 'cash-in', [leaf('in', 'sales', 10, parts(4, 6))], parts(4, 6)), running(10, parts(4, 6))]),
      reportOf(10, 5, 0, [top('in', 'cash-in', [leaf('in', 'sales', 5, parts(5, 0))], parts(5, 0)), running(5, parts(5, 0))]),
    );
    expect([find(both.layout.tree, 'cash-in').sd, find(both.layout.tree, 'sub').sd]).toEqual([parts(9, 6), parts(9, 6)]);
  });

  test("each % is of the sums: a receipt of the first In category, a payment of the month's payments; a subtotal none", () => {
    expect(['cash-in', 'in:acc:sales', 'purchases', 'out:acc:hall', 'sub'].map((id) => find(total.layout.tree, id).pct)).toEqual([100, 72.7, 72.7, 27.3, null]);
    expect(monthTotal(reportOf(0, 0, 0, []), reportOf(0, 0, 0, [])).layout.tree).toEqual([]);
  });

  test('the month opens as Actual opened and closes as Upcoming closes, on one column with no figure per bank account', () => {
    expect(total.totals).toMatchObject({ openingTotalSen: 1_000, receiptsTotalSen: 1_100, paymentsTotalSen: 1_100, closingTotalSen: 1_000 });
    expect(total.totals.closingTotalSen).toBe(UPCOMING.totals.closingTotalSen);
    expect(total.columns.map((c) => c.code)).toEqual(['MONTH']);
    expect(total.opening).toEqual({ MONTH: 1_000 });
    expect(find(total.layout.tree, 'out:acc:sofa').cells).toEqual({ MONTH: 500 });
    expect([total.layout.inSen, total.layout.outSen]).toEqual([1_100, 1_100]);
  });

  test('the rows and the entries of both; the two reports are left as they were', () => {
    expect(total.receipts.map((r) => [r.key, r.totalSen, r.cells])).toEqual([['sales', 800, { MONTH: 800 }], ['other', 300, { MONTH: 300 }]]);
    expect(total.payments.map((r) => [r.key, r.totalSen])).toEqual([['hall', 300]]);
    expect(total.entries.map((e) => e.sen)).toEqual([300, 200]);
    expect(flat(ACTUAL.layout.tree)[1]).toEqual(['in:acc:sales', 600]);
    expect(find(ACTUAL.layout.tree, 'in:acc:sales').cells).toEqual({ X: 600 });
  });
});
