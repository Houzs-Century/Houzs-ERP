// ----------------------------------------------------------------------------
// report-layout — the layout a Finance report is drawn on (owner 2026-09-14,
// docs/bugs/0911: 我想要有 level，父子 account 分层 … 我要能自己调动排版，然后能自己加大
// categories … 做公用然后选要不要，类似 chart of account). What a layout is and how a
// report is laid on it is vendor/shared/report-laying.ts, the server's own; the reads
// and writes go to /accounting/reports/layout; the pure operations below are what the
// editor and a row dragged on a report do to a tree — every one returns a NEW layout
// and leaves the one it was given alone.
// ----------------------------------------------------------------------------

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import {
  LAYOUT_MAX_DEPTH, SPLIT_MAX_PART, ownLines, type CashSplit, type Flow, type LaidNode, type Layout, type LayoutCategory, type LayoutItem, type PnlBlock, type PnlLaid, type Side,
} from '../../shared/report-laying';
import { authedFetch } from './authed-fetch';
import { DEPARTMENT_READS } from './department-queries';
import { writeFailedAs } from './mutation-error';

export {
  SPLIT_MAX_PART, laidDepth, pctOf,
  type CashSplit, type Flow, type LaidNode, type Layout, type LayoutAccount, type LayoutCategory, type LayoutItem, type LayoutSubtotal, type SettleDeposit, type Side,
} from '../../shared/report-laying';

export type ReportKey = 'pnl' | 'balance_sheet' | 'performance' | 'rp';

export const REPORT_TITLES: Record<ReportKey, string> = {
  pnl: 'P&L', balance_sheet: 'Balance sheet', performance: 'Performance P&L', rp: 'Cash flow',
};

/** Whether a report's lines and groups go from one of its blocks to another; elsewhere the chart's section says the block. */
export const crossesBlocks = (report: ReportKey): boolean => report === 'pnl';

export type LayoutBlockDef = { key: string; title: string; sections: string[] };
export type LayoutAccountRow = {
  code: string; name: string; type: string; parentCode: string | null; section: string | null;
  perCompany: Partial<Record<number, { active: boolean }>>;
};
export type LayoutCompany = { id: number; code: string };

export type ReportLayoutResponse = {
  report: ReportKey;
  blocks: LayoutBlockDef[];
  stored: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
  layout: Layout;
  companies: LayoutCompany[];
  accounts: LayoutAccountRow[];
};

/** The keys of every line under a node — a category's drill-down is all of its rows. */
export const leafKeys = (n: LaidNode): string[] =>
  n.children.length === 0 ? (n.key ? [n.key] : []) : n.children.flatMap(leafKeys);

/** The account codes a node stands for — its own when it is an account, else
    every account beneath it (the general ledger opens on them; docs/bugs/0924). */
export const leafCodes = (n: LaidNode): string[] =>
  n.kind === 'account' && n.code ? [n.code] : n.children.flatMap(leafCodes);

/** Where the general ledger opens for these accounts and this period. */
export const ledgerHref = (codes: string[], from: string, to: string): string =>
  `/scm/accounting?tab=gl&accounts=${encodeURIComponent(codes.join(','))}&from=${from}&to=${to}`;

/** Whether a page prints a block of the P&L that may be left out: something stands in it, or a line of its own stands in
    another, so there is a place to drag that back to. */
export const blockShows = (laid: PnlLaid, block: PnlBlock): boolean => laid[block].length > 0 || ownLines(laid, block).length > 0;

/** A laid tree as a flat list with each node's depth — for a CSV, a PDF, or
    a screen that folds by level (a node prints while its depth ≤ the level). */
export type FlatLaid = { node: LaidNode; depth: number };
export const flattenLaid = (nodes: LaidNode[], depth = 1): FlatLaid[] =>
  nodes.flatMap((node) => [{ node, depth }, ...flattenLaid(node.children, depth + 1)]);

/** A line of a flattened tree, as the fold rule reads it. */
export type FoldableLine = { id: string; depth: number };

/** Whether the line at `i` folds lines under it (the next line sits deeper). */
export const foldsChildren = (lines: FoldableLine[], i: number): boolean => {
  return i + 1 < lines.length && lines[i + 1]!.depth > lines[i]!.depth;
};

