/* A Finance table's rows as its layout knows them (owner 2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」): what
   each id a statement or a grid prints stands for, the id a total is dropped on by, and the lines of several columns put in
   the layout's order. Made-up accounts. */
import { describe, expect, test } from 'vitest';
import type { Layout, LayoutItem } from '../../../vendor/scm/lib/report-layout';
import type { StatementLine } from './statementColumns';
import { dropId, gridRows, inLayoutOrder, statementRows } from './tableRows';

const line = (id: string, depth: number, more: Partial<StatementLine> = {}): StatementLine => ({ id, label: id, kind: 'row', depth, cells: {}, ...more });
const at = (code: string): LayoutItem => ({ kind: 'account', code });
const group = (id: string, children: LayoutItem[], more: object = {}): LayoutItem => ({ kind: 'category', id, label: id, children, ...more });

describe('what a statement row is', () => {
  const is = (id: string, more: Partial<StatementLine> = {}, depth = 2) => statementRows([line(id, depth, more)]).map((r) => [r.node, r.line && [r.line.code, r.line.flow, r.line.part]])[0];
  test.each([
    ['a block', 'blk:expenses', { kind: 'block' }, 0, ['expenses', null]],
    ['a total', 'tot:expenses', { kind: 'total' }, 0, ['tot:expenses', null]],
    ['a group', 'pay', { kind: 'category' }, 1, ['pay', null]],
    ['an account', 'acc:900-A001', { code: '900-A001' }, 2, ['acc:900-A001', ['900-A001', null, false]]],
    ["one of an account's teams", 'acc:team:HR', { code: '900-S001' }, 2, ['acc:team:HR', ['900-S001', null, false]]],
    ["a block's Unassigned", 'unassigned:expenses', { kind: 'unassigned' }, 1, ['unassigned', null]],
    ['a group under its block', 'expenses|pay', { kind: 'category' }, 1, ['pay', null]],
    ['an account under its block', 'expenses|acc:900-A001', { code: '900-A001' }, 2, ['acc:900-A001', ['900-A001', null, false]]],
    ['a rebate under its block', 'otherIncome|rebate:400-R001:sponsor', {}, 2, ['rebate:400-R001:sponsor', ['rebate:400-R001:sponsor', null, false]]],
    ["the orders' own row", 'tradingIncome|order:SOFA', {}, 2, ['order:SOFA', null]],
    ['only on Performance', 'expenses|only:expenses|900-B001', { code: '900-B001' }, 2, ['only:expenses|900-B001', null]],
    ['money in', 'in:acc:590-0000', { code: '590-0000' }, 1, ['in:acc:590-0000', ['590-0000', 'in', false]]],
    ['money in less out', 'net:acc:350-0000', { code: '350-0000' }, 1, ['net:acc:350-0000', ['350-0000', 'net', false]]],
    ['a transfer', 'out:acc:XFER:310-0099', { code: '310-0099' }, 1, ['out:acc:XFER:310-0099', ['310-0099', 'out', false]]],
    ['a customer', 'in:acc:300-0000:C-001', { code: '300-0000' }, 2, ['in:acc:300-0000:C-001', ['300-0000', 'in', true]]],
    ["a kind of customers' money", 'in:grp:300-0000:DEP', { kind: 'category' }, 1, ['in:grp:300-0000:DEP', ['300-0000', 'in', true]]],
    ['the opening bills of a group', 'out:acc:OPENING-BILLS:pay', {}, 2, ['out:acc:OPENING-BILLS:pay', null]],
  ] as const)('%s', (_name, id, more, depth, want) => {
    expect(is(id, more, depth)).toEqual(want);
  });

  test('one that stands in another block says which it is of', () => {
    const [own, moved] = statementRows([line('acc:900-A001', 1, { code: '900-A001' }), line('acc:900-A002', 1, { code: '900-A002', home: 'otherIncome' })]);
    expect([own!.line!.home, moved!.line!.home]).toEqual([null, 'otherIncome']);
  });

  test('its name is read without the code printed before it', () => {
    expect(statementRows([line('acc:900-A001', 1, { code: '900-A001', label: '900-A001 · ADVERT' })])[0]!.label).toBe('ADVERT');
  });

  test("a total is dropped on by its group's id, a block's by its title's", () => {
    expect([dropId({ id: 'sub:pay', totalOf: 'pay' }), dropId({ id: 'tot:expenses' }), dropId({ id: 'pay' })]).toEqual(['total:pay', 'total:blk:expenses', 'pay']);
  });
});

