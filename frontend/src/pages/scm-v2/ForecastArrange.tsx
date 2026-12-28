// ----------------------------------------------------------------------------
// ForecastArrange — the Forecast P&L's lines and groups dragged by their names to
// where they should stand in the P&L (owner 2026-12-28: 「我希望在这边就可以自己拖了，这样我就
// 不需要去layout托了」), in either view and on every department. Where a row would land
// is forecastDrop.ts, the save and Undo useForecastLayout.ts. While a row is held only
// the mark moves: the table, wide and full of boxes, is not drawn again until it is let
// go. What is carried is no text, so a box it is let go over never takes it as typed.
// ----------------------------------------------------------------------------

import { useEffect, useRef, type DragEvent as ReactDragEvent, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { Layout, LayoutMove } from '../../vendor/scm/lib/report-layout';
import { scrollWhileDragging } from './dragScroll';
import { heldRow, spotAt, type DropSpot, type LaidRow, type MovableRow } from './forecastDrop';
import type { ForecastLayout } from './useForecastLayout';
import s from './ForecastArrange.module.css';

const ROW = 'application/x-houzs-row';
const NAME_INSET = 16;
const STEP = 18;

export function DragRows({ laid, layout, open, onMove, children }: {
  laid: ReadonlyMap<string, LaidRow>;
  layout: Layout;
  open: (id: string, depth: number) => boolean;
  onMove: (move: LayoutMove, label: string) => void;
  children: ReactNode;
}) {
  const held = useRef<{ row: MovableRow; tr: HTMLElement; stop: AbortController } | null>(null);
  const spot = useRef<DropSpot | null>(null);
  const table = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);

  const show = (at: DropSpot | null, tr: HTMLElement | null) => {
    spot.current = at;
    const el = mark.current;
    if (!el) return;
    el.hidden = !at || !tr;
    if (!at || !tr) return;
    const row = tr.getBoundingClientRect();
    const box = table.current!.getBoundingClientRect();
    const left = Math.max(row.left, box.left) + (at.mark === 'on' ? 0 : NAME_INSET + at.depth * STEP);
    el.dataset.mark = at.mark;
    el.style.left = `${left}px`;
    el.style.width = `${Math.min(row.right, box.right) - left}px`;
    el.style.top = `${at.mark === 'below' ? row.bottom : row.top}px`;
    el.style.height = at.mark === 'on' ? `${row.height}px` : '';
  };
  const letGo = () => {
    held.current?.stop.abort();
    if (held.current) delete held.current.tr.dataset.held;
    held.current = null;
    show(null, null);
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
    held.current = { row, tr, stop };
    tr.dataset.held = '';
    document.addEventListener('dragover', (over) => {
      scrollWhileDragging(over, null);
      if (!table.current?.contains(over.target as Node)) show(null, null);
    }, { signal: stop.signal });
  };
  const onOver = (e: ReactDragEvent<HTMLElement>) => {
    if (!held.current) return;
    const tr = (e.target as Element).closest<HTMLElement>('tr[data-row]');
    const r = tr?.getBoundingClientRect();
    const at = tr && r ? spotAt(laid, layout, held.current.row, tr.dataset.row!, (e.clientY - r.top) / r.height, open) : null;
    show(at, tr);
    if (at) e.preventDefault();
  };
  const onDrop = (e: ReactDragEvent<HTMLElement>) => {
    const { current: from } = held;
    const { current: at } = spot;
    if (!from || !at) return;
    e.preventDefault();
    letGo();
    onMove({ block: from.row.block, item: from.row.item, to: at.to }, from.row.label);
  };
  return (
    <div ref={table} className={s.rows} onDragStart={onDragStart} onDragEnter={onOver} onDragOver={onOver} onDrop={onDrop} onDragEnd={letGo}>
      {children}
      <div ref={mark} className={s.mark} hidden aria-hidden />
    </div>
  );
}

/** What was moved last, saved, with Undo; it stays in sight however far down the table one is. */
export function MovedBar({ arrange }: { arrange: ForecastLayout }) {
  const { saving, last, undo, settle } = arrange;
  if (!saving && last === null) return null;
  return (
    <div className={s.moved} role="status">
      {saving ? <span>Saving the move…</span> : (
        <>
          <span><strong>{last}</strong> moved. Saved for every company and the Department P&amp;L.</span>
          <button type="button" className={s.undo} onClick={() => void undo()}>Undo</button>
          <button type="button" className={s.close} aria-label="Close" onClick={settle}><X size={14} strokeWidth={2} aria-hidden /></button>
        </>
      )}
    </div>
  );
}