/** Whether a folder is open: the person's own choice first, else the level
    (L1 shows depth-1 rows folded, All shows everything). */
export const folderOpen = (line: FoldableLine, level: number | 'all', open: Record<string, boolean>): boolean =>
  open[line.id] ?? (level === 'all' || line.depth < level);

/** The lines a screen shows: a line shows while every folder above it is
    open. Depth 0 lines (block titles, totals) are never folded away. */
export const linesVisible = <L extends FoldableLine>(lines: L[], level: number | 'all', open: Record<string, boolean>): L[] => {
  const shown: L[] = [];
  const stack: Array<{ depth: number; open: boolean }> = [];
  lines.forEach((l, i) => {
    while (stack.length > 0 && stack[stack.length - 1]!.depth >= l.depth) stack.pop();
    if (stack.every((s) => s.open)) shown.push(l);
    if (foldsChildren(lines, i)) stack.push({ depth: l.depth, open: folderOpen(l, level, open) });
  });
  return shown;
};

/** A line as the totals-below rule reads it: a folder's figures, by column. */
export type TotalsBelowLine = FoldableLine & { label: string; kind: string; totalLabel?: string; cells: Partial<Record<string, unknown>> };

/** Owner 2026-11-05 (subtotal 可以放在下面吗？): every OPEN group below the top
 *  level prints its figures on a "Total <name>" line after its rows, its own title
 *  line bare; a folded group keeps its figures on the title (its rows, and so its
 *  total, are folded away). `shown` is linesVisible's output for `all`. Top-level
 *  lines (depth 0: block titles, the report's own totals) are left as they are. A group
 *  whose one line already prints its figures gets no Total line (owner 2026-11-27: Total
 *  PURCHASES and Total COST OF FUNDS read the same). */
export function totalsBelow<L extends TotalsBelowLine>(
  shown: L[], all: L[], level: number | 'all', open: Record<string, boolean>,
): Array<L & { bare?: boolean; totalOf?: string }> {
  const out: Array<L & { bare?: boolean; totalOf?: string }> = [];
  const stack: Array<{ folder: L; under: L[] }> = [];
  const close = ({ folder: f, under }: { folder: L; under: L[] }) => {
    if (under.length === 1 && sameFigures(f.cells, under[0]!.cells)) return;
    out.push({ ...f, id: `sub:${f.id}`, label: f.totalLabel ?? `Total ${f.label}`, kind: 'total', totalOf: f.id });
  };
  for (const l of shown) {
    while (stack.length > 0 && stack[stack.length - 1]!.folder.depth >= l.depth) close(stack.pop()!);
    stack[stack.length - 1]?.under.push(l);
    const i = all.indexOf(l);
    const folder = l.depth > 0 && (l.kind === 'category' || l.kind === 'unassigned') && i >= 0 && foldsChildren(all, i);
    if (folder && folderOpen(l, level, open)) {
      out.push({ ...l, bare: true });
      stack.push({ folder: l, under: [] });
    } else out.push(l);
  }
  while (stack.length > 0) close(stack.pop()!);
  return out;
}

/** An account's name without the code a laid label carries before it (`900-I002 · NAME`). */
export const nameWithoutCode = (label: string, code: string | null | undefined): string =>
  (code && label.startsWith(`${code} · `) ? label.slice(code.length + 3) : label);

const figureOf = (cell: unknown): number | undefined =>
  (cell !== null && typeof cell === 'object' && 'amountSen' in cell ? Number(cell.amountSen) : undefined);

const sameFigures = (a: TotalsBelowLine['cells'], b: TotalsBelowLine['cells']): boolean =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => figureOf(a[k]) === figureOf(b[k]));


const layoutRead = (report: ReportKey) => ({
  queryKey: ['report-layout', report] as const,
  queryFn: () => authedFetch<ReportLayoutResponse>(`/accounting/reports/layout?report=${report}`),
});
export const useReportLayout = (report: ReportKey, enabled = true) => useQuery({ ...layoutRead(report), enabled, staleTime: 30_000 });

type SaveResponse = { ok: boolean; stored: boolean; layout: Layout; updatedAt: string | null; updatedBy: string | null };
const putLayout = (report: ReportKey, layout: Layout) =>
  authedFetch<SaveResponse>(`/accounting/reports/layout?report=${report}`, { method: 'PUT', body: JSON.stringify({ layout }) });