test("a grid's rows: each under its block, a group's id without the block's before it", () => {
  const rows = [{ id: 'expenses', label: 'Expenses', cells: {}, kids: [{ id: 'expenses:pay', label: 'Pay', cells: {}, kids: [{ id: 'expenses:acc:900-S001', label: 'SALARY', cells: {} }] }] }];
  const of = (home: 'otherIncome' | null) => gridRows(rows, (id) => (id === 'expenses:acc:900-S001' ? { code: '900-S001', home } : null)).map((r) => [r.id, r.depth, r.node, r.line && [r.line.code, r.line.home]]);
  expect(of(null)).toEqual([
    ['expenses', 0, 'expenses', null], ['expenses:pay', 1, 'pay', null], ['expenses:acc:900-S001', 2, 'acc:900-S001', ['900-S001', null]],
  ]);
  expect(of('otherIncome').at(-1)).toEqual(['expenses:acc:900-S001', 2, 'acc:900-S001', ['900-S001', 'otherIncome']]);
});

describe("lines in the layout's order", () => {
  const order = (report: 'pnl' | 'rp', layout: Layout, lines: StatementLine[]) => inLayoutOrder(report, lines, layout).map((l) => l.id);
  const acc = (code: string, depth: number, more: Partial<StatementLine> = {}) => line(`acc:${code}`, depth, { code, ...more });

  test("each group's own lines, the account it stands for first; what no layout places keeps its place", () => {
    const layout: Layout = { version: 1, blocks: { expenses: [group('pay', [at('900-S001'), at('900-S002')], { code: '900-S000' }), at('900-A001'), group('office', [at('900-U001')]), group('unseen', [at('900-X001'), at('900-X002')], { hiddenFor: [1] })] } };
    const lines = [
      line('blk:expenses', 0, { kind: 'block' }), line('fairs:expenses', 1, { kind: 'category' }), line('fair:rental', 2),
      line('office', 1, { kind: 'category' }), acc('900-U001', 2), acc('900-A001', 1),
      line('pay', 1, { kind: 'category' }), acc('900-S002', 2), acc('900-S001', 2), acc('900-S000', 2),
      line('unassigned:expenses', 1, { kind: 'unassigned' }), acc('900-X002', 2), acc('900-X001', 2), line('tot:expenses', 0, { kind: 'total' }), line('net:net', 0, { kind: 'net' }),
    ];
    expect(order('pnl', layout, lines)).toEqual([
      'blk:expenses', 'fairs:expenses', 'fair:rental', 'pay', 'acc:900-S000', 'acc:900-S001', 'acc:900-S002', 'acc:900-A001', 'office', 'acc:900-U001',
      'unassigned:expenses', 'acc:900-X002', 'acc:900-X001', 'tot:expenses', 'net:net',
    ]);
    expect(order('pnl', { version: 1, blocks: {} }, lines)).toEqual(lines.map((l) => l.id));
  });

  test("the Cash Flow's sections with their totals and the running subtotals; the unassigned and the balances stay last", () => {
    const layout: Layout = { version: 1, blocks: { accounts: [group('in', [at('300-0000')], { flow: 'in' }), { kind: 'subtotal', id: 'sum', label: 'Sum' }, group('out', [], { flow: 'out' })] } };
    const lines = ['blk:out', 'tot:out', 'sum', 'blk:in', 'tot:in', 'blk:unassigned:out', 'tot:unassigned:out', 'net:surplus', 'bal:closing'].map((id) => line(id, 0));
    expect(order('rp', layout, lines)).toEqual(['blk:in', 'tot:in', 'sum', 'blk:out', 'tot:out', 'blk:unassigned:out', 'tot:unassigned:out', 'net:surplus', 'bal:closing']);
  });
});
