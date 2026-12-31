/* The editor's operations on a report layout (owner 2026-09-14, docs/bugs/0911).
   Every one returns a new tree and leaves the given one alone; an account is
   never lost by moving, deleting or unticking the shelf it sits on. */

import { describe, expect, test } from 'vitest';
import { eachPnlBlock, type PnlBlock } from '../../shared/report-laying';
import {
  accountKey, addCategory, addSubtotal, blockOfKey, categoryIds, flattenLaid, fmtPct, foldsChildren, folderOpen, itemKey, laidDepth, leafKeys, linesVisible, moveWithinSiblings, newCategoryId, newSubtotalId, pctOf, placeItem,
  removeCategory, removeSubtotal, renameCategory, setAccountFlow, setAccountSplit, setCategoryFlow, setCategorySplit, setCategoryTick, setTotalLabel, splitChoice, splitOfChoice, splitPart, splitWord,
  blockShows, crossesBlocks, placeBehind, unplaceAccount, unplacedAccounts, withMove,
  type DropTarget, type LaidNode, type Layout, type LayoutAccountRow, type LayoutBlockDef, type LayoutCategory, type LayoutItem, type LayoutMove, type ReportKey, type WholeBlock,
} from './report-layout';

const layout = (): Layout => ({
  version: 1,
  blocks: {
    tradingIncome: [{ kind: 'account', code: '501-0000' }],
    expenses: [
      {
        kind: 'category', id: 'acc:900-0000', label: 'Operating Expense', code: '900-0000',
        children: [
          { kind: 'account', code: '900-A001' },
          { kind: 'category', id: 'acc:900-A002', label: 'ADVERTISEMENT', code: '900-A002', children: [{ kind: 'account', code: '900-A014' }] },
        ],
      },
      { kind: 'account', code: '900-O001' },
    ],
  },
});

const shape = (items: LayoutItem[]): unknown[] =>
  items.map((it) => (it.kind === 'account' ? it.code : it.kind === 'subtotal' ? { subtotal: it.id } : { [it.id]: shape(it.children) }));

describe('moving among siblings', () => {
  test('down swaps with the next; the ends stay put; the given tree is untouched', () => {
    const before = layout();
    const snapshot = JSON.stringify(before);
    const down = moveWithinSiblings(before, 'expenses', accountKey('900-A001'), 1);
    expect(shape(down.blocks.expenses!)).toEqual([{ 'acc:900-0000': [{ 'acc:900-A002': ['900-A014'] }, '900-A001'] }, '900-O001']);
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(moveWithinSiblings(before, 'expenses', 'acc:900-0000', -1)).toBe(before);
    expect(moveWithinSiblings(before, 'expenses', accountKey('nope'), 1)).toBe(before);
  });

  test('a top-level item moves among the block\'s roots', () => {
    const up = moveWithinSiblings(layout(), 'expenses', accountKey('900-O001'), -1);
    expect(shape(up.blocks.expenses!)).toEqual(['900-O001', { 'acc:900-0000': ['900-A001', { 'acc:900-A002': ['900-A014'] }] }]);
  });
});

describe('categories', () => {
  test('rename, add at the top or under a parent, delete promotes what it held', () => {
    let l = renameCategory(layout(), 'acc:900-A002', 'Marketing');
    expect((l.blocks.expenses![0] as { children: Array<{ label?: string }> }).children[1]!.label).toBe('Marketing');
    l = addCategory(l, 'expenses', null, 'Staff', 'cat:staff');
    l = addCategory(l, 'expenses', 'cat:staff', 'Salaries', 'cat:sal');
    expect(shape(l.blocks.expenses!)).toEqual([
      { 'acc:900-0000': ['900-A001', { 'acc:900-A002': ['900-A014'] }] }, '900-O001', { 'cat:staff': [{ 'cat:sal': [] }] },
    ]);
    expect(addCategory(l, 'expenses', accountKey('900-O001'), 'X', 'cat:x')).toBe(l);
    l = removeCategory(l, 'acc:900-A002');
    expect(shape(l.blocks.expenses!)).toEqual([{ 'acc:900-0000': ['900-A001', '900-A014'] }, '900-O001', { 'cat:staff': [{ 'cat:sal': [] }] }]);
    l = removeCategory(l, 'acc:900-0000');
    expect(shape(l.blocks.expenses!)).toEqual(['900-A001', '900-A014', '900-O001', { 'cat:staff': [{ 'cat:sal': [] }] }]);
  });

  test('a tick is per company: untick adds the id, tick removes it, none left means the field goes', () => {
    let l = setCategoryTick(layout(), 'acc:900-0000', 2, false);
    const cat = () => l.blocks.expenses![0] as { hiddenFor?: number[] };
    expect(cat().hiddenFor).toEqual([2]);
    l = setCategoryTick(l, 'acc:900-0000', 1, false);
    expect(cat().hiddenFor).toEqual([1, 2]);
    l = setCategoryTick(l, 'acc:900-0000', 2, true);
    expect(cat().hiddenFor).toEqual([1]);
    l = setCategoryTick(l, 'acc:900-0000', 1, true);
    expect(cat().hiddenFor).toBeUndefined();
  });
});

