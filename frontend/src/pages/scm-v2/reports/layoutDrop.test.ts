/* Where a row dragged on the Forecast P&L lands (owner 2026-12-28: 「我希望在这边就可以自己拖了，这样我就不需要去layout托了」;
   2026-12-29: 「PNL 大组拖着大组分类可以做了」), on a made-up layout and the table's own rows. Pinned: which rows can be held
   (the lines and the groups the layout places, those under Unassigned, a supplier's rebate, a whole block; not a group's own
   account, a total or a worked-out row); each part of each row as a place, for a line and for a group, in its block and in
   another; nothing where it would change nothing, or a group in itself; and that whatever is held anywhere lands where the
   mark said, as deep as it said. */
import { describe, expect, test } from 'vitest';
import { lineOfId, type ForecastAccount } from '../../../vendor/shared/forecast-pnl';
import { pnlPlaces, type PnlBlock } from '../../../vendor/shared/report-laying';
import { accountKey, itemKey, withMove, type Flow, type Layout, type LayoutItem } from '../../../vendor/scm/lib/report-layout';
import { forecastBlocks } from '../forecastRows';
import { forecastTableRows } from '../forecastTable';
import type { GridRow } from './FinanceGrid';
import { heldRow, laidRows as laidRowsOf, spotAt, type DropSpot, type LaidRow, type MovableRow, type TableRow } from './layoutDrop';
import { gridRows, withGrips } from './tableRows';

const COMPANY = 1;
const REBATE = 'rebate:400-R001:sponsor';
const expense = (code: string): ForecastAccount => ({ code, name: code, section: 'EXPENSES', type: 'EXPENSE' });
const ACCOUNTS: ForecastAccount[] = [
  { code: '500-0001', name: 'SALES OF BEDDING', section: 'SALES', type: 'INCOME' },
  { code: '500-0003', name: 'SALES OF SOFA', section: 'SALES', type: 'INCOME' },
  { code: '590-0000', name: 'RENT RECEIVED', section: 'OTHER INCOMES', type: 'INCOME' },
  { code: '591-0000', name: 'SPONSORSHIP', section: 'OTHER INCOMES', type: 'INCOME' },
  ...['900-A001', '900-R032', '900-R033', '900-S000', '900-S001', '900-S002', '900-S003', '900-X001', '900-X002'].map(expense),
];
const line = (code: string): LayoutItem => ({ kind: 'account', code });
const LAYOUT: Layout = {
  version: 1,
  blocks: {
    tradingIncome: [], costOfSales: [], taxation: [],
    otherIncome: [{ kind: 'category', id: 'cat:reb', label: 'Rebates', children: [line(REBATE), line('590-0000')] }, line('591-0000')],
    expenses: [
      {
        kind: 'category', id: 'cat:staff', label: 'Staff', code: '900-S000',
        children: [line('900-S001'), { kind: 'category', id: 'cat:hq', label: 'HQ', children: [line('900-S002'), line('900-S003')] }],
      },
      { kind: 'category', id: 'cat:fairs', label: 'Fairs', children: [line('900-R032'), line('900-R033')] },
      line('900-A001'),
    ],
  },
};
const rowsOf = (layout: Layout, showCodes = false): GridRow[] => forecastTableRows({
  dept: null, scopes: new Map([['2026-12', ['2026-12']]]), views: {}, blocks: forecastBlocks(ACCOUNTS, [{ id: REBATE, label: 'REBATE CO', block: 'otherIncome' }], layout.blocks, COMPANY),
  showCodes, shows: () => true, line: () => ({ cells: {} }), figure: (id) => ({ id: `fig:${id}`, label: 'REBATE CO', cells: {} }),
  apart: (block) => ({ first: block === 'expenses' ? [{ id: 'fair:rental', label: 'Rental', cells: {} }] : [], last: [] }),
  teams: { list: [], usual: () => 0, detail: () => undefined, parts: () => ({}) }, source: null, averaged: '', groupDetail: () => undefined, chargeDetail: () => undefined,
});
const [STAFF, HQ, FAIRS, LOOSE] = ['expenses:cat:staff', 'expenses:cat:hq', 'expenses:cat:fairs', 'expenses:unassigned'] as const;

const flat = (rows: readonly GridRow[], depth = 0, parent: string | null = null): Array<{ id: string; depth: number; parent: string | null; row: GridRow }> =>
  rows.flatMap((row) => [{ id: row.id, depth, parent, row }, ...flat(row.kids ?? [], depth + 1, row.id)]);
