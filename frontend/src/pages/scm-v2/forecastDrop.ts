// ----------------------------------------------------------------------------
// forecastDrop — where a row dragged on the Forecast P&L lands in the P&L's layout
// (owner 2026-12-28: 「我希望在这边就可以自己拖了，这样我就不需要去layout托了」). A line or
// a whole group goes before or behind the row it is held over, or into a group, inside
// its own block; a line held over Unassigned leaves the tree. What no layout places (the
// fairs' lines, a purchase line's suppliers, the charges between departments, the
// profits) neither moves nor takes a row. Pure; the dragging is ForecastArrange.tsx.
// ----------------------------------------------------------------------------

import { lineOfId } from '../../vendor/shared/forecast-pnl';
import {
  itemKey, placeBehind, withMove, type DropTarget, type Layout, type LayoutAccount, type LayoutCategory, type LayoutItem, type LayoutMove,
} from '../../vendor/scm/lib/report-layout';
import { COMPANY_BLOCKS, UNASSIGNED } from './forecastRows';
import type { GridRow } from './reports/FinanceGrid';

/** A row of the table as the layout has it: its block, how deep it stands there (1 at the top), and what it is — `own`, the
    account a group itself stands for, always the group's first line; `loose`, a line under Unassigned. */
export type LaidRow = { block: string; depth: number } & (
  | { kind: 'block' | 'unassigned' }
  | { kind: 'group'; item: LayoutCategory; label: string }
  | { kind: 'line' | 'loose'; item: LayoutAccount; label: string }
  | { kind: 'own'; group: LayoutCategory }
);
export type MovableRow = Extract<LaidRow, { item: LayoutItem }>;

const codeOf = (id: string): string | null => {
  const line = lineOfId(id);
  if (line?.kind === 'account') return line.code;
  return line?.kind === 'figure' ? line.id : null;
};

/** The rows of the table the layout has a word on, by their ids. */
export function laidRows(rows: readonly GridRow[], layout: Layout): ReadonlyMap<string, LaidRow> {
  const out = new Map<string, LaidRow>();
  for (const { id: block, kids } of rows) {
    if (!kids || !(block in COMPANY_BLOCKS)) continue;
    const groups = new Map<string, LayoutCategory>();
    const index = (items: readonly LayoutItem[]): void => items.forEach((it) => { if (it.kind === 'category') { groups.set(it.id, it); index(it.children); } });
    index(layout.blocks[block] ?? []);
    const owned = new Set([...groups.values()].map((g) => g.code));
    const walk = (list: readonly GridRow[], depth: number, group: LayoutCategory | null, loose: boolean): void => {
      for (const r of list) {
        const at = { block, depth };
        if (r.kids) {
          const id = r.id.slice(block.length + 1);
          const item = groups.get(id);
          if (id === UNASSIGNED) { out.set(r.id, { ...at, kind: 'unassigned' }); walk(r.kids, depth + 1, null, true); }
          if (item) { out.set(r.id, { ...at, kind: 'group', item, label: r.label }); walk(r.kids, depth + 1, item, false); }
          continue;
        }
        const code = codeOf(r.id);
        if (code === null) continue;
        if (!owned.has(code)) out.set(r.id, { ...at, kind: loose ? 'loose' : 'line', item: { kind: 'account', code }, label: r.label });
        else if (group) out.set(r.id, { ...at, kind: 'own', group });
      }
    };
    out.set(block, { block, depth: 0, kind: 'block' });
    walk(kids, 1, null, false);
  }
  return out;
}

/** What the row of this id drags; null for one that stays where it is. */
export const heldRow = (laid: ReadonlyMap<string, LaidRow>, id: string | undefined): MovableRow | null => {
  const r = laid.get(id ?? '');
  return r && 'item' in r ? r : null;
};
/** The table's rows, each that can be dragged by its name saying so. */
export const withGrips = (rows: readonly GridRow[], laid: ReadonlyMap<string, LaidRow>): GridRow[] =>
  rows.map((r) => ({ ...r, ...(heldRow(laid, r.id) ? { moves: true as const } : {}), ...(r.kids ? { kids: withGrips(r.kids, laid) } : {}) }));

/** Where a row held over another would land, and how that is shown: a line above or below the row under the mouse, as deep as
    it would stand, or that row itself (`on`: in the folded group, or out to Unassigned). */
export type DropSpot = { to: LayoutMove['to']; mark: 'above' | 'below' | 'on'; depth: number };
const END: DropTarget = { kind: 'end' };
const firstIn = (items: readonly LayoutItem[], empty: DropTarget): DropTarget => (items[0] ? { kind: 'before', key: itemKey(items[0]) } : empty);

function landing(layout: Layout, group: boolean, at: LaidRow, total: boolean, part: number, open: boolean): DropSpot | null {
  const { block, depth } = at;
  const edge = group ? 0.5 : 0.25;
  const before = (item: LayoutItem): DropSpot => ({ to: { kind: 'before', key: itemKey(item) }, mark: 'above', depth });
  const behind = (item: LayoutItem): DropSpot | null => { const to = placeBehind(layout, block, itemKey(item)); return to && { to, mark: 'below', depth }; };
  const inside = (group: LayoutCategory): DropTarget => ({ kind: 'into', categoryId: group.id });
  switch (at.kind) {
    case 'block': return total ? { to: END, mark: 'above', depth: 1 } : { to: firstIn(layout.blocks[block] ?? [], END), mark: 'below', depth: 1 };
    case 'unassigned': return !total && (group || part < edge) ? { to: END, mark: 'above', depth } : { to: 'unassigned', mark: 'on', depth };
    case 'loose': return { to: 'unassigned', mark: 'on', depth };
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
    open one only by its lines. Null where it would change nothing or may not go: another block, a group into itself, a line
    for Unassigned that is there already. */
export function spotAt(
  laid: ReadonlyMap<string, LaidRow>, layout: Layout, held: MovableRow, over: string, part: number, open: (id: string, depth: number) => boolean,
): DropSpot | null {
  const total = over.startsWith('total:');
  const id = total ? over.slice('total:'.length) : over;
  const at = laid.get(id);
  if (!at || at.block !== held.block) return null;
  const spot = landing(layout, held.kind === 'group', at, total, part, open(id, at.depth));
  if (!spot || (held.kind === 'loose' && spot.to === 'unassigned')) return null;
  return withMove(layout, { block: held.block, item: held.item, to: spot.to }) ? spot : null;
}
