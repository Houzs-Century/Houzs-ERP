/* A report laid again (owner 2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」): the page
   moves a dragged row itself, on the figures it has read, and the row must stand where the server
   stands it at the next read. Pinned: laid again on its own tree a block is the server's; on another
   tree it is the server's laying of the same lines there. Names and amounts are made up. */

import { describe, expect, test } from 'vitest';
import {
  layOutAgain, layOutBlock, layOutCashRows, layOutWithFigures, placedBy,
  type CashFlowRow, type LaidLine, type LaidNode, type LayoutItem,
} from './report-laying';

const at = (code: string): LayoutItem => ({ kind: 'account', code });
const group = (id: string, children: LayoutItem[], more: { code?: string; hiddenFor?: number[]; totalLabel?: string } = {}): LayoutItem =>
  ({ kind: 'category', id, label: `Group ${id}`, children, ...more });
const line = (code: string, amountSen: number, more: Partial<LaidLine> = {}): LaidLine => ({ code, name: `Name ${code}`, amountSen, ...more });

const LINES: LaidLine[] = [
  line('900-A001', 1_200),
  line('900-B001', 300),
  line('900-C001', -150),
  line('900-D001', 77),
  line('900-S001', 500, { key: 'team:FINANCE', label: 'Finance' }),
  line('900-S001', 250, { key: 'team:HR', label: 'HR' }),
  line('900-Z001', 5),
];
const TREES: Record<string, LayoutItem[]> = {
  'nothing placed': [],
  'some placed': [group('pay', [at('900-S001')], { totalLabel: 'Total pay' }), at('900-B001')],
  'a line moved into the group': [group('pay', [at('900-C001'), at('900-S001')], { totalLabel: 'Total pay' }), at('900-B001')],
  'the group moved behind the line': [at('900-B001'), group('pay', [at('900-S001')], { totalLabel: 'Total pay' })],
  'a line taken out of the tree': [group('pay', [at('900-S001')], { totalLabel: 'Total pay' })],
  'a team account taken out of the tree': [at('900-B001')],
  'a group in a group, one with an account of its own': [group('all', [at('900-Z001'), group('pay', [at('900-D001')], { code: '900-S001' })]), at('900-A001')],
  'a group 2 has unticked': [group('pay', [at('900-S001'), at('900-A001')], { hiddenFor: [2] }), at('900-B001')],
};

describe('a block laid again', () => {
  const pairs = Object.keys(TREES).flatMap((from) => Object.keys(TREES).map((to): [string, string] => [from, to]));

  test.each(pairs)('from "%s" to "%s" it is the block the server lays there, for either company', (from, to) => {
    for (const company of [1, 2]) {
      for (const baseSen of [10_000, null]) {
        const read = layOutBlock(TREES[from]!, LINES, company, baseSen);
        expect(layOutAgain(read, TREES[to]!, company, baseSen)).toEqual(layOutBlock(TREES[to]!, LINES, company, baseSen));
      }
    }
  });

  test('the unplaced keep the order they were read in; a line leaving the tree goes among them by its code', () => {
    const byColumn = [line('900-D001', 1), line('900-A001', 2), line('900-C001', 3), line('900-B001', 4)];
    const read = layOutBlock([at('900-B001')], byColumn, 1, null);
    const codes = (nodes: LaidNode[]) => nodes.map((n) => (n.kind === 'unassigned' ? n.children.map((c) => c.code) : n.code));
    expect(codes(read)).toEqual(['900-B001', ['900-D001', '900-A001', '900-C001']]);
    expect(codes(layOutAgain(read, [at('900-B001')], 1, null))).toEqual(codes(read));
    expect(codes(layOutAgain(read, [], 1, null))).toEqual([['900-B001', '900-D001', '900-A001', '900-C001']]);
  });

  test('a supplier rebate is placed by its key and keeps its figures by month, beside the accounts', () => {
    const REBATE = 'rebate:400-R001:sales';
    const months = (sen: number) => ({ cells: { '2026-09': sen } });
    const lines = [line('700-A001', 40, months(40)), line('700-B001', 9, months(9))];
    const figure: LaidNode = { kind: 'account', id: REBATE, key: REBATE, label: 'Rebate', amountSen: 900, pct: null, ...months(900), children: [] };
    const placed = [group('reb', [at('700-B001'), at(REBATE)])];
    const read = layOutWithFigures([], lines, [figure], 1);
    const laid = layOutAgain(read, placed, 1, null);
    expect(laid).toEqual(layOutWithFigures(placed, lines, [figure], 1));
    expect(laid[0]).toMatchObject({ label: 'Group reb', amountSen: 909, cells: { '2026-09': 909 } });
    expect(layOutAgain(laid, [], 1, null)).toEqual(read);
  });

  test("the orders' own rows, which no layout places, stay at the foot as they stood", () => {
    const sofa: LaidNode = { kind: 'account', id: 'order:SOFA', key: 'order:SOFA', label: 'Sofa', amountSen: 800, pct: null, cells: { total: 800 }, children: [] };
    const read = [...layOutBlock([], LINES, 1, null), sofa];
    const laid = layOutAgain(read, TREES['some placed']!, 1, null);
    expect(laid).toEqual([...layOutBlock(TREES['some placed']!, LINES, 1, null), sofa]);
    expect([placedBy(sofa), placedBy({ id: 'acc:900-A001', code: '900-A001' }), placedBy({ id: 'rebate:400-R001:sales' })]).toEqual([null, '900-A001', 'rebate:400-R001:sales']);
  });
});

