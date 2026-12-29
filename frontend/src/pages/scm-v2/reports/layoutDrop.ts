// ----------------------------------------------------------------------------
// layoutDrop — where a row dragged on a Finance report lands in the report's layout
// (owner 2026-12-28: 「我希望在这边就可以自己拖了，这样我就不需要去layout托了」 on the Forecast
// P&L, then 「我希望houzs的报表特别是cash flow， pnl都要能拖」). A line or a whole group goes
// before or behind the row it is held over, or into a group; a line held over Unassigned
// leaves the tree. On the P&L it goes from block to block too, and a whole block into another
// as a group (owner 2026-12-29: 「PNL 大组拖着大组分类可以做了」); on the Balance Sheet it stays
// in its own. The Cash Flow is one block, its top categories the sections of the page: a line
// goes from one to another and keeps its direction, a section or a running subtotal only
// among its likes. What no layout places (the fairs' lines, a purchase line's suppliers, the
// charges between departments, the profits, the balances) neither moves nor takes a row.
// Pure; the dragging is DragRows.tsx.
// ----------------------------------------------------------------------------

import { FORECAST_BLOCKS } from '../../../vendor/shared/forecast-pnl';
import {
  crossesBlocks, itemKey, placeBehind, withMove,
  type DropTarget, type Flow, type Layout, type LayoutAccount, type LayoutCategory, type LayoutItem, type LayoutMove, type LayoutSubtotal, type ReportKey, type Side, type WholeBlock,
} from '../../../vendor/scm/lib/report-layout';

/** A row of a report's table, in the table's order. `node`: what the layout knows it by, a block's key or a group's id.
    `line`: the account it prints, or a supplier's rebate by its key, with its direction on the Cash Flow; `part`: one of
    the rows the account is printed as by what stands under it (a debtor, a creditor, a kind of customer payment); `home`:
    the block it is of, where it stands in another. */
export type TableRow = {
  id: string; depth: number; label: string; node: string;
  line: { code: string; flow: Flow | null; part: boolean; home: string | null } | null;
};

/** The chart's names by code: an account printed as several rows is dragged as one, under its own name. `parties`: the
    table names every debtor and creditor, and such a row does not drag the account they are all part of. */
export type Chart = { names: ReadonlyMap<string, string>; parties: boolean };

/** A row of the table as the layout has it: its block, how deep it stands there (1 at the top), the rows it is printed as
    (itself, but for an account of several), and what it is — `block`, with all it holds where it can be dragged as one;
    `section`, the Cash Flow's top category; `own`, the account a group itself stands for, always the group's first line;
    `loose`, a line under Unassigned. `grip`: it can be dragged; `home`: the block a line is of. */
export type LaidRow = { block: string; depth: number; rows: readonly string[] } & (
  | { kind: 'block'; item: WholeBlock; label: string }
  | { kind: 'block'; item: null }
  | { kind: 'unassigned'; side: Side | null }
  | { kind: 'section'; item: LayoutCategory; label: string }
  | { kind: 'subtotal'; item: LayoutSubtotal; label: string }
  | { kind: 'group'; item: LayoutCategory; label: string }
  | { kind: 'line' | 'loose'; item: LayoutAccount; label: string; side: Side | null; grip: boolean; home: string }
  | { kind: 'own'; group: LayoutCategory }
);
export type MovableRow = Exclude<Extract<LaidRow, { item: unknown }>, { item: null }>;

/** The group of what a layout does not place, as the laid tree names it. */
export const UNASSIGNED = 'unassigned';
const CASH = 'accounts';
const titleOf = (block: string): string => FORECAST_BLOCKS.find((b) => b.key === block)?.title ?? block;

const lineKey = (code: string, flow: Flow | null): string => (flow === null ? code : `${flow}:${code}`);
type Index = { groups: ReadonlyMap<string, LayoutCategory>; lines: ReadonlyMap<string, LayoutAccount>; owned: ReadonlySet<string> };
function indexOf(items: readonly LayoutItem[], cash: boolean): Index {
  const groups = new Map<string, LayoutCategory>();
  const lines = new Map<string, LayoutAccount>();
  const owned = new Set<string>();
  const walk = (list: readonly LayoutItem[], side: Side | null): void => {
    for (const it of list) {
      if (it.kind === 'account') lines.set(lineKey(it.code, side && (it.flow ?? side)), it);
      if (it.kind !== 'category') continue;
      groups.set(it.id, it);
      if (it.code) owned.add(lineKey(it.code, side));
      walk(it.children, side);
    }
  };
  if (cash) for (const top of items) { if (top.kind === 'category') walk(top.children, top.flow ?? 'in'); } else walk(items, null);
  return { groups, lines, owned };
}