const homeOf = (code: string, at: PnlBlock | undefined): PnlBlock | null => {
  const home: PnlBlock = code.startsWith('500') ? 'tradingIncome' : /^59|^rebate/.test(code) ? 'otherIncome' : 'expenses';
  return at === undefined || at === home ? null : home;
};
const laidRows = (rows: readonly GridRow[], layout: Layout): ReadonlyMap<string, LaidRow> => {
  const at = pnlPlaces(layout.blocks, COMPANY);
  const placeOf = (id: string) => {
    const it = lineOfId(id);
    const code = it?.kind === 'account' ? it.code : it?.kind === 'figure' ? it.id : null;
    return code === null ? null : { code, home: homeOf(code, at.get(code)) };
  };
  return laidRowsOf('pnl', gridRows(rows, placeOf), layout, null);
};
const laid = laidRows(rowsOf(LAYOUT), LAYOUT);
type Where = Omit<DropSpot, 'block'> & { block?: string };
/** Where it lands; the block only where that is another than the one it is held in. */
const where = (from: MovableRow, at: DropSpot | null): Where | null => { if (at?.block !== from.block) return at; const { block: _own, ...there } = at; return there; };
const spotOn = (there: ReadonlyMap<string, LaidRow>, layout: Layout, held: string, over: string, part: number, open = true): Where | null => {
  const from = heldRow(there, held)!;
  return where(from, spotAt('pnl', there, layout, from, over, part, () => open));
};
const spot = (held: string, over: string, part: number, open = true): Where | null => spotOn(laid, LAYOUT, held, over, part, open);
const before = (key: string) => ({ kind: 'before' as const, key });
const into = (categoryId: string) => ({ kind: 'into' as const, categoryId });
const END = { kind: 'end' as const };