describe('the Cash Flow laid from its rows', () => {
  const row = (code: string | null, key: string, totalSen: number, more: Partial<CashFlowRow> = {}): CashFlowRow => ({ code, key, name: `Name ${key}`, totalSen, cells: { BANK: totalSen }, ...more });
  const tree = (paid: LayoutItem[]): LayoutItem[] => [
    { kind: 'category', id: 'in', label: 'Cash in', flow: 'in', totalLabel: 'Total cash in', children: [{ kind: 'account', code: '300-0000', flow: 'in' }] },
    { kind: 'category', id: 'out', label: 'Cash out', flow: 'out', split: { settlement: 1, deposit: 1 }, children: paid },
  ];
  const report = {
    columns: [{ code: '310-0010' }, { code: 'CARD' }],
    receipts: [row('300-0000', '300-0000:Ah Meng', 5_000), row('310-0010', 'XFER:310-0010', 90), row('320-0000', 'XFER:320-0000', 70)],
    payments: [row('900-A001', '900-A001', 1_000), row('900-B001', '900-B001', 501), row('CARD', 'XFER:CARD', 90), row(null, 'ADV', 30)],
  };
  const flat = (nodes: LaidNode[]): unknown[] =>
    nodes.map((n) => [n.label, n.amountSen, n.sd ? [n.sd.settlementSen, n.sd.depositSen] : null, ...(n.children.length > 0 ? [flat(n.children)] : [])]);

  test("a transfer between the report's own columns is off the tree, one to an account left out of them shows; a row with no account is unassigned", () => {
    const laid = layOutCashRows(tree([{ kind: 'account', code: '900-A001', flow: 'out' }]), report, 1);
    expect(flat(laid.nodes)).toEqual([
      ['Cash in', 5_000, null, [['Name 300-0000:Ah Meng', 5_000, null]]],
      ['Cash out', 1_000, [500, 500], [['900-A001 · Name 900-A001', 1_000, [500, 500]]]],
      ['Unassigned receipts', 70, null, [['Name XFER:320-0000', 70, null]]],
      ['Unassigned payments', 531, null, [['900-B001 · Name 900-B001', 501, null], ['Name ADV', 30, null]]],
    ]);
    expect([laid.inSen, laid.outSen]).toEqual([5_070, 1_531]);
  });

  test('a line moved into a group is split as that group is; the surplus does not move', () => {
    const before = layOutCashRows(tree([{ kind: 'account', code: '900-A001', flow: 'out' }]), report, 1);
    const after = layOutCashRows(tree([{ kind: 'account', code: '900-B001', flow: 'out' }, { kind: 'account', code: '900-A001', flow: 'out' }]), report, 1);
    expect(flat(after.nodes)[1]).toEqual(['Cash out', 1_501, [751, 750], [['900-B001 · Name 900-B001', 501, [251, 250]], ['900-A001 · Name 900-A001', 1_000, [500, 500]]]]);
    expect(after.inSen - after.outSen).toBe(before.inSen - before.outSen);
  });
});
