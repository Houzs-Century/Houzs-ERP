import { cloneElement, isValidElement, useCallback, useState, type DragEvent, type ReactElement, type ReactNode } from 'react';

export const columnOrderKey = (kind: string): string => `col-order-${kind}`;

/** PURE. A stored order is kept only when it is a permutation of 0..n-1 with the pinned columns still in place. */
export function sanitizeOrder(v: unknown, n: number, pinFirst: number, pinLast: number): number[] | null {
  if (!Array.isArray(v) || v.length !== n || !v.every((x) => Number.isInteger(x) && x >= 0 && x < n)) return null;
  if (new Set(v).size !== n) return null;
  for (let i = 0; i < pinFirst; i += 1) if (v[i] !== i) return null;
  for (let i = n - pinLast; i < n; i += 1) if (v[i] !== i) return null;
  return v as number[];
}

/** PURE. Move column `from` to the display slot of column `to`, never across a pinned column. */
export function moveColumn(order: readonly number[], from: number, to: number, pinFirst: number, pinLast: number): number[] {
  const n = order.length;
  const a = order.indexOf(from);
  const b = order.indexOf(to);
  if (a < 0 || b < 0 || a === b || a < pinFirst || b < pinFirst || a >= n - pinLast || b >= n - pinLast) return [...order];
  const next = [...order];
  next.splice(a, 1);
  next.splice(b, 0, from);
  return next;
}

/** A line table's column order, dragged by its headers and kept per browser until Reset (owner 2026-12-16). */
export function useColumnOrder(kind: string, n: number, pinFirst: number, pinLast: number) {
  const identity = Array.from({ length: n }, (_, i) => i);
  const [stored, setStored] = useState<number[] | null>(() => {
    try { return sanitizeOrder(JSON.parse(window.localStorage.getItem(columnOrderKey(kind)) ?? 'null'), n, pinFirst, pinLast); } catch { return null; }
  });
  const order = stored ?? identity;
  const [dragging, setDragging] = useState<number | null>(null);

  const save = useCallback((next: number[] | null) => {
    const changed = next && next.some((x, i) => x !== i) ? next : null;
    setStored(changed);
    try {
      if (changed) window.localStorage.setItem(columnOrderKey(kind), JSON.stringify(changed));
      else window.localStorage.removeItem(columnOrderKey(kind));
    } catch { }
  }, [kind]);

  const movable = (i: number) => order.indexOf(i) >= pinFirst && order.indexOf(i) < n - pinLast;

  return {
    order,
    custom: stored != null,
    reset: () => save(null),
    head: (i: number) => (movable(i) ? {
      draggable: true,
      title: 'Drag to move this column',
      'data-col-dragging': dragging === i ? '' : undefined,
      onDragStart: (e: DragEvent<HTMLElement>) => { setDragging(i); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); },
      onDragOver: (e: DragEvent<HTMLElement>) => { if (dragging !== null) e.preventDefault(); },
      onDrop: (e: DragEvent<HTMLElement>) => { e.preventDefault(); if (dragging !== null) save(moveColumn(order, dragging, i, pinFirst, pinLast)); setDragging(null); },
      onDragEnd: () => setDragging(null),
    } : {}),
    cells: (cells: readonly ReactNode[]): ReactNode[] => order.map((i) => {
      const c = cells[i];
      return isValidElement(c) ? cloneElement(c as ReactElement<Record<string, unknown>>, { key: i, 'data-cw-i': i }) : c;
    }),
  };
}

export type ColumnOrder = ReturnType<typeof useColumnOrder>;