describe('what can be held', () => {
  test('every row the layout has a word on, and no other: the lines and groups it places, and the lines it does not', () => {
    expect(Object.fromEntries([...laid].map(([id, r]) => [id, `${r.kind} ${r.depth}`]))).toEqual({
      tradingIncome: 'block 0', 'tradingIncome:unassigned': 'unassigned 1', 'acc:500-0001': 'loose 2', 'acc:500-0003': 'loose 2',
      otherIncome: 'block 0', 'otherIncome:cat:reb': 'group 1', [`fig:${REBATE}`]: 'line 2', 'acc:590-0000': 'line 2', 'acc:591-0000': 'line 1',
      expenses: 'block 0', [STAFF]: 'group 1', 'acc:900-S000': 'own 2', 'acc:900-S001': 'line 2', [HQ]: 'group 2', 'acc:900-S002': 'line 3', 'acc:900-S003': 'line 3',
      [FAIRS]: 'group 1', 'acc:900-R032': 'line 2', 'acc:900-R033': 'line 2', 'acc:900-A001': 'line 1', [LOOSE]: 'unassigned 1', 'acc:900-X001': 'loose 2', 'acc:900-X002': 'loose 2',
    });
    expect(heldRow(laid, 'acc:900-S000')).toBeNull();
    expect(heldRow(laid, 'expenses:unassigned')).toBeNull();
    expect(heldRow(laid, 'net')).toBeNull();
    expect(heldRow(laid, undefined)).toBeNull();
  });

  test('the rows say which can be dragged, at every depth, and keep all else', () => {
    const rows = rowsOf(LAYOUT);
    const held = flat(withGrips(rows, laid)).filter((r) => r.row.moves).map((r) => r.id);
    expect(held).toEqual(flat(rows).map((r) => r.id).filter((id) => heldRow(laid, id)));
    expect(held).toHaveLength(20);
    const plain = (list: GridRow[]): GridRow[] => list.map(({ moves: _m, ...r }) => ({ ...r, ...(r.kids ? { kids: plain(r.kids) } : {}) }));
    expect(JSON.stringify(plain(withGrips(rows, laid)))).toBe(JSON.stringify(rows));
  });

  test("a rebate and an account are held under the name shown; a group whole, by the company's own layout", () => {
    expect(heldRow(laid, `fig:${REBATE}`)).toMatchObject({ block: 'otherIncome', item: { kind: 'account', code: REBATE }, label: 'REBATE CO' });
    expect(heldRow(laid, FAIRS)).toMatchObject({ block: 'expenses', item: LAYOUT.blocks.expenses![1], label: 'Fairs' });
    expect(heldRow(laidRows(rowsOf(LAYOUT, true), LAYOUT), 'acc:900-A001')?.label).toBe('900-A001 · 900-A001');
  });

  test('a whole block by its title, with the lines of it no place has; not one with nothing under it, nor on another report', () => {
    expect(heldRow(laid, 'tradingIncome')).toEqual({ block: 'tradingIncome', depth: 0, rows: ['tradingIncome'], kind: 'block', label: 'Trading income', item: { kind: 'block', key: 'tradingIncome', label: 'Trading income', loose: ['500-0001', '500-0003'] } });
    expect(heldRow(laid, 'expenses')).toMatchObject({ kind: 'block', label: 'Expenses', item: { key: 'expenses', loose: ['900-X001', '900-X002'] } });
    const emptied = withMove(LAYOUT, { block: 'expenses', item: { kind: 'block', key: 'otherIncome', label: 'Other income', loose: [] }, to: { kind: 'end' } })!;
    const there = laidRows(rowsOf(emptied), emptied);
    expect(there.get('otherIncome')).toEqual({ block: 'otherIncome', depth: 0, rows: ['otherIncome'], kind: 'block', item: null });
    expect(heldRow(there, 'otherIncome')).toBeNull();
    expect(heldRow(laidRowsOf('balance_sheet', gridRows(rowsOf(LAYOUT), () => null), LAYOUT, null), 'expenses')).toBeNull();
  });

  test("a group this company does not show leaves its accounts under Unassigned: they can be held, the group's own cannot, and held there they stay in the group", () => {
    const hidden: Layout = { ...LAYOUT, blocks: { ...LAYOUT.blocks, expenses: LAYOUT.blocks.expenses!.map((it) => (it.kind === 'category' && it.id === 'cat:staff' ? { ...it, hiddenFor: [COMPANY] } : it)) } };
    const there = laidRows(rowsOf(hidden), hidden);
    expect(there.has(STAFF)).toBe(false);
    expect(there.has('acc:900-S000')).toBe(false);
    expect(['acc:900-S001', 'acc:900-S002', 'acc:900-S003', 'acc:900-X001'].map((id) => there.get(id)?.kind)).toEqual(['loose', 'loose', 'loose', 'loose']);
    for (const over of [LOOSE, 'acc:900-X001']) expect(spotOn(there, hidden, 'acc:900-S001', over, 0.6)).toBeNull();
  });
});