const REPORT_QUERY_KEYS: Record<ReportKey, readonly string[]> = {
  pnl: ['report-pnl', 'forecast-pnl'], balance_sheet: ['report-bs'], performance: ['report-performance'], rp: ['report-rp'],
};
const readAgain = (qc: QueryClient, report: ReportKey) => {
  void qc.invalidateQueries({ queryKey: ['report-layout', report] });
  for (const key of REPORT_QUERY_KEYS[report]) void qc.invalidateQueries({ queryKey: [key] });
};

export const useSaveReportLayout = (report: ReportKey) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (layout: Layout) => putLayout(report, layout),
    onSuccess: () => readAgain(qc, report),
  });
};

/** The moves cannot all be made on the layout as it is saved now, so none was. `still`: the ones that can. */
export class LayoutChangedMeanwhile extends Error {
  constructor(readonly still: readonly LayoutMove[]) {
    super('The layout was changed since this page read it. The page now shows it as it is saved, with your moves that can still be made: look at it, then save again.');
  }
}
const READS_LAID_ON: Record<ReportKey, ReadonlyArray<readonly string[]>> = {
  pnl: [['report-pnl'], ['report-pnl-views'], DEPARTMENT_READS], balance_sheet: [['report-bs'], ['report-bs-forecast']], performance: [], rp: [['report-rp'], ['report-rp-forecast']],
};
/** A whole block takes the accounts the chart files under it and no page has printed yet, too. */
const withSpares = (move: LayoutMove, { report, layout, blocks, accounts }: ReportLayoutResponse): LayoutMove => {
  const { item } = move;
  const block = item.kind === 'block' ? blocks.find((b) => b.key === item.key) : undefined;
  if (item.kind !== 'block' || !block) return move;
  return { ...move, item: { ...item, loose: [...new Set([...item.loose, ...unplacedAccounts(report, layout, block, accounts).map((a) => a.code)])] } };
};
/** The moves made, in their order, on a report's layout as the server gave it. `still`: the ones that can be made on it. */
export const movesOn = (now: ReportLayoutResponse, moves: readonly LayoutMove[]): { layout: Layout; still: LayoutMove[] } => {
  let { layout } = now;
  const still = moves.filter((move) => {
    const next = moved(layout, withSpares(move, { ...now, layout }));
    layout = next ?? layout;
    return next !== null;
  });
  return { layout, still };
};
/** Saves the moves, in the order they were made, on a report's layout as the server has it now, so a page open for long puts
    nobody's change back. The answer is kept as this browser's read of the layout: a page lays the rows it has read on it
    itself, with none of its figures read again. */
export const useMovesOnLayout = (report: ReportKey) => {
  const qc = useQueryClient();
  const read = layoutRead(report);
  return useMutation({
    scope: { id: `report-layout-${report}` },
    mutationFn: async (moves: readonly LayoutMove[]) => {
      const now = await qc.fetchQuery({ ...read, staleTime: 0 });
      const { layout, still } = movesOn(now, moves);
      if (still.length < moves.length) throw new LayoutChangedMeanwhile(still);
      return sameTree(layout, now.layout) ? now : putLayout(report, layout);
    },
    onSuccess: ({ stored, layout, updatedAt, updatedBy }) => {
      qc.setQueryData<ReportLayoutResponse>(read.queryKey, (d) => d && { ...d, stored, layout, updatedAt, updatedBy });
      for (const queryKey of READS_LAID_ON[report]) void qc.invalidateQueries({ queryKey, refetchType: 'none' });
    },
    onError: writeFailedAs('The move was not saved'),
  });
};

/** Back to the chart's own layout, which no page can tell is the later one: everything laid is read again. */
export const useResetReportLayout = (report: ReportKey) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => authedFetch<SaveResponse>(`/accounting/reports/layout?report=${report}`, { method: 'DELETE' }),
    onSuccess: () => {
      readAgain(qc, report);
      for (const queryKey of READS_LAID_ON[report]) void qc.invalidateQueries({ queryKey });
    },
  });
};


export const fmtPct = (pct: number | null): string => (pct === null ? '—' : `${pct.toFixed(1)}%`);

/** One key per item: a category or a subtotal by its id, an account by its
    code — and on the Cash Flow by its direction too, since one account may
    sit twice (its money in, its money out). */