describe('placing an item', () => {
  test('into a category appends; before an item inserts above it; end goes last at the top', () => {
    const a014: LayoutItem = { kind: 'account', code: '900-A014' };
    let l = placeItem(layout(), 'expenses', a014, { kind: 'before', key: accountKey('900-A001') });
    expect(shape(l.blocks.expenses!)).toEqual([{ 'acc:900-0000': ['900-A014', '900-A001', { 'acc:900-A002': [] }] }, '900-O001']);
    l = placeItem(l, 'expenses', { kind: 'account', code: '900-O001' }, { kind: 'into', categoryId: 'acc:900-A002' });
    expect(shape(l.blocks.expenses!)).toEqual([{ 'acc:900-0000': ['900-A014', '900-A001', { 'acc:900-A002': ['900-O001'] }] }]);
    l = placeItem(l, 'expenses', { kind: 'account', code: '900-A001' }, { kind: 'end' });
    expect(shape(l.blocks.expenses!)).toEqual([{ 'acc:900-0000': ['900-A014', { 'acc:900-A002': ['900-O001'] }] }, '900-A001']);
  });

  test('an account from Unassigned — not in the tree yet — is added where it is dropped', () => {
    const l = placeItem(layout(), 'expenses', { kind: 'account', code: '900-N001' }, { kind: 'into', categoryId: 'acc:900-0000' });
    expect(shape(l.blocks.expenses!)).toEqual([{ 'acc:900-0000': ['900-A001', { 'acc:900-A002': ['900-A014'] }, '900-N001'] }, '900-O001']);
  });

  test('a category never goes into itself or under its own children', () => {
    const before = layout();
    const op = before.blocks.expenses![0]!;
    expect(placeItem(before, 'expenses', op, { kind: 'into', categoryId: 'acc:900-0000' })).toBe(before);
    expect(placeItem(before, 'expenses', op, { kind: 'into', categoryId: 'acc:900-A002' })).toBe(before);
    expect(placeItem(before, 'expenses', op, { kind: 'before', key: accountKey('900-A014') })).toBe(before);
    const moved = placeItem(before, 'expenses', op, { kind: 'end' });
    expect(shape(moved.blocks.expenses!)).toEqual(['900-O001', { 'acc:900-0000': ['900-A001', { 'acc:900-A002': ['900-A014'] }] }]);
  });

  test('unplacing an account takes the leaf out; a category or a stranger is left alone', () => {
    const l = unplaceAccount(layout(), '900-A014');
    expect(shape(l.blocks.expenses!)).toEqual([{ 'acc:900-0000': ['900-A001', { 'acc:900-A002': [] }] }, '900-O001']);
    const before = layout();
    expect(unplaceAccount(before, '900-0000')).toBe(before);
  });

  test('blockOfKey finds the block an item sits in', () => {
    expect(blockOfKey(layout(), accountKey('900-A014'))).toBe('expenses');
    expect(blockOfKey(layout(), accountKey('501-0000'))).toBe('tradingIncome');
    expect(blockOfKey(layout(), 'cat:none')).toBeNull();
  });
});

