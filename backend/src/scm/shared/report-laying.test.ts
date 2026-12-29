/* A report laid again (owner 2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」): the page
   moves a dragged row itself, on the figures it has read, and the row must stand where the server
   stands it at the next read. Pinned: laid again on its own tree a block is the server's; on another
   tree it is the server's laying of the same lines there. Names and amounts are made up. */

import { describe, expect, test } from 'vitest';
import {
  PNL_BLOCK_KEYS, eachPnlBlock, laidSum, layOutAgain, layOutBlock, layOutCashRows, layOutPnl, layOutPnlAgain, ownSum, placedBy, pnlPlaces, pnlTotals, withCharges,
  type CashFlowRow, type LaidLine, type LaidNode, type LayoutItem, type PnlBlock, type PnlLaid,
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
    const server = (items: LayoutItem[]): LaidNode[] =>
      layOutPnl(eachPnlBlock((b) => (b === 'otherIncome' ? { lines, figures: [figure] } : { lines: [], figures: [] })), { otherIncome: items }, 1, null).otherIncome;
    const read = server([]);
    const laid = layOutAgain(read, placed, 1, null);
    expect(laid).toEqual(server(placed));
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

/* A line in another block of the P&L (owner 2026-12-28: 「P&L 也要能随便拖， total sub total会自动算」): the
   blocks it leaves and enters add up again, its own figure and the net profit are what they were. */
describe('the P&L across its blocks', () => {
  const REBATE = 'rebate:400-R001:sales';
  const inMonths = (code: string, a: number, b: number, more: Partial<LaidLine> = {}): LaidLine => line(code, a + b, { cells: { a, b }, ...more });
  const figure = (id: string, a: number, b: number): LaidNode => ({ kind: 'account', id, key: id, label: `Figure ${id}`, amountSen: a + b, pct: null, cells: { a, b }, children: [] });
  const OWN: Record<PnlBlock, { lines: LaidLine[]; figures: LaidNode[] }> = {
    tradingIncome: { lines: [inMonths('500-0000', 60_000, 40_000), inMonths('510-0000', -2_000, 0)], figures: [figure('order:sofa', 700, 0)] },
    costOfSales: { lines: [inMonths('600-0000', 25_000, 15_000), inMonths('610-0000', -500, 0)], figures: [] },
    otherIncome: { lines: [inMonths('530-0000', 1_000, 2_000)], figures: [figure(REBATE, 0, 900)] },
    expenses: {
      lines: [inMonths('900-A001', 1_200, 0), inMonths('900-C001', 3_000, 2_000), inMonths('900-S001', 400, 100, { key: 'team:FINANCE' }), inMonths('900-S001', 0, 250, { key: 'team:HR' })],
      figures: [],
    },
    taxation: { lines: [inMonths('950-0000', 0, 700)], figures: [] },
  };
  type Blocks = Partial<Record<PnlBlock, LayoutItem[]>>;
  const OWN_TREE: Blocks = {
    tradingIncome: [at('500-0000'), at('510-0000')], costOfSales: [at('600-0000')], otherIncome: [group('oi', [at('530-0000'), at(REBATE)])],
    expenses: [group('pay', [at('900-S001')]), group('sell', [at('900-C001')])], taxation: [at('950-0000')],
  };
  const LAYOUTS: Record<string, Blocks> = {
    'nothing placed': {},
    'every line in its own block': OWN_TREE,
    'a group of expenses under the cost of sales': { ...OWN_TREE, costOfSales: [at('600-0000'), group('sell', [at('900-C001')])], expenses: [group('pay', [at('900-S001')])] },
    'the other income under the cost of sales': { ...OWN_TREE, costOfSales: [at('600-0000'), group('less', [at(REBATE), at('530-0000')])], otherIncome: [] },
    'a cost among the income, the pay under it': { ...OWN_TREE, tradingIncome: [group('in', [at('500-0000'), at('610-0000'), at('900-S001')])], expenses: [at('900-C001')] },
    'the tax among the expenses, an expense as tax': { ...OWN_TREE, expenses: [at('950-0000')], taxation: [at('900-A001')] },
    'moved in a group 2 has unticked': { ...OWN_TREE, costOfSales: [group('sell', [at('900-C001'), at(REBATE)], { hiddenFor: [2] })], expenses: [], otherIncome: [] },
    'under a group with an account of its own': { ...OWN_TREE, otherIncome: [group('tax', [at('530-0000')], { code: '950-0000' })], taxation: [] },
  };
  const totalsOf = (laid: PnlLaid, cell: string | null) => pnlTotals((b) => laidSum(laid[b], cell));
  const lay = (blocks: Blocks, company = 1, baseSen: number | null = 98_000): PnlLaid => layOutPnl(OWN, blocks, company, baseSen);
  const leavesOf = (nodes: readonly LaidNode[]): LaidNode[] => nodes.flatMap((n) => (n.children.length > 0 ? leavesOf(n.children) : [n]));

  test.each(Object.keys(LAYOUTS))('"%s": nothing is lost, each group and block adds up, a block’s own lines and the net profit come to the same', (name) => {
    const plain = lay({});
    for (const company of [1, 2]) {
      const laid = lay(LAYOUTS[name]!, company);
      const keys = (x: PnlLaid) => PNL_BLOCK_KEYS.flatMap((b) => leavesOf(x[b]).map((n) => n.key)).sort();
      expect(keys(laid)).toEqual(keys(plain));
      for (const cell of [null, 'a', 'b']) {
        expect(totalsOf(laid, cell).netProfitSen).toBe(totalsOf(plain, cell).netProfitSen);
        for (const b of PNL_BLOCK_KEYS) {
          expect(laidSum(laid[b], cell)).toBe(leavesOf(laid[b]).reduce((s, n) => s + (cell ? n.cells![cell]! : n.amountSen), 0));
          expect(ownSum(laid, b, cell)).toBe(laidSum(plain[b], cell));
        }
      }
    }
  });

  test('a group of expenses under the cost of sales: the gross profit falls by it, its own figures and % stay', () => {
    const [own, moved] = [lay(OWN_TREE), lay(LAYOUTS['a group of expenses under the cost of sales']!)];
    const group = (x: PnlLaid) => [...x.expenses, ...x.costOfSales].find((n) => n.id === 'sell')!;
    expect(group(moved)).toEqual({ ...group(own), children: [{ ...group(own).children[0]!, home: 'expenses' }] });
    expect(totalsOf(moved, null)).toEqual({
      ...totalsOf(own, null), costOfSalesSen: 39_500 + 5_000, grossProfitSen: totalsOf(own, null).grossProfitSen - 5_000, expensesSen: totalsOf(own, null).expensesSen - 5_000,
    });
  });

  test('a line whose block reads the other way is turned: an income under the cost of sales takes from the cost', () => {
    const [group] = lay(LAYOUTS['the other income under the cost of sales']!).costOfSales.filter((n) => n.id === 'less');
    expect(group).toMatchObject({ amountSen: -3_900, pct: -4, cells: { a: -1_000, b: -2_900 } });
    expect(group!.children.map((n) => [n.key, n.amountSen, n.home])).toEqual([[REBATE, -900, 'otherIncome'], ['530-0000', -3_000, 'otherIncome']]);
    const income = lay(LAYOUTS['a cost among the income, the pay under it']!).tradingIncome[0]!;
    expect(income.children.map((n) => [n.key, n.amountSen, n.home])).toEqual([
      ['500-0000', 100_000, undefined], ['610-0000', 500, 'costOfSales'], ['team:FINANCE', -500, 'expenses'], ['team:HR', -250, 'expenses'],
    ]);
  });

  test("a company that unticked the group has its lines under Unassigned in their own blocks; the orders' own rows stay at the foot", () => {
    const laid = lay(LAYOUTS['moved in a group 2 has unticked']!, 2);
    expect(laid.costOfSales.map((n) => n.id)).toEqual(['unassigned']);
    expect(laid.expenses[0]!.children.map((n) => [n.key, n.home])).toEqual([['900-A001', undefined], ['900-C001', undefined], ['team:FINANCE', undefined], ['team:HR', undefined]]);
    expect(laid.otherIncome[0]!.children.map((n) => n.key)).toEqual(['530-0000', REBATE]);
    expect(laid.tradingIncome.at(-1)).toEqual(OWN.tradingIncome.figures[0]);
  });

  const pairs = Object.keys(LAYOUTS).flatMap((from) => Object.keys(LAYOUTS).map((to): [string, string] => [from, to]));
  test.each(pairs)('laid again from "%s" to "%s" it is the P&L the server lays there', (from, to) => {
    for (const company of [1, 2]) {
      for (const baseSen of [98_000, null]) {
        expect(layOutPnlAgain(lay(LAYOUTS[from]!, company, baseSen), LAYOUTS[to]!, company, baseSen)).toEqual(lay(LAYOUTS[to]!, company, baseSen));
      }
    }
  });

  test("the charges between departments reach the profit and nothing over it", () => {
    const own = totalsOf(lay(OWN_TREE), null);
    expect(withCharges(own, -1_250)).toEqual({ ...own, betweenSen: -1_250, profitBeforeTaxSen: own.profitBeforeTaxSen - 1_250, netProfitSen: own.netProfitSen - 1_250 });
    expect(own.profitBeforeTaxSen - own.netProfitSen).toBe(own.taxationSen);
  });

  test('a code in two blocks stands in the first of them; a group stands for its own account too', () => {
    const blocks = { otherIncome: [group('x', [at('900-A001')], { code: '530-0000' })], expenses: [at('900-A001'), at('530-0000')] };
    expect([...pnlPlaces(blocks, 1)]).toEqual([['530-0000', 'otherIncome'], ['900-A001', 'otherIncome']]);
    expect(pnlPlaces({ otherIncome: [group('x', [at('900-A001')], { hiddenFor: [2] })] }, 2).size).toBe(0);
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