export const accountKey = (code: string, flow?: Flow): string => (flow ? `a:${flow}:${code}` : `a:${code}`);
export const itemKey = (it: LayoutItem): string => (it.kind === 'account' ? accountKey(it.code, it.flow) : it.id);

/** A whole block of the P&L, dragged into another: what its tree holds, and the lines of it no place has (`loose`). */
export type WholeBlock = { kind: 'block'; key: string; label: string; loose: readonly string[] };
const wholeId = (block: string): string => `block:${block}`;
const isWhole = (it: LayoutItem, block: string): boolean =>
  it.kind === 'category' && (it.id === wholeId(block) || it.id.startsWith(`${wholeId(block)}:`));

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
export const sameTree = (a: Layout, b: Layout): boolean => a === b || JSON.stringify(a.blocks) === JSON.stringify(b.blocks);

type Located = { list: LayoutItem[]; index: number; item: LayoutItem };

const locate = (items: LayoutItem[], key: string): Located | null => {
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i]!;
    if (itemKey(it) === key) return { list: items, index: i, item: it };
    if (it.kind === 'category') {
      const hit = locate(it.children, key);
      if (hit) return hit;
    }
  }
  return null;
};

const locateIn = (layout: Layout, key: string): Located | null => {
  for (const items of Object.values(layout.blocks)) {
    const hit = locate(items, key);
    if (hit) return hit;
  }
  return null;
};

const contains = (it: LayoutItem, key: string): boolean =>
  it.kind === 'category' && it.children.some((k) => itemKey(k) === key || contains(k, key));

/** The block that holds the key, or null. */
export const blockOfKey = (layout: Layout, key: string): string | null => {
  for (const [block, items] of Object.entries(layout.blocks)) if (locate(items, key)) return block;
  return null;
};

/** Up or down one place among its siblings; the ends stay put. */
export function moveWithinSiblings(layout: Layout, block: string, key: string, delta: -1 | 1): Layout {
  const next = clone(layout);
  const hit = locate(next.blocks[block] ?? [], key);
  if (!hit) return layout;
  const to = hit.index + delta;
  if (to < 0 || to >= hit.list.length) return layout;
  const [item] = hit.list.splice(hit.index, 1);
  hit.list.splice(to, 0, item!);
  return next;
}

export function renameCategory(layout: Layout, id: string, label: string): Layout {
  const next = clone(layout);
  for (const items of Object.values(next.blocks)) {
    const hit = locate(items, id);
    if (hit && (hit.item.kind === 'category' || hit.item.kind === 'subtotal')) { hit.item.label = label; return next; }
  }
  return layout;
}

/** A new, empty category at the end of the block, or of the parent category. */
export function addCategory(layout: Layout, block: string, parentId: string | null, label: string, id: string): Layout {
  const next = clone(layout);
  const items = next.blocks[block] ?? (next.blocks[block] = []);
  const cat: LayoutCategory = { kind: 'category', id, label, children: [] };
  if (parentId === null) { items.push(cat); return next; }
  const hit = locate(items, parentId);
  if (!hit || hit.item.kind !== 'category') return layout;
  hit.item.children.push(cat);
  return next;
}

/** The category goes; whatever it held takes its place, in order — an
    account is never lost by deleting the shelf it sat on. */
export function removeCategory(layout: Layout, id: string): Layout {
  const next = clone(layout);
  for (const items of Object.values(next.blocks)) {
    const hit = locate(items, id);
    if (hit && hit.item.kind === 'category') {
      hit.list.splice(hit.index, 1, ...hit.item.children);
      return next;
    }
  }
  return layout;
}

/** Tick (shown) or untick (hidden) a category for one company. */
export function setCategoryTick(layout: Layout, id: string, companyId: number, shown: boolean): Layout {
  const next = clone(layout);
  for (const items of Object.values(next.blocks)) {
    const hit = locate(items, id);
    if (!hit || hit.item.kind !== 'category') continue;
    const hidden = new Set(hit.item.hiddenFor ?? []);
    if (shown) hidden.delete(companyId); else hidden.add(companyId);
    if (hidden.size > 0) hit.item.hiddenFor = [...hidden].sort((a, b) => a - b);
    else delete hit.item.hiddenFor;
    return next;
  }
  return layout;
}