describe('a move made straight on a report, and taken back', () => {
  const FEE: LayoutItem = { kind: 'account', code: '900-A001' };
  const OFFICE: LayoutItem = { kind: 'account', code: '900-O001' };
  const group = (l: Layout, id: string): LayoutItem => [...l.blocks.expenses!, ...(l.blocks.expenses![0] as LayoutCategory).children].find((it) => itemKey(it) === id)!;
  const moved = (item: LayoutItem, to: LayoutMove['to'], l = layout()) => { const next = withMove(l, { block: 'expenses', item, to }); return next && shape(next.blocks.expenses!); };

  test('the place right behind an item: before the next one, else the end of its group, else of the block; none for one the block does not hold', () => {
    const behind = (key: string, block = 'expenses') => placeBehind(layout(), block, key);
    expect(behind(accountKey('900-A001'))).toEqual({ kind: 'before', key: 'acc:900-A002' });
    expect(behind(accountKey('900-A014'))).toEqual({ kind: 'into', categoryId: 'acc:900-A002' });
    expect(behind('acc:900-A002')).toEqual({ kind: 'into', categoryId: 'acc:900-0000' });
    expect(behind('acc:900-0000')).toEqual({ kind: 'before', key: accountKey('900-O001') });
    expect(behind(accountKey('900-O001'))).toEqual({ kind: 'end' });
    expect(behind(accountKey('501-0000'))).toBeNull();
    expect(behind(accountKey('900-O001'), 'taxation')).toBeNull();
  });

  test('an account goes to a place in the tree or out of it, a group to a place alone; the given tree is untouched', () => {
    const before = layout();
    const snapshot = JSON.stringify(before);
    expect(moved(FEE, { kind: 'into', categoryId: 'acc:900-A002' }, before)).toEqual([{ 'acc:900-0000': [{ 'acc:900-A002': ['900-A014', '900-A001'] }] }, '900-O001']);
    expect(moved(FEE, 'unassigned', before)).toEqual([{ 'acc:900-0000': [{ 'acc:900-A002': ['900-A014'] }] }, '900-O001']);
    expect(moved({ kind: 'account', code: '900-H010' }, { kind: 'before', key: accountKey('900-O001') }, before)).toEqual([
      { 'acc:900-0000': ['900-A001', { 'acc:900-A002': ['900-A014'] }] }, '900-H010', '900-O001',
    ]);
    expect(moved(group(before, 'acc:900-A002'), { kind: 'end' }, before)).toEqual([{ 'acc:900-0000': ['900-A001'] }, '900-O001', { 'acc:900-A002': ['900-A014'] }]);
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  test('nothing to save where it changes nothing or cannot be made', () => {
    const l = layout();
    expect(moved(FEE, { kind: 'before', key: 'acc:900-A002' })).toBeNull();
    expect(moved(OFFICE, { kind: 'end' })).toBeNull();
    expect(moved({ kind: 'account', code: '900-H010' }, 'unassigned')).toBeNull();
    expect(moved(FEE, { kind: 'before', key: accountKey('900-X999') })).toBeNull();
    expect(moved(FEE, { kind: 'into', categoryId: 'cat:gone' })).toBeNull();
    expect(moved(group(l, 'acc:900-0000'), { kind: 'into', categoryId: 'acc:900-A002' }, l)).toBeNull();
    expect(moved(group(l, 'acc:900-A002'), 'unassigned', l)).toBeNull();
  });

  test('whatever was moved anywhere, put back behind where it stood is the tree as it was', () => {
    const l = layout();
    const items: LayoutItem[] = [FEE, OFFICE, { kind: 'account', code: '900-A014' }, group(l, 'acc:900-0000'), group(l, 'acc:900-A002')];
    const places: Array<LayoutMove['to']> = [
      'unassigned', { kind: 'end' }, ...items.map((it): DropTarget => ({ kind: 'before', key: itemKey(it) })),
      ...['acc:900-0000', 'acc:900-A002'].map((categoryId): DropTarget => ({ kind: 'into', categoryId })),
    ];
    const taken = items.flatMap((item) => places.flatMap((to) => {
      const next = withMove(l, { block: 'expenses', item, to });
      return next ? [withMove(next, { block: 'expenses', item, to: placeBehind(l, 'expenses', itemKey(item))! })] : [];
    }));
    expect(taken.length).toBeGreaterThan(15);
    for (const back of taken) expect(back).toEqual(l);
  });
});

describe('from block to block of the P&L (owner 2026-12-29: 「PNL 大组拖着大组分类可以做了」)', () => {
  const two = (): Layout => ({
    version: 1,
    blocks: {
      otherIncome: [{ kind: 'category', id: 'cat:extras', label: 'Extras', children: [{ kind: 'account', code: '599-0001' }] }, { kind: 'account', code: '599-0002' }],
      expenses: [{ kind: 'category', id: 'cat:office', label: 'Office', hiddenFor: [2], children: [{ kind: 'account', code: '900-A001' }] }, { kind: 'account', code: '900-O001' }],
      taxation: [],
    },
  });
  const whole = (key: string, label: string, loose: string[] = []): WholeBlock => ({ kind: 'block', key, label, loose });
  const go = (l: Layout, block: string, item: LayoutMove['item'], to: LayoutMove['to']): Layout | null => withMove(l, { block, item, to });
  const blocks = (l: Layout | null) => l && Object.fromEntries(Object.entries(l.blocks).map(([key, items]) => [key, shape(items)]));

  test('a line or a group goes with what it is, and stands in one block only; out to Unassigned from wherever it stands', () => {
    const line = go(two(), 'otherIncome', { kind: 'account', code: '900-O001' }, { kind: 'into', categoryId: 'cat:extras' })!;
    expect(blocks(line)).toEqual({ otherIncome: [{ 'cat:extras': ['599-0001', '900-O001'] }, '599-0002'], expenses: [{ 'cat:office': ['900-A001'] }], taxation: [] });
    const group = go(two(), 'otherIncome', two().blocks.expenses![0]!, { kind: 'before', key: accountKey('599-0002') })!;
    expect(blocks(group)).toEqual({ otherIncome: [{ 'cat:extras': ['599-0001'] }, { 'cat:office': ['900-A001'] }, '599-0002'], expenses: ['900-O001'], taxation: [] });
    expect(group.blocks.otherIncome![1]).toEqual(two().blocks.expenses![0]);
    expect(blocks(go(line, 'otherIncome', { kind: 'account', code: '900-O001' }, 'unassigned'))!.otherIncome).toEqual([{ 'cat:extras': ['599-0001'] }, '599-0002']);
    expect(blockOfKey(group, accountKey('900-A001'))).toBe('otherIncome');
  });

  test('a place named in another block than the one it is in is no place', () => {
    expect(go(two(), 'otherIncome', { kind: 'account', code: '599-0002' }, { kind: 'before', key: accountKey('900-O001') })).toBeNull();
    expect(go(two(), 'otherIncome', { kind: 'account', code: '599-0002' }, { kind: 'into', categoryId: 'cat:office' })).toBeNull();
  });

  test('a whole block goes as a group under its own name, with the lines no place has; its own block stands empty', () => {
    const l = go(two(), 'expenses', whole('otherIncome', 'Other income', ['599-0009', '900-A001']), { kind: 'end' })!;
    expect(blocks(l)).toEqual({ otherIncome: [], expenses: [{ 'cat:office': ['900-A001'] }, '900-O001', { 'block:otherIncome': [{ 'cat:extras': ['599-0001'] }, '599-0002', '599-0009'] }], taxation: [] });
    expect(l.blocks.expenses![2]).toMatchObject({ kind: 'category', label: 'Other income' });
    expect(go(two(), 'expenses', whole('taxation', 'Taxation'), { kind: 'end' })).toBeNull();
    expect(go(two(), 'otherIncome', whole('otherIncome', 'Other income'), { kind: 'end' })).toBeNull();
  });

  test('that group back at the top of its own block is its rows again; elsewhere in it, or in a third block, it stays a group', () => {
    const l = go(two(), 'expenses', whole('otherIncome', 'Other income'), { kind: 'end' })!;
    const group = l.blocks.expenses![2]!;
    expect(go(l, 'otherIncome', group, { kind: 'end' })).toEqual(two());
    expect(blocks(go(l, 'taxation', group, { kind: 'end' }))!.taxation).toEqual([{ 'block:otherIncome': [{ 'cat:extras': ['599-0001'] }, '599-0002'] }]);
    const under = go(addCategory(l, 'otherIncome', null, 'New', 'cat:new'), 'otherIncome', group, { kind: 'into', categoryId: 'cat:new' });
    expect(blocks(under)!.otherIncome).toEqual([{ 'cat:new': [{ 'block:otherIncome': [{ 'cat:extras': ['599-0001'] }, '599-0002'] }] }]);
  });

  test('a block that fills again and goes again does not take the name of the group it left', () => {
    const first = go(two(), 'expenses', whole('otherIncome', 'Other income'), { kind: 'end' })!;
    const again = go(first, 'expenses', whole('otherIncome', 'Other income', ['599-0009']), { kind: 'end' })!;
    expect(blocks(again)!.expenses!.slice(2)).toEqual([{ 'block:otherIncome': [{ 'cat:extras': ['599-0001'] }, '599-0002'] }, { 'block:otherIncome:2': ['599-0009'] }]);
    const back = go(again, 'otherIncome', again.blocks.expenses![3]!, { kind: 'end' })!;
    expect(blocks(back)!.otherIncome).toEqual(['599-0009']);
  });

  test('a tree deeper than a layout may be is not made', () => {
    let l: Layout = { version: 1, blocks: { otherIncome: [], expenses: [{ kind: 'account', code: '900-O001' }], taxation: [] } };
    for (let i = 1; i <= 7; i += 1) l = addCategory(l, 'otherIncome', i === 1 ? null : `cat:${i - 1}`, `L${i}`, `cat:${i}`);
    const line: LayoutItem = { kind: 'account', code: '900-O001' };
    const deep = go(l, 'otherIncome', line, { kind: 'into', categoryId: 'cat:7' })!;
    expect(blockOfKey(deep, accountKey('900-O001'))).toBe('otherIncome');
    expect(go(deep, 'expenses', whole('otherIncome', 'Other income'), { kind: 'end' })).toBeNull();
    expect(go(l, 'otherIncome', { kind: 'category', id: 'cat:x', label: 'X', children: [line] }, { kind: 'into', categoryId: 'cat:7' })).toBeNull();
  });

  test('only the P&L crosses; there a line placed in any block is placed', () => {
    expect((['pnl', 'balance_sheet', 'performance', 'rp'] as const).map(crossesBlocks)).toEqual([true, false, false, false]);
    const l = go(two(), 'otherIncome', { kind: 'account', code: '900-O001' }, { kind: 'end' })!;
    const accounts = ['900-A001', '900-O001', '900-Z001'].map((code): LayoutAccountRow => ({ code, name: code, type: 'EXPENSE', parentCode: null, section: 'EXPENSES', perCompany: {} }));
    const spare = (report: ReportKey) => unplacedAccounts(report, l, { key: 'expenses', title: 'Expenses', sections: ['EXPENSES'] }, accounts).map((a) => a.code);
    expect(spare('pnl')).toEqual(['900-Z001']);
    expect(spare('balance_sheet')).toEqual(['900-O001', '900-Z001']);
  });

  test('a block shows while it has rows, or while a line of its own stands in another', () => {
    const acc = (id: string, home?: PnlBlock): LaidNode => ({ kind: 'account', id, label: id, amountSen: 1, pct: null, children: [], ...(home ? { home } : {}) });
    const cat = (id: string, children: LaidNode[]): LaidNode => ({ kind: 'category', id, label: id, amountSen: 1, pct: null, children });
    const laid = { ...eachPnlBlock((): LaidNode[] => []), expenses: [cat('c', [acc('a'), acc('b', 'otherIncome')])] };
    expect((['otherIncome', 'expenses', 'taxation'] as const).map((key) => blockShows(laid, key))).toEqual([true, true, false]);
  });
});

describe('what the tree does not place', () => {
  const row = (code: string, name: string, section: string | null, parentCode: string | null = null): LayoutAccountRow =>
    ({ code, name, type: 'EXPENSE', parentCode, section, perCompany: { 1: { active: true } } });
  const ACCOUNTS = [
    row('900-0000', 'Operating Expense', 'EXPENSES'),
    row('900-A001', 'ACCOUNTING FEE', 'EXPENSES', '900-0000'),
    row('900-A014', 'ADVERTISEMENT - SHOWROOM', 'EXPENSES', '900-A002'),
    row('900-N001', 'NEW SINCE THE SAVE', 'EXPENSES', '900-0000'),
    row('900-Z001', 'ZEBRA', 'EXPENSES'),
    row('950-0000', 'TAXATION', 'TAXATION'),
    row('999-0000', 'NOWHERE', null),
  ];
  const EXPENSES = { key: 'expenses', title: 'Expenses', sections: ['EXPENSES'] };

  test('lists the block\'s accounts the tree lacks — a category\'s header counts as placed, other sections stay out', () => {
    expect(unplacedAccounts('pnl', layout(), EXPENSES, ACCOUNTS).map((a) => a.code)).toEqual(['900-N001', '900-Z001']);
    const gone = removeCategory(layout(), 'acc:900-0000');
    expect(unplacedAccounts('pnl', gone, EXPENSES, ACCOUNTS).map((a) => a.code)).toEqual(['900-0000', '900-N001', '900-Z001']);
  });
});

describe('figures and ids', () => {
  test('pct and its print', () => {
    expect(pctOf(1_500, 100_000)).toBe(1.5);
    expect(pctOf(1, 3)).toBe(33.3);
    expect(pctOf(5, 0)).toBeNull();
    expect(pctOf(5, null)).toBeNull();
    expect(fmtPct(10.5)).toBe('10.5%');
    expect(fmtPct(-1.5)).toBe('-1.5%');
    expect(fmtPct(100)).toBe('100.0%');
    expect(fmtPct(null)).toBe('—');
  });

  test('laidDepth counts the levels a laid-out block goes down', () => {
    const acc = (id: string): LaidNode => ({ kind: 'account', id, label: id, amountSen: 1, pct: null, children: [] });
    const cat = (id: string, children: LaidNode[]): LaidNode => ({ kind: 'category', id, label: id, amountSen: 1, pct: null, children });
    expect(laidDepth([])).toBe(0);
    expect(laidDepth([acc('a')])).toBe(1);
    expect(laidDepth([cat('c', [acc('a'), cat('d', [acc('b')])]), acc('e')])).toBe(3);
  });

  test('leafKeys gathers every row under a node; flattenLaid lists the tree with depths (docs/bugs/0912)', () => {
    const acc = (key: string): LaidNode => ({ kind: 'account', id: `acc:${key}`, key, label: key, amountSen: 1, pct: null, children: [] });
    const cat = (id: string, children: LaidNode[]): LaidNode => ({ kind: 'category', id, label: id, amountSen: 1, pct: null, children });
    const tree = [cat('c', [acc('a'), cat('d', [acc('b'), acc('x:y')])]), acc('e')];
    expect(leafKeys(tree[0]!)).toEqual(['a', 'b', 'x:y']);
    expect(leafKeys(tree[1]!)).toEqual(['e']);
    expect(flattenLaid(tree).map(({ node, depth }) => [node.id, depth])).toEqual([['c', 1], ['acc:a', 2], ['d', 2], ['acc:b', 3], ['acc:x:y', 3], ['acc:e', 1]]);
  });

  test('categoryIds lists every category of a layout, every block, every depth', () => {
    expect(categoryIds(layout())).toEqual(['acc:900-0000', 'acc:900-A002']);
    expect(categoryIds(addCategory(layout(), 'tradingIncome', null, 'Sales', 'cat:s'))).toEqual(['cat:s', 'acc:900-0000', 'acc:900-A002']);
  });

  test('a new category id never looks like a chart code and is unique per call', () => {
    const id = newCategoryId(1_700_000_000_000, 5);
    expect(id).toMatch(/^cat:[0-9a-z]+$/);
    expect(id).not.toMatch(/^\d{3}-/);
    expect(newCategoryId(1_700_000_000_000, 5)).toBe(id);
    expect(newCategoryId(1_700_000_000_001, 5)).not.toBe(id);
  });
});

describe('linesVisible', () => {
  const lines = [
    { id: 'blk', depth: 0 },
    { id: 'opex', depth: 1 },
    { id: 'advert', depth: 2 },
    { id: 'fb', depth: 3 },
    { id: 'rent', depth: 2 },
    { id: 'total', depth: 0 },
  ];
  const ids = (level: number | 'all', open: Record<string, boolean> = {}) => linesVisible(lines, level, open).map((l) => l.id);

  test('folders are the lines with a deeper line under them', () => {
    expect(lines.map((_, i) => foldsChildren(lines, i))).toEqual([true, true, true, false, false, false]);
  });

  test('All shows everything; L1 keeps the categories folded; L2 opens one more', () => {
    expect(ids('all')).toEqual(['blk', 'opex', 'advert', 'fb', 'rent', 'total']);
    expect(ids(1)).toEqual(['blk', 'opex', 'total']);
    expect(ids(2)).toEqual(['blk', 'opex', 'advert', 'rent', 'total']);
  });

  test('a person opens a folder the level closed, or closes one it opened; a closed parent hides the lot', () => {
    expect(ids(1, { opex: true })).toEqual(['blk', 'opex', 'advert', 'rent', 'total']);
    expect(ids(1, { opex: true, advert: true })).toEqual(['blk', 'opex', 'advert', 'fb', 'rent', 'total']);
    expect(ids('all', { advert: false })).toEqual(['blk', 'opex', 'advert', 'rent', 'total']);
    expect(ids('all', { opex: false, advert: true })).toEqual(['blk', 'opex', 'total']);
    expect(folderOpen({ id: 'opex', depth: 1 }, 1, {})).toBe(false);
    expect(folderOpen({ id: 'opex', depth: 1 }, 2, {})).toBe(true);
    expect(folderOpen({ id: 'opex', depth: 1 }, 1, { opex: true })).toBe(true);
  });
});

/* ── the Cash Flow tree (owner 2026-09-18) ───────────────────────────────── */

const cashFlow = (): Layout => ({
  version: 1,
  blocks: {
    accounts: [
      { kind: 'category', id: 'side:in', label: 'RECEIPTS', flow: 'in', totalLabel: 'Total receipts', children: [
        { kind: 'category', id: 'in:sec:CA', label: 'CURRENT ASSETS', children: [{ kind: 'account', code: '300-0000', flow: 'in' }, { kind: 'account', code: '320-0000', flow: 'in' }] },
      ] },
      { kind: 'category', id: 'side:out', label: 'PAYMENTS', flow: 'out', totalLabel: 'Total payments', children: [
        { kind: 'account', code: '300-0000', flow: 'out' },
        { kind: 'category', id: 'out:acc:601-0000', label: 'PURCHASES', code: '601-0000', children: [{ kind: 'account', code: '601-0003', flow: 'out' }] },
      ] },
    ],
  },
});
const cfBlock: LayoutBlockDef = { key: 'accounts', title: 'Accounts', sections: ['CURRENT ASSETS', 'COST OF GOODS SOLD', 'EXPENSES'] };
const cfAccounts: LayoutAccountRow[] = [
  { code: '300-0000', name: 'AR', type: 'ASSET', parentCode: null, section: 'CURRENT ASSETS', perCompany: {} },
  { code: '320-0000', name: 'CASH', type: 'ASSET', parentCode: null, section: 'CURRENT ASSETS', perCompany: {} },
  { code: '601-0000', name: 'PURCHASES', type: 'EXPENSE', parentCode: null, section: 'COST OF GOODS SOLD', perCompany: {} },
  { code: '601-0003', name: 'SOFA', type: 'EXPENSE', parentCode: '601-0000', section: 'COST OF GOODS SOLD', perCompany: {} },
  { code: '910-0000', name: 'UTILITIES', type: 'EXPENSE', parentCode: null, section: 'EXPENSES', perCompany: {} },
];
const codesOf = (rows: LayoutAccountRow[]): string[] => rows.map((a) => a.code);

describe('the Cash Flow tree', () => {
  test('an account line is keyed by its direction too — one account, two lines', () => {
    expect(accountKey('300-0000', 'in')).toBe('a:in:300-0000');
    expect(itemKey({ kind: 'account', code: '300-0000', flow: 'out' })).toBe('a:out:300-0000');
    expect(itemKey({ kind: 'subtotal', id: 'sub:1', label: 'Net' })).toBe('sub:1');
    const l = unplaceAccount(cashFlow(), '300-0000', 'out');
    expect(shape(l.blocks.accounts!)).toEqual([
      { 'side:in': [{ 'in:sec:CA': ['300-0000', '320-0000'] }] },
      { 'side:out': [{ 'out:acc:601-0000': ['601-0003'] }] },
    ]);
  });

  test('a top category takes a side; one deeper down follows its parent; the subtotal name is set or cleared', () => {
    const before = cashFlow();
    let l = setCategoryFlow(before, 'side:out', 'in');
    expect((l.blocks.accounts![1] as { flow?: string }).flow).toBe('in');
    expect(setCategoryFlow(before, 'in:sec:CA', 'out')).toBe(before);
    l = setTotalLabel(l, 'side:out', 'Net Loan');
    expect((l.blocks.accounts![1] as { totalLabel?: string }).totalLabel).toBe('Net Loan');
    l = setTotalLabel(l, 'side:out', '   ');
    expect('totalLabel' in (l.blocks.accounts![1] as object)).toBe(false);
    expect(setTotalLabel(before, 'a:in:300-0000', 'x')).toBe(before);
  });

  test('a line turns Net, its key follows; a subtotal joins the top level, moves there, never into a category, and goes', () => {
    let l = setAccountFlow(cashFlow(), 'accounts', 'a:out:300-0000', 'net');
    const out = l.blocks.accounts![1] as { children: LayoutItem[] };
    expect(out.children[0]).toEqual({ kind: 'account', code: '300-0000', flow: 'net' });
    expect(itemKey(out.children[0]!)).toBe('a:net:300-0000');
    expect(setAccountFlow(l, 'accounts', 'side:in', 'in')).toBe(l);
    l = addSubtotal(l, 'accounts', 'Net operation surplus / (deficit)', 'sub:ops');
    expect(l.blocks.accounts![2]).toEqual({ kind: 'subtotal', id: 'sub:ops', label: 'Net operation surplus / (deficit)' });
    const sub = l.blocks.accounts![2]!;
    const moved = placeItem(l, 'accounts', sub, { kind: 'before', key: 'side:out' });
    expect(shape(moved.blocks.accounts!).map((x) => Object.keys(x as object)[0])).toEqual(['side:in', 'subtotal', 'side:out']);
    expect(placeItem(l, 'accounts', sub, { kind: 'into', categoryId: 'side:in' })).toBe(l);
    expect(placeItem(l, 'accounts', sub, { kind: 'before', key: 'a:in:300-0000' })).toBe(l);
    l = renameCategory(l, 'sub:ops', 'Cash Surplus');
    expect((l.blocks.accounts![2] as { label: string }).label).toBe('Cash Surplus');
    l = removeSubtotal(l, 'sub:ops');
    expect(l.blocks.accounts).toHaveLength(2);
    expect(removeSubtotal(l, 'sub:nope')).toBe(l);
    expect(newSubtotalId(1000, 5)).toMatch(/^sub:/);
  });

  test('the unplaced are asked for per side: a line reads its own side, Net reads both, a header account its top side', () => {
    const l = cashFlow();
    expect(codesOf(unplacedAccounts('rp', l, cfBlock, cfAccounts, 'in'))).toEqual(['601-0000', '601-0003', '910-0000']);
    expect(codesOf(unplacedAccounts('rp', l, cfBlock, cfAccounts, 'out'))).toEqual(['320-0000', '910-0000']);
    const net = setAccountFlow(unplaceAccount(l, '300-0000', 'in'), 'accounts', 'a:out:300-0000', 'net');
    expect(codesOf(unplacedAccounts('rp', net, cfBlock, cfAccounts, 'in'))).toEqual(['601-0000', '601-0003', '910-0000']);
    expect(codesOf(unplacedAccounts('rp', l, cfBlock, cfAccounts))).toEqual(['910-0000']);
  });

  test('a group takes its Settlement / Deposit parts at any depth; cleared, it follows the group above (owner 2026-11-09)', () => {
    const before = cashFlow();
    let l = setCategorySplit(before, 'side:in', { settlement: 0, deposit: 1 });
    expect((l.blocks.accounts![0] as LayoutCategory).split).toEqual({ settlement: 0, deposit: 1 });
    expect(before.blocks.accounts![0]).not.toHaveProperty('split');
    l = setCategorySplit(l, 'out:acc:601-0000', { settlement: 1, deposit: 2 });
    const nested = (l.blocks.accounts![1] as LayoutCategory).children[1] as LayoutCategory;
    expect(nested.split).toEqual({ settlement: 1, deposit: 2 });
    l = setCategorySplit(l, 'side:in', null);
    expect(l.blocks.accounts![0]).not.toHaveProperty('split');
    expect(setCategorySplit(before, 'a:in:300-0000', { settlement: 1, deposit: 0 })).toBe(before);
  });

  test('an account line takes its own parts, which go where it goes; cleared, it follows its group again (owner 2026-11-25)', () => {
    const before = cashFlow();
    let l = setAccountSplit(before, 'accounts', 'a:in:300-0000', { settlement: 1, deposit: 0 });
    const ca = (x: Layout) => ((x.blocks.accounts![0] as LayoutCategory).children[0] as LayoutCategory).children;
    expect(ca(l)[0]).toEqual({ kind: 'account', code: '300-0000', flow: 'in', split: { settlement: 1, deposit: 0 } });
    expect(ca(before)[0]).not.toHaveProperty('split');
    expect((l.blocks.accounts![1] as LayoutCategory).children[0]).not.toHaveProperty('split');
    l = setAccountFlow(l, 'accounts', 'a:in:300-0000', 'net');
    l = placeItem(l, 'accounts', ca(l)[0]!, { kind: 'into', categoryId: 'out:acc:601-0000' });
    const purchases = () => ((l.blocks.accounts![1] as LayoutCategory).children[1] as LayoutCategory).children;
    expect(purchases()[1]).toEqual({ kind: 'account', code: '300-0000', flow: 'net', split: { settlement: 1, deposit: 0 } });
    l = setAccountSplit(l, 'accounts', 'a:net:300-0000', null);
    expect(purchases()[1]).toEqual({ kind: 'account', code: '300-0000', flow: 'net' });
    expect(setAccountSplit(before, 'accounts', 'side:in', { settlement: 1, deposit: 0 })).toBe(before);
    expect(setAccountSplit(before, 'accounts', 'a:in:910-0000', { settlement: 1, deposit: 0 })).toBe(before);
  });

  test('"As above" names what a row follows: Settlement, Deposit, the parts, or not split', () => {
    expect(splitWord(undefined)).toBe('not split');
    expect(splitWord({ settlement: 3, deposit: 0 })).toBe('Settlement');
    expect(splitWord({ settlement: 0, deposit: 1 })).toBe('Deposit');
    expect(splitWord({ settlement: 1, deposit: 2 })).toBe('1 : 2');
  });

  test('the parts a split reads as: all Settlement, all Deposit, or parts', () => {
    expect(splitChoice(undefined)).toBe('');
    expect(splitChoice({ settlement: 1, deposit: 0 })).toBe('settlement');
    expect(splitChoice({ settlement: 3, deposit: 0 })).toBe('settlement');
    expect(splitChoice({ settlement: 0, deposit: 1 })).toBe('deposit');
    expect(splitChoice({ settlement: 1, deposit: 2 })).toBe('parts');
    expect(splitOfChoice('settlement')).toEqual({ settlement: 1, deposit: 0 });
    expect(splitOfChoice('deposit')).toEqual({ settlement: 0, deposit: 1 });
    expect(splitOfChoice('parts')).toEqual({ settlement: 1, deposit: 2 });
    expect(splitOfChoice('')).toBeNull();
    expect(splitPart('4', 2)).toBe(4);
    expect(splitPart('150', 2)).toBe(99);
    expect(splitPart('-3', 2)).toBe(0);
    expect(splitPart('', 2)).toBe(2);
    expect(splitPart('1.5', 2)).toBe(1);
  });
});