describe('where a line goes', () => {
  const A = 'acc:900-A001';
  test('the top half of a line is before it, the other half behind it, as deep as it', () => {
    expect(spot(A, 'acc:900-S001', 0.2)).toEqual({ to: before(accountKey('900-S001')), mark: 'above', depth: 2 });
    expect(spot(A, 'acc:900-S001', 0.8)).toEqual({ to: before('cat:hq'), mark: 'below', depth: 2 });
    expect(spot(A, 'acc:900-S003', 0.8)).toEqual({ to: into('cat:hq'), mark: 'below', depth: 3 });
  });

  test("a group's own account is always its first line: over any part of it, right under it", () => {
    for (const part of [0.1, 0.9]) expect(spot(A, 'acc:900-S000', part)).toEqual({ to: before(accountKey('900-S001')), mark: 'below', depth: 2 });
    const alone: Layout = { version: 1, blocks: { expenses: [{ kind: 'category', id: 'cat:own', label: 'Own', code: '900-S000', children: [] }, line('900-A001')] } };
    const there = laidRows(rowsOf(alone), alone);
    expect(spotOn(there, alone, A, 'acc:900-S000', 0.1)).toEqual({ to: into('cat:own'), mark: 'below', depth: 2 });
  });

  test("a group's title: its edges are beside it, the rest into it, first where it stands open and last where it is folded", () => {
    expect(spot(A, FAIRS, 0.2)).toEqual({ to: before('cat:fairs'), mark: 'above', depth: 1 });
    expect(spot(A, FAIRS, 0.3)).toEqual({ to: before(accountKey('900-R032')), mark: 'below', depth: 2 });
    expect(spot(A, FAIRS, 0.9)).toEqual({ to: before(accountKey('900-R032')), mark: 'below', depth: 2 });
    expect(spot(A, STAFF, 0.5, false)).toEqual({ to: into('cat:staff'), mark: 'on', depth: 1 });
    expect(spot(A, STAFF, 0.8, false)).toEqual({ to: before('cat:fairs'), mark: 'below', depth: 1 });
  });

  test("a group's total: the end of the group above it, behind the group below it", () => {
    expect(spot(A, `total:${STAFF}`, 0.2)).toEqual({ to: into('cat:staff'), mark: 'above', depth: 2 });
    expect(spot(A, `total:${STAFF}`, 0.8)).toEqual({ to: before('cat:fairs'), mark: 'below', depth: 1 });
  });

  test("the block's title is its top, its total its end", () => {
    for (const part of [0.1, 0.9]) {
      expect(spot(A, 'expenses', part)).toEqual({ to: before('cat:staff'), mark: 'below', depth: 1 });
      expect(spot('acc:900-S001', 'total:expenses', part)).toEqual({ to: END, mark: 'above', depth: 1 });
    }
  });

  test('Unassigned: right above it is the end of the block, anywhere in it out of the layout; a line there already has nowhere to go in it', () => {
    expect(spot('acc:900-S001', LOOSE, 0.2)).toEqual({ to: END, mark: 'above', depth: 1 });
    expect(spot('acc:900-S001', LOOSE, 0.5)).toEqual({ to: 'unassigned', mark: 'on', depth: 1 });
    expect(spot('acc:900-S001', `total:${LOOSE}`, 0.1)).toEqual({ to: 'unassigned', mark: 'on', depth: 1 });
    expect(spot('acc:900-S001', 'acc:900-X002', 0.1)).toEqual({ to: 'unassigned', mark: 'on', depth: 2 });
    expect(spot('acc:900-X001', LOOSE, 0.2)).toEqual({ to: END, mark: 'above', depth: 1 });
    for (const over of [LOOSE, `total:${LOOSE}`, 'acc:900-X002']) expect(spot('acc:900-X001', over, 0.6)).toBeNull();
  });
});

describe('where a group goes', () => {
  test("beside a group by the halves of its title, into an open one by its lower half, its lines or a group's of its own", () => {
    expect(spot(FAIRS, STAFF, 0.4)).toEqual({ to: before('cat:staff'), mark: 'above', depth: 1 });
    expect(spot(FAIRS, STAFF, 0.6)).toEqual({ to: before(accountKey('900-S001')), mark: 'below', depth: 2 });
    expect(spot(HQ, FAIRS, 0.6, false)).toEqual({ to: before(accountKey('900-A001')), mark: 'below', depth: 1 });
    expect(spot(HQ, FAIRS, 0.4, false)).toEqual({ to: before('cat:fairs'), mark: 'above', depth: 1 });
    expect(spot(HQ, 'acc:900-R032', 0.8)).toEqual({ to: before(accountKey('900-R033')), mark: 'below', depth: 2 });
  });

  test("never in at the end by a folded group or a total: there it goes behind the group", () => {
    for (const part of [0.1, 0.9]) expect(spot(HQ, `total:${FAIRS}`, part)).toEqual({ to: before(accountKey('900-A001')), mark: 'below', depth: 1 });
  });

  test('over Unassigned, the end of the block; over a line there, nowhere: a group does not leave the layout', () => {
    for (const part of [0.1, 0.9]) expect(spot(FAIRS, LOOSE, part)).toEqual({ to: END, mark: 'above', depth: 1 });
    expect(spot(FAIRS, 'acc:900-X001', 0.5)).toBeNull();
    expect(spot(FAIRS, `total:${LOOSE}`, 0.5)).toBeNull();
  });

  test('never in itself, by any row of its own', () => {
    for (const over of ['acc:900-S000', 'acc:900-S001', HQ, 'acc:900-S002', `total:${HQ}`]) {
      for (const part of [0.1, 0.4, 0.6, 0.9]) for (const open of [true, false]) expect(spot(STAFF, over, part, open)).toBeNull();
    }
  });
});