export type DropTarget =
  | { kind: 'into'; categoryId: string }
  | { kind: 'before'; key: string }
  | { kind: 'end' };

/**
 * Put an item somewhere in a block — dragged from elsewhere in the tree, on
 * the P&L from another block too, or from an Unassigned list (then it is not
 * in the tree yet). A category can never be dropped into itself or into
 * anything under it.
 */
export function placeItem(layout: Layout, block: string, item: LayoutItem, target: DropTarget): Layout {
  const key = itemKey(item);
  if (target.kind === 'into' && (target.categoryId === key || contains(item, target.categoryId))) return layout;
  if (target.kind === 'before' && (target.key === key || contains(item, target.key))) return layout;
  if (item.kind === 'subtotal' && (target.kind === 'into' || (target.kind === 'before' && !(layout.blocks[block] ?? []).some((it) => itemKey(it) === target.key)))) return layout;
  const next = clone(layout);
  const items = next.blocks[block] ?? (next.blocks[block] = []);
  const was = locateIn(next, key);
  const moving: LayoutItem = was ? was.item : clone(item);
  if (was) was.list.splice(was.index, 1);
  if (target.kind === 'end') { items.push(moving); return next; }
  if (target.kind === 'into') {
    const cat = locate(items, target.categoryId);
    if (!cat || cat.item.kind !== 'category') return layout;
    cat.item.children.push(moving);
    return next;
  }
  const at = locate(items, target.key);
  if (!at) return layout;
  at.list.splice(at.index, 0, moving);
  return next;
}

/** An account leaf out of the tree — it goes back to Unassigned, never away. */
export function unplaceAccount(layout: Layout, code: string, flow?: Flow): Layout {
  const next = clone(layout);
  const hit = locateIn(next, accountKey(code, flow));
  if (!hit || hit.item.kind !== 'account') return layout;
  hit.list.splice(hit.index, 1);
  return next;
}

/** The place right behind an item: before the one that follows it, or the end of the group (or the block) it stands in; null
    for an item the tree does not hold. An item put there goes behind it; the item itself put there again stands where it did. */
export function placeBehind(layout: Layout, block: string, key: string): DropTarget | null {
  const walk = (items: LayoutItem[], end: DropTarget): DropTarget | null => {
    for (const [i, it] of items.entries()) {
      const next = items.at(i + 1);
      if (itemKey(it) === key) return next ? { kind: 'before', key: itemKey(next) } : end;
      const under = it.kind === 'category' ? walk(it.children, { kind: 'into', categoryId: it.id }) : null;
      if (under) return under;
    }
    return null;
  };
  return walk(layout.blocks[block] ?? [], { kind: 'end' });
}

/** A whole block as a group of its own, and the layout without what it held; null for a block with nothing in it. */
function wholeAsGroup(layout: Layout, { key, label, loose }: WholeBlock): { group: LayoutCategory; rest: Layout } | null {
  const placed = placedCodes(Object.values(layout.blocks).flat());
  const spares = loose.filter((code) => !placed.has(code)).map((code): LayoutItem => ({ kind: 'account', code }));
  const children = [...clone(layout.blocks[key] ?? []), ...spares];
  if (children.length === 0) return null;
  const taken = new Set(categoryIds(layout));
  let id = wholeId(key);
  for (let n = 2; taken.has(id); n += 1) id = `${wholeId(key)}:${n}`;
  return { group: { kind: 'category', id, label, children }, rest: { ...layout, blocks: { ...layout.blocks, [key]: [] } } };
}
/** A whole block back at the top of its own is its rows again. */
const unwrapped = (layout: Layout, block: string): Layout => {
  const items = layout.blocks[block] ?? [];
  return items.some((it) => isWhole(it, block))
    ? { ...layout, blocks: { ...layout.blocks, [block]: items.flatMap((it) => (it.kind === 'category' && isWhole(it, block) ? it.children : [it])) } } : layout;
};
const depthOf = (items: readonly LayoutItem[]): number =>
  items.reduce((d, it) => Math.max(d, it.kind === 'category' ? 1 + Math.max(1, depthOf(it.children)) : 1), 0);