type Over = { depth: number; group: LayoutCategory | null; own: string | null; side: Side | null; loose: boolean; known: boolean };

/** The rows of the table the layout has a word on, by their ids. `chart`: null where an account is one row (the Forecast P&L). */
export function laidRows(report: ReportKey, rows: readonly TableRow[], layout: Layout, chart: Chart | null): ReadonlyMap<string, LaidRow> {
  const cash = report === 'rp';
  const out = new Map<string, LaidRow>();
  const put = (id: string, row: LaidRow): void => { if (!out.has(id)) out.set(id, row); };
  const cashItems = cash ? layout.blocks[CASH] ?? [] : [];
  let block = CASH;
  let index = indexOf(cashItems, true);
  let printed = new Map<string, { depth: number; rows: string[] }>();
  let title: string | null = null;
  let loose: string[] = [];
  let over: Over[] = [];
  const closeBlock = (): void => {
    if (title === null || !crossesBlocks(report) || printed.size === 0) return;
    const label = titleOf(block);
    out.set(title, { block, depth: 0, rows: [title], kind: 'block', item: { kind: 'block', key: block, label, loose }, label });
  };

  const blockRow = (r: TableRow): Over => {
    const at = { block, depth: 0, rows: [r.id] };
    const under = { depth: 0, group: null, own: null, side: null, loose: false, known: true };
    if (!cash) {
      if (!Object.hasOwn(layout.blocks, r.node)) return { ...under, known: false };
      closeBlock();
      block = r.node;
      index = indexOf(layout.blocks[block] ?? [], false);
      printed = new Map();
      title = r.id;
      loose = [];
      put(r.id, { ...at, block, kind: 'block', item: null });
      return under;
    }
    const side = (['in', 'out'] as const).find((x) => r.node === `${UNASSIGNED}:${x}`);
    if (side) { put(r.id, { ...at, kind: 'unassigned', side }); return { ...under, side, loose: true }; }
    const top = cashItems.find((it) => it.kind !== 'account' && it.id === r.node);
    if (top?.kind === 'subtotal') put(r.id, { ...at, kind: 'subtotal', item: top, label: r.label });
    if (top?.kind !== 'category') return { ...under, known: false };
    put(r.id, { ...at, kind: 'section', item: top, label: r.label });
    return { ...under, group: top, side: top.flow ?? 'in' };
  };

  for (const r of rows) {
    if (r.depth === 0) { over = [blockRow(r)]; continue; }
    while (over.length > 1 && over.at(-1)!.depth >= r.depth) over.pop();
    const under = over.at(-1);
    if (!under?.known) continue;
    const at = { block, depth: r.depth, rows: [r.id] };
    if (r.node === UNASSIGNED) {
      put(r.id, { ...at, kind: 'unassigned', side: null });
      over.push({ ...under, depth: r.depth, group: null, own: null, loose: true });
      continue;
    }
    const group = index.groups.get(r.node);
    if (group) {
      put(r.id, { ...at, kind: 'group', item: group, label: r.label });
      over.push({ ...under, depth: r.depth, group, own: group.code ? lineKey(group.code, under.side) : null, loose: false });
      continue;
    }
    if (!r.line) { over.push({ ...under, depth: r.depth, known: false }); continue; }
    const { code, part } = r.line;
    const flow = cash ? r.line.flow : null;
    const key = lineKey(code, flow);
    const same = printed.get(key) ?? { depth: r.depth, rows: [] };
    printed.set(key, same);
    same.rows.push(r.id);
    const line = { block, ...same, label: r.label, side: under.loose ? under.side : null, grip: !(chart?.parties && part), home: r.line.home ?? block };
    const item = index.lines.get(key) ?? (cash && under.loose ? index.lines.get(lineKey(code, 'net')) : undefined);
    if (under.group && under.own === key) put(r.id, { block, ...same, kind: 'own', group: under.group });
    else if (item) put(r.id, { ...line, kind: under.loose ? 'loose' : 'line', item });
    else if (under.loose && !index.owned.has(key)) {
      put(r.id, { ...line, kind: 'loose', item: { kind: 'account', code, ...(flow ? { flow } : {}) } });
      loose.push(code);
    }
    over.push({ ...under, depth: r.depth });
  }
  closeBlock();
  for (const r of out.values()) if ('grip' in r && r.rows.length > 1) r.label = chart?.names.get(r.item.code) ?? r.label;
  return out;
}

/** What the row of this id drags; null for one that stays where it is. */
export const heldRow = (laid: ReadonlyMap<string, LaidRow>, id: string | undefined): MovableRow | null => {
  const r = laid.get(id ?? '');
  return r && 'item' in r && r.item !== null && (!('grip' in r) || r.grip) ? r : null;
};