describe('from block to block', () => {
  const A = 'acc:900-A001';
  const REB = 'otherIncome:cat:reb';
  const other = (to: DropSpot['to'], mark: DropSpot['mark'], depth: number, block = 'otherIncome'): DropSpot => ({ block, to, mark, depth });

  test('a line goes where it is held over, as in its own: beside a line, into a group, first by the title of the block, last by its total', () => {
    expect(spot(A, 'acc:590-0000', 0.2)).toEqual(other(before(accountKey('590-0000')), 'above', 2));
    expect(spot(A, 'acc:590-0000', 0.8)).toEqual(other(into('cat:reb'), 'below', 2));
    expect(spot(A, REB, 0.5, false)).toEqual(other(into('cat:reb'), 'on', 1));
    expect(spot(A, 'otherIncome', 0.5)).toEqual(other(before('cat:reb'), 'below', 1));
    expect(spot(A, 'total:otherIncome', 0.5)).toEqual(other(END, 'above', 1));
    expect(spot(`fig:${REBATE}`, 'acc:900-R032', 0.2)).toEqual(other(before(accountKey('900-R032')), 'above', 2, 'expenses'));
  });

  test('a group too, beside a group or into an open one', () => {
    expect(spot(FAIRS, REB, 0.4)).toEqual(other(before('cat:reb'), 'above', 1));
    expect(spot(FAIRS, REB, 0.6)).toEqual(other(before(accountKey(REBATE)), 'below', 2));
    expect(spot(REB, STAFF, 0.4)).toEqual(other(before('cat:staff'), 'above', 1, 'expenses'));
  });

  test("another block's Unassigned is no place of its: it goes last in that block's tree; over a line there, or its total, nowhere", () => {
    for (const part of [0.1, 0.6]) expect(spot(A, 'tradingIncome:unassigned', part)).toEqual(other(END, 'above', 1, 'tradingIncome'));
    for (const over of ['acc:500-0001', 'total:tradingIncome:unassigned']) expect(spot(A, over, 0.6)).toBeNull();
    expect(spot('acc:900-X001', 'tradingIncome:unassigned', 0.6)).toEqual(other(END, 'above', 1, 'tradingIncome'));
  });

  test('one that stands in another block leaves the tree by the Unassigned of its own, and goes back among its own', () => {
    const l = withMove(LAYOUT, { block: 'otherIncome', item: { kind: 'account', code: '900-A001' }, to: END })!;
    const there = laidRows(rowsOf(l), l);
    expect(there.get(A)).toMatchObject({ kind: 'line', block: 'otherIncome', home: 'expenses' });
    expect(spotOn(there, l, A, LOOSE, 0.6)).toEqual(other('unassigned', 'on', 1, 'expenses'));
    expect(spotOn(there, l, A, 'acc:900-X001', 0.6)).toEqual(other('unassigned', 'on', 2, 'expenses'));
    expect(spotOn(there, l, A, 'acc:900-S001', 0.2)).toEqual(other(before(accountKey('900-S001')), 'above', 2, 'expenses'));
  });

  test('a whole block goes as a group does; never in itself, nor last in its own', () => {
    expect(spot('otherIncome', FAIRS, 0.4)).toEqual(other(before('cat:fairs'), 'above', 1, 'expenses'));
    expect(spot('otherIncome', 'total:expenses', 0.4)).toEqual(other(END, 'above', 1, 'expenses'));
    expect(spot('otherIncome', LOOSE, 0.9)).toEqual(other(END, 'above', 1, 'expenses'));
    for (const over of ['otherIncome', REB, 'acc:590-0000', 'acc:591-0000', 'total:otherIncome']) for (const part of [0.1, 0.9]) expect(spot('otherIncome', over, part)).toBeNull();
  });

  test('a block emptied is still a place: first in it by its title, last by its total', () => {
    const l = withMove(LAYOUT, { block: 'expenses', item: { kind: 'block', key: 'otherIncome', label: 'Other income', loose: [] }, to: END })!;
    const there = laidRows(rowsOf(l), l);
    for (const over of ['otherIncome', 'total:otherIncome']) expect(spotOn(there, l, 'expenses:block:otherIncome', over, 0.5)).toMatchObject({ block: 'otherIncome', to: END });
  });

  test('on another report a row stays in its block', () => {
    const cost = (id: string) => ({ code: id.replace(/^acc:/, ''), home: null });
    const there = laidRowsOf('balance_sheet', gridRows(rowsOf(LAYOUT), (id) => (id.startsWith('acc:') ? cost(id) : null)), LAYOUT, null);
    const at = (over: string) => spotAt('balance_sheet', there, LAYOUT, heldRow(there, A)!, over, 0.2, () => true);
    for (const over of ['otherIncome', REB, 'acc:590-0000', 'total:otherIncome', 'tradingIncome:unassigned']) expect(at(over)).toBeNull();
    expect(at('acc:900-S001')).toMatchObject({ block: 'expenses', mark: 'above' });
  });
});