/** An item dragged into a block: to a place in its tree, or, an account, out of the tree to Unassigned. */
export type LayoutMove = { block: string; item: LayoutItem | WholeBlock; to: DropTarget | 'unassigned' };
/** The layout with the move made, the same one where it stands so already; null for a move that cannot be made: a group under
    itself, a place that is gone, a tree deeper than a layout may be. */
function moved(layout: Layout, { block, item, to }: LayoutMove): Layout | null {
  if (to === 'unassigned') return item.kind === 'account' ? unplaceAccount(layout, item.code, item.flow) : null;
  const whole = item.kind === 'block' ? block !== item.key && wholeAsGroup(layout, item) : { group: item, rest: layout };
  if (!whole) return null;
  const placed = placeItem(whole.rest, block, whole.group, to);
  if (placed === whole.rest) return null;
  const next = unwrapped(placed, block);
  if (sameTree(next, layout)) return layout;
  return depthOf(next.blocks[block] ?? []) > LAYOUT_MAX_DEPTH ? null : next;
}
/** The layout with the move made; null where it changes nothing or cannot be made. */
export const withMove = (layout: Layout, move: LayoutMove): Layout | null => {
  const next = moved(layout, move);
  return next === layout ? null : next;
};

const placedCodes = (items: LayoutItem[], into = new Set<string>()): Set<string> => {
  for (const it of items) {
    if (it.kind === 'account') into.add(it.code);
    else if (it.kind === 'category') { if (it.code) into.add(it.code); placedCodes(it.children, into); }
  }
  return into;
};

const placedOnSide = (items: LayoutItem[], wanted: Side): Set<string> => {
  const into = new Set<string>();
  const walk = (list: LayoutItem[], side: Side): void => {
    for (const it of list) {
      if (it.kind === 'subtotal') continue;
      if (it.kind === 'account') { const f = it.flow ?? side; if (f === wanted || f === 'net') into.add(it.code); continue; }
      if (it.code && side === wanted) into.add(it.code);
      walk(it.children, side);
    }
  };
  for (const it of items) if (it.kind === 'category') walk([it], it.flow ?? 'in');
  return into;
};

/** The block's accounts (by the chart's section) the tree does not place —
    what the report prints under Unassigned, and what the editor offers to
    drag in. On the P&L one placed in another block is placed. On the Cash
    Flow a side is asked for: the accounts whose money in (or out) no line
    reads yet. */
export function unplacedAccounts(report: ReportKey, layout: Layout, block: LayoutBlockDef, accounts: LayoutAccountRow[], side?: Side): LayoutAccountRow[] {
  const items = crossesBlocks(report) ? Object.values(layout.blocks).flat() : layout.blocks[block.key] ?? [];
  const placed = side ? placedOnSide(items, side) : placedCodes(items);
  return accounts
    .filter((a) => a.section !== null && block.sections.includes(a.section) && !placed.has(a.code))
    .sort((a, b) => a.code.localeCompare(b.code));
}

/* ── the Cash Flow's own operations (owner 2026-09-18) ───────────────────── */

/** A top category's side — In feeds Total Cash In, Out feeds Total Cash Out;
    a category deeper down follows its parent, so it is left alone. */
export function setCategoryFlow(layout: Layout, id: string, side: Side): Layout {
  const next = clone(layout);
  for (const items of Object.values(next.blocks)) {
    const top = items.find((it) => it.kind === 'category' && it.id === id);
    if (top && top.kind === 'category') { top.flow = side; return next; }
  }
  return layout;
}

/** What a category's subtotal line prints (Total Cash In, Net Loan …); a
    blank name goes back to "Total <label>". Kept as typed — the server trims. */
export function setTotalLabel(layout: Layout, id: string, label: string): Layout {
  const next = clone(layout);
  for (const items of Object.values(next.blocks)) {
    const hit = locate(items, id);
    if (!hit || hit.item.kind !== 'category') continue;
    if (label.trim()) hit.item.totalLabel = label; else delete hit.item.totalLabel;
    return next;
  }
  return layout;
}

/** A category's Settlement / Deposit parts, at any depth; null clears them, and the
    category follows the one above it again. */
export function setCategorySplit(layout: Layout, id: string, split: CashSplit | null): Layout {
  const next = clone(layout);
  for (const items of Object.values(next.blocks)) {
    const hit = locate(items, id);
    if (!hit || hit.item.kind !== 'category') continue;
    if (split) hit.item.split = { settlement: split.settlement, deposit: split.deposit }; else delete hit.item.split;
    return next;
  }
  return layout;
}

