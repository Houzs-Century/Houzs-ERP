// ----------------------------------------------------------------------------
// DragRows — a Finance report's lines and groups dragged by their names to where they
// should stand (owner 2026-12-28: 「我希望在这边就可以自己拖了，这样我就不需要去layout托了」, then
// 「我希望houzs的报表特别是cash flow， pnl都要能拖」). Where a row would land is
// layoutDrop.ts, what is held until it is saved heldMoves.ts. While a row is dragged only the
// mark moves: the table, wide and maybe full of boxes, is not drawn again until it is let go.
// What is carried is no text, so a box it is let go over never takes it as typed.
// ----------------------------------------------------------------------------

import { useEffect, useRef, type DragEvent as ReactDragEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { Layout } from '../../../vendor/scm/lib/report-layout';
import { scrollWhileDragging } from '../dragScroll';
import { heldRow, spotAt, type DropSpot, type LaidRow, type MovableRow } from './layoutDrop';
import type { TableDrag } from './useLayoutMoves';
import s from './DragRows.module.css';

const ROW = 'application/x-houzs-row';
/** A table with nothing to drag. */
export const NOT_LAID: ReadonlyMap<string, LaidRow> = new Map();
const NO_LAYOUT: Layout = { version: 1, blocks: {} };

type Box = { top: number; bottom: number };

/** The table inside, its rows dragged by the name cells that say they can be, and what was moved with its Save, in sight
 *  however far down the table one is. An account printed as several rows is one place: before the first of them, or behind the
 *  last. `drag`: null where nothing is dragged. `nameAt`: how far from a row's edge a name of this depth begins, for the mark
 *  to say how deep the row would stand. */
export function DragRows({ drag, laid, open, nameAt, children }: {
  drag: TableDrag | null;
  laid: ReadonlyMap<string, LaidRow>;
  open: (id: string, depth: number) => boolean;
  nameAt: (depth: number) => number;
  children: ReactNode;
}) {
  const layout = drag?.moves.layout ?? NO_LAYOUT;
  const held = useRef<{ row: MovableRow; trs: HTMLElement[]; stop: AbortController } | null>(null);
  const spot = useRef<DropSpot | null>(null);
  const table = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);

  const rowsShown = (ids: readonly string[]): HTMLElement[] =>
    [...table.current!.querySelectorAll<HTMLElement>('tr[data-row]')].filter((tr) => ids.includes(tr.dataset.row!));
  const boxOf = (tr: HTMLElement): Box => {
    const own = tr.getBoundingClientRect();
    const all = laid.get(tr.dataset.row!)?.rows ?? [];
    if (all.length < 2) return own;
    const boxes = rowsShown(all).map((x) => x.getBoundingClientRect());
    return { top: Math.min(...boxes.map((b) => b.top)), bottom: Math.max(...boxes.map((b) => b.bottom)) };
  };

  const show = (at: DropSpot | null, tr: HTMLElement | null, on: Box) => {
    spot.current = at;
    const el = mark.current;
    if (!el) return;
    el.hidden = !at || !tr;
    if (!at || !tr) return;
    const row = tr.getBoundingClientRect();
    const box = table.current!.getBoundingClientRect();
    const left = Math.max(row.left, box.left) + (at.mark === 'on' ? 0 : nameAt(at.depth));
    el.dataset.mark = at.mark;
    el.style.left = `${left}px`;
    el.style.width = `${Math.min(row.right, box.right) - left}px`;
    el.style.top = `${at.mark === 'below' ? on.bottom : on.top}px`;
    el.style.height = at.mark === 'on' ? `${on.bottom - on.top}px` : '';
  };
  const hide = () => show(null, null, { top: 0, bottom: 0 });
  const letGo = () => {
    held.current?.stop.abort();
    for (const tr of held.current?.trs ?? []) delete tr.dataset.held;
    held.current = null;
    hide();
  };
  useEffect(() => () => held.current?.stop.abort(), []);

  const onDragStart = (e: ReactDragEvent<HTMLElement>) => {
    const cell = e.target;
    const tr = cell instanceof HTMLTableCellElement && cell.draggable ? cell.closest<HTMLElement>('tr[data-row]') : null;
    const row = heldRow(laid, tr?.dataset.row);
    if (!tr || !row) return;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData(ROW, tr.dataset.row!);
    const stop = new AbortController();
    held.current = { row, trs: rowsShown(row.rows), stop };
    for (const x of held.current.trs) x.dataset.held = '';
    document.addEventListener('dragover', (over) => {
      scrollWhileDragging(over, table.current);
      if (!table.current?.contains(over.target as Node)) hide();
    }, { signal: stop.signal, capture: true });
  };
  const placeOver = (row: MovableRow, tr: HTMLElement, y: number): { at: DropSpot | null; on: Box } => {
    const on = boxOf(tr);
    const at = drag && spotAt(drag.report, laid, layout, row, tr.dataset.row!, (y - on.top) / (on.bottom - on.top), open);
    const edge = at?.mark === 'below' ? on.bottom : on.top;
    const several = (laid.get(tr.dataset.row!)?.rows.length ?? 1) > 1;
    return { at: several && (edge < 0 || edge > window.innerHeight) ? null : at, on };
  };
  const onOver = (e: ReactDragEvent<HTMLElement>) => {
    if (!held.current) return;
    const tr = (e.target as Element).closest<HTMLElement>('tr[data-row]');
    if (!tr) { hide(); return; }
    const { at, on } = placeOver(held.current.row, tr, e.clientY);
    show(at, tr, on);
    if (at) e.preventDefault();
  };
  const onDrop = (e: ReactDragEvent<HTMLElement>) => {
    const { current: from } = held;
    const { current: at } = spot;
    if (!from || !at) return;
    e.preventDefault();
    letGo();
    drag?.moves.move({ block: at.block, item: from.row.item, to: at.to }, from.row.label);
  };
  return (
    <div ref={table} className={s.rows} onDragStart={onDragStart} onDragEnter={onOver} onDragOver={onOver} onDrop={onDrop} onDragEnd={letGo}>
      {children}
      <div ref={mark} className={s.mark} hidden aria-hidden />
      {drag && <MovedBar drag={drag} />}
    </div>
  );
}

function MovedBar({ drag: { moves: { count, last, saving, saved, undo, save, drop, close }, shownBy } }: { drag: TableDrag }) {
  if (saving) return <div className={s.moved} role="status"><span>Saving where the rows stand…</span></div>;
  if (count > 0) {
    return (
      <div className={s.moved} role="status">
        {count === 1 ? <span><strong>{last}</strong> moved, not saved yet.</span> : <span>{count} moves not saved yet, the last <strong>{last}</strong>.</span>}
        <button type="button" className={s.save} onClick={() => void save()}>Save</button>
        {count > 1 && <button type="button" className={s.quiet} onClick={undo}>Undo the last</button>}
        <button type="button" className={s.quiet} onClick={drop}>Don&rsquo;t save</button>
      </div>
    );
  }
  if (!saved) return null;
  return (
    <div className={s.moved} role="status">
      <span>Saved for every company{shownBy ? ` and ${shownBy}` : ''}.</span>
      <button type="button" className={s.close} aria-label="Close" onClick={close}><X size={14} strokeWidth={2} aria-hidden /></button>
    </div>
  );
}