describe('nowhere', () => {
  test('what stays where it is, a row the layout does not know', () => {
    expect(spot('acc:900-A001', FAIRS, 0.9, false)).toBeNull();
    expect(spot('acc:900-A001', 'acc:900-A001', 0.2)).toBeNull();
    expect(spot('acc:900-A001', 'total:expenses', 0.5)).toBeNull();
    expect(spot(FAIRS, `total:${STAFF}`, 0.9)).toBeNull();
    for (const over of ['fair:rental', 'gross', 'net', 'total:net', '']) expect(spot('acc:900-A001', over, 0.5)).toBeNull();
  });
});

describe('what the mark says is where it lands', () => {
  const rows = flat(rowsOf(LAYOUT));
  const overs = [...rows.map((r) => r.id), ...rows.filter((r) => r.row.kids).map((r) => `total:${r.id}`)];
  const held = rows.filter((r) => heldRow(laid, r.id)).map((r) => r.id);
  const accounts = (list: ReturnType<typeof flat>) => list.filter((r) => /^(acc|fig):/.test(r.id)).map((r) => r.id).sort();

  test.each(held)('%s, held over every part of every row, open and folded', (id) => {
    const from = heldRow(laid, id)!;
    const idIn = (block: string): string => {
      if (from.kind === 'line' || from.kind === 'loose') return id;
      return `${block}:${from.item.kind === 'block' ? `block:${from.item.key}` : itemKey(from.item)}`;
    };
    let landed = 0;
    for (const over of overs) for (const part of [0.05, 0.3, 0.45, 0.55, 0.7, 0.95]) for (const open of [true, false]) {
      const at = spotAt('pnl', laid, LAYOUT, from, over, part, () => open);
      if (!at) continue;
      landed += 1;
      const after = flat(rowsOf(withMove(LAYOUT, { block: at.block, item: from.item, to: at.to })!));
      const said = `${over} at ${part}, ${open ? 'open' : 'folded'}`;
      const now = idIn(at.block);
      const there = after.find((r) => r.id === now)!;
      const siblings = after.filter((r) => r.parent === there.parent).map((r) => r.id);
      const next = siblings[siblings.indexOf(now) + 1] ?? null;
      const prev = siblings[siblings.indexOf(now) - 1] ?? null;
      const total = over.startsWith('total:');
      const row = total ? over.slice('total:'.length) : over;
      const kind = laid.get(row)!.kind;
      const first = after.find((r) => r.parent === there.parent && (r.id === now || !['own', undefined].includes(laid.get(r.id)?.kind)))!.id;
      expect(accounts(after), said).toEqual(accounts(rows));
      expect(after.filter((r) => r.depth === 0).map((r) => r.id), said).toEqual(rows.filter((r) => r.depth === 0).map((r) => r.id));
      if (at.to === 'unassigned') { expect(there.parent, said).toBe(`${at.block}:unassigned`); continue; }
      expect(there.depth, said).toBe(at.mark === 'on' ? at.depth + 1 : at.depth);
      const last = laid.has(`${at.block}:unassigned`) ? `${at.block}:unassigned` : null;
      if (at.mark === 'on') expect([there.parent, next], said).toEqual([row, null]);
      else if (kind === 'block' || kind === 'unassigned') expect(at.mark === 'below' ? first : next, said).toBe(at.mark === 'below' ? now : last);
      else if (at.mark === 'above') expect(total ? [there.parent, next] : next, said).toEqual(total ? [row, null] : row);
      else if (there.parent === row) expect(first, said).toBe(now);
      else expect(prev, said).toBe(row);
    }
    expect(landed).toBeGreaterThan(30);
  });
});