/** An account line's own Settlement / Deposit parts (owner 2026-11-25: 我希望每个都可以自由调),
    which win over its group's; null clears them, and the line follows its group again. */
export function setAccountSplit(layout: Layout, block: string, key: string, split: CashSplit | null): Layout {
  const next = clone(layout);
  const hit = locate(next.blocks[block] ?? [], key);
  if (!hit || hit.item.kind !== 'account') return layout;
  if (split) hit.item.split = { settlement: split.settlement, deposit: split.deposit }; else delete hit.item.split;
  return next;
}

/** The editor's choice for a split: '' (as above / not split), all Settlement, all Deposit, or parts. */
export type SplitChoice = '' | 'settlement' | 'deposit' | 'parts';
export const splitChoice = (split: CashSplit | undefined): SplitChoice => {
  if (!split) return '';
  if (split.deposit === 0) return 'settlement';
  if (split.settlement === 0) return 'deposit';
  return 'parts';
};
/** A split in a word, for "As above (…)": Settlement, Deposit, its parts, or not split. */
export const splitWord = (split: CashSplit | undefined): string => {
  if (!split) return 'not split';
  const choice = splitChoice(split);
  if (choice === 'settlement') return 'Settlement';
  if (choice === 'deposit') return 'Deposit';
  return `${split.settlement} : ${split.deposit}`;
};
/** The parts a choice starts from — parts start at his workbook's third and two thirds. */
export const splitOfChoice = (choice: SplitChoice): CashSplit | null => {
  switch (choice) {
    case 'settlement': return { settlement: 1, deposit: 0 };
    case 'deposit': return { settlement: 0, deposit: 1 };
    case 'parts': return { settlement: 1, deposit: 2 };
    default: return null;
  }
};
/** A part as typed: a whole number 0–99; a blank or unreadable entry keeps the part it had. */
export const splitPart = (typed: string, had: number): number => {
  const n = Math.trunc(Number(typed));
  if (typed.trim() === '' || !Number.isFinite(n)) return had;
  return Math.min(SPLIT_MAX_PART, Math.max(0, n));
};

/** An account line's direction: In, Out, or Net (in − out). Its key changes
    with it — one account's In line and Out line are two lines. */
export function setAccountFlow(layout: Layout, block: string, key: string, flow: Flow): Layout {
  const next = clone(layout);
  const hit = locate(next.blocks[block] ?? [], key);
  if (!hit || hit.item.kind !== 'account') return layout;
  hit.item.flow = flow;
  return next;
}

/** A running subtotal at the end of the block's top level — everything above it, In less Out. */
export function addSubtotal(layout: Layout, block: string, label: string, id: string): Layout {
  const next = clone(layout);
  const items = next.blocks[block] ?? (next.blocks[block] = []);
  items.push({ kind: 'subtotal', id, label });
  return next;
}

/** A subtotal line goes; it held nothing. */
export function removeSubtotal(layout: Layout, id: string): Layout {
  const next = clone(layout);
  for (const items of Object.values(next.blocks)) {
    const at = items.findIndex((it) => it.kind === 'subtotal' && it.id === id);
    if (at >= 0) { items.splice(at, 1); return next; }
  }
  return layout;
}

/** A fresh subtotal id — the category scheme, its own prefix. */
export const newSubtotalId = (now = Date.now(), salt = Math.floor(Math.random() * 46_656)): string =>
  `sub:${now.toString(36)}${salt.toString(36).padStart(3, '0')}`;

/** Every category id of a tree — Fold all / Unfold all in the editor. */
export const categoryIds = (layout: Layout): string[] => {
  const out: string[] = [];
  const walk = (items: LayoutItem[]): void => {
    for (const it of items) if (it.kind === 'category') { out.push(it.id); walk(it.children); }
  };
  for (const items of Object.values(layout.blocks)) walk(items);
  return out;
};

/** A fresh category id — time-ordered, never a chart code's shape. */
export const newCategoryId = (now = Date.now(), salt = Math.floor(Math.random() * 46_656)): string =>
  `cat:${now.toString(36)}${salt.toString(36).padStart(3, '0')}`;