/** Where a row held over another would land, and how that is shown: a line above or below the row under the mouse, as deep as
    it would stand, or that row itself (`on`: in the folded group, or out to Unassigned). */
export type DropSpot = { block: string; to: LayoutMove['to']; mark: 'above' | 'below' | 'on'; depth: number };
const END: DropTarget = { kind: 'end' };
const firstIn = (items: readonly LayoutItem[], empty: DropTarget): DropTarget => (items[0] ? { kind: 'before', key: itemKey(items[0]) } : empty);
const leavesBy = (held: MovableRow, side: Side | null): boolean =>
  held.item.kind === 'account' && (side === null || held.item.flow === side || held.item.flow === 'net');

type Landing = Omit<DropSpot, 'block'>;
function landing(layout: Layout, held: MovableRow, at: LaidRow, total: boolean, part: number, open: boolean): Landing | null {
  const { block, depth } = at;
  const group = held.kind === 'group' || held.kind === 'block';
  const stranger = 'home' in held && held.home !== block;
  const edge = group ? 0.5 : 0.25;
  const before = (item: LayoutItem): Landing => ({ to: { kind: 'before', key: itemKey(item) }, mark: 'above', depth });
  const behind = (item: LayoutItem): Landing | null => { const to = placeBehind(layout, block, itemKey(item)); return to && { to, mark: 'below', depth }; };
  const inside = (cat: LayoutCategory): DropTarget => ({ kind: 'into', categoryId: cat.id });
  if (held.kind === 'section' || held.kind === 'subtotal') {
    if (at.kind === 'section') return total ? behind(at.item) : before(at.item);
    if (at.kind === 'subtotal') return part < 0.5 ? before(at.item) : behind(at.item);
    return at.kind === 'unassigned' && !total ? { to: END, mark: 'above', depth } : null;
  }
  switch (at.kind) {
    case 'block': return total ? { to: END, mark: 'above', depth: 1 } : { to: firstIn(layout.blocks[block] ?? [], END), mark: 'below', depth: 1 };
    case 'section': return total ? { to: inside(at.item), mark: 'above', depth: 1 } : { to: firstIn(at.item.children, inside(at.item)), mark: 'below', depth: 1 };
    case 'subtotal': return null;
    case 'unassigned':
      if (at.side !== null) return leavesBy(held, at.side) ? { to: 'unassigned', mark: 'on', depth } : null;
      if (!total && (group || stranger || part < edge)) return { to: END, mark: 'above', depth };
      return stranger ? null : { to: 'unassigned', mark: 'on', depth };
    case 'loose': return !stranger && leavesBy(held, at.side) ? { to: 'unassigned', mark: 'on', depth } : null;
    case 'own': return { to: firstIn(at.group.children, inside(at.group)), mark: 'below', depth };
    case 'line': return part < 0.5 ? before(at.item) : behind(at.item);
    case 'group': {
      const { item } = at;
      if (total) return !group && part < 0.5 ? { to: inside(item), mark: 'above', depth: depth + 1 } : behind(item);
      if (part < edge) return before(item);
      if (open) return { to: firstIn(item.children, inside(item)), mark: 'below', depth: depth + 1 };
      return part >= 1 - edge ? behind(item) : { to: inside(item), mark: 'on', depth };
    }
  }
}

/** Where the row `held` lands over the row of id `over` (a group's or a block's total is `total:` and its id), `part` of the
    way down it. Over a line: above it or below it. Over a group's title, a line goes into the group (first where it stands
    `open`, last where it is folded) but at the title's edges, a group beside it: a group is moved among groups, and into an
    open one only by its lines. Over a section of the Cash Flow, first in it by its title and last by its total; another
    section goes before it, or behind it. A line under another block's Unassigned would be of that block, which only the
    chart says: it goes last in that block's tree instead. Null where it would change nothing or may not go: another block
    but on the P&L, a group into itself, a line for Unassigned that is there already or whose money goes the other way. */
export function spotAt(
  report: ReportKey, laid: ReadonlyMap<string, LaidRow>, layout: Layout, held: MovableRow, over: string, part: number, open: (id: string, depth: number) => boolean,
): DropSpot | null {
  const total = over.startsWith('total:');
  const id = total ? over.slice('total:'.length) : over;
  const at = laid.get(id);
  if (!at || (at.block !== held.block && !crossesBlocks(report))) return null;
  const spot = landing(layout, held, at, total, part, open(id, at.depth));
  if (!spot || (held.kind === 'loose' && spot.to === 'unassigned')) return null;
  return withMove(layout, { block: at.block, item: held.item, to: spot.to }) ? { ...spot, block: at.block } : null;
}