describe('on the Cash Flow', () => {
  const at = (code: string, flow: Flow): LayoutItem => ({ kind: 'account', code, flow });
  const section = (id: string, flow: 'in' | 'out', children: LayoutItem[], more: object = {}): LayoutItem => ({ kind: 'category', id, label: id, flow, children, ...more });
  const CASH: Layout = {
    version: 1,
    blocks: {
      accounts: [
        section('in', 'in', [at('590-0000', 'in')]), { kind: 'subtotal', id: 'sum', label: 'Sum' }, section('out', 'out', [at('900-A001', 'out')]),
        section('funding', 'in', [at('350-0000', 'net')]), section('unseen', 'in', [at('351-0000', 'net')], { hiddenFor: [COMPANY] }),
      ],
    },
  };
  const top = (id: string): TableRow => ({ id, depth: 0, label: id, node: id.replace(/^blk:/, ''), line: null });
  const money = (id: string): TableRow => { const [flow, , code] = id.split(':') as [Flow, string, string]; return { id, depth: 1, label: code, node: id, line: { code, flow, part: false, home: null } }; };
  const rows = [
    top('blk:in'), money('in:acc:590-0000'), top('sum'), top('blk:out'), money('out:acc:900-A001'), top('blk:funding'), money('net:acc:350-0000'),
    top('blk:unassigned:in'), money('in:acc:351-0000'), money('in:acc:591-0000'), top('blk:unassigned:out'), money('out:acc:351-0000'), money('out:acc:900-X001'),
  ];
  const there = laidRowsOf('rp', rows, CASH, { names: new Map(), parties: false });
  const to = (held: string, over: string, part = 0.5): Where | null => { const from = heldRow(there, held)!; return where(from, spotAt('rp', there, CASH, from, over, part, () => true)); };
  const OUT_OF_IT = { to: 'unassigned', mark: 'on', depth: 0 };

  test('a section goes before another by its title and behind it by its total, on either side of a subtotal, and last by the title of what is unassigned', () => {
    for (const part of [0.1, 0.9]) {
      expect(to('blk:funding', 'blk:out', part)).toEqual({ to: before('out'), mark: 'above', depth: 0 });
      expect(to('blk:in', 'total:blk:out', part)).toEqual({ to: before('funding'), mark: 'below', depth: 0 });
      for (const side of ['in', 'out']) expect(to('blk:in', `blk:unassigned:${side}`, part)).toEqual({ to: END, mark: 'above', depth: 0 });
      expect(to('blk:in', 'total:blk:unassigned:in', part)).toBeNull();
      expect(to('blk:in', 'out:acc:900-A001', part)).toBeNull();
    }
    expect(to('blk:funding', 'sum', 0.2)).toEqual({ to: before('sum'), mark: 'above', depth: 0 });
    expect(to('blk:funding', 'sum', 0.8)).toEqual({ to: before('out'), mark: 'below', depth: 0 });
    expect(to('sum', 'blk:funding', 0.8)).toEqual({ to: before('funding'), mark: 'above', depth: 0 });
  });

  test('a line leaves the layout by the Unassigned its own money is in, one of both by either; never beside a subtotal', () => {
    expect(to('in:acc:590-0000', 'blk:unassigned:in')).toEqual(OUT_OF_IT);
    expect(to('in:acc:590-0000', 'blk:unassigned:out')).toBeNull();
    expect(to('in:acc:590-0000', 'out:acc:900-X001')).toBeNull();
    expect(to('out:acc:900-A001', 'blk:unassigned:out')).toEqual(OUT_OF_IT);
    expect(to('out:acc:900-A001', 'blk:unassigned:in')).toBeNull();
    expect(to('out:acc:900-A001', 'in:acc:591-0000')).toBeNull();
    for (const side of ['in', 'out']) expect(to('net:acc:350-0000', `blk:unassigned:${side}`)).toEqual(OUT_OF_IT);
    for (const part of [0.1, 0.9]) expect(to('in:acc:590-0000', 'sum', part)).toBeNull();
  });

  test('a line of both placed in a section this company does not show is two under Unassigned, either of them the one line it is', () => {
    const placed = at('351-0000', 'net');
    for (const id of ['in:acc:351-0000', 'out:acc:351-0000']) expect(heldRow(there, id)).toMatchObject({ kind: 'loose', item: placed });
    expect(heldRow(there, 'in:acc:591-0000')).toMatchObject({ kind: 'loose', item: at('591-0000', 'in') });
    const spotOf = to('out:acc:351-0000', 'net:acc:350-0000', 0.2)!;
    expect(withMove(CASH, { block: 'accounts', item: placed, to: spotOf.to })!.blocks.accounts!.slice(3)).toEqual([
      section('funding', 'in', [placed, at('350-0000', 'net')]), section('unseen', 'in', [], { hiddenFor: [COMPANY] }),
    ]);
  });
});
