import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MoreVertical } from 'lucide-react';
import type { MenuItem } from '../../../components/RowActionsMenu';

const ROW_H = 30;
const MENU_W = 220;

/** PURE. Where the menu opens: below the button, or above it when the space below is too short (the last rows). */
export function menuPlacement(anchor: { top: number; bottom: number; right: number }, viewport: { width: number; height: number }, items: number): { top: number; right: number } {
  const h = items * ROW_H + 8;
  const below = anchor.bottom + 4;
  const top = below + h > viewport.height - 8 && anchor.top - h - 4 > 8 ? anchor.top - h - 4 : below;
  return { top, right: Math.max(8, viewport.width - anchor.right) };
}

/** The row "..." menu of the Dead & Extra Stock list, in a portal so the table's scroll box never clips it. */
export function DsRowMenu({ items, title }: { items: MenuItem[]; title: string }) {
  const btn = useRef<HTMLButtonElement | null>(null);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const place = () => { if (btn.current) setPos(menuPlacement(btn.current.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, items.length)); };
    place();
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      window.removeEventListener('keydown', close);
    };
  }, [open, items.length]);
  return (
    <>
      <button ref={btn} type="button" title={title} aria-label={title} aria-haspopup="menu" aria-expanded={open}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }}
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-transparent text-ink-muted hover:border-border hover:text-ink">
        <MoreVertical size={14} />
      </button>
      {open && pos && createPortal(
        <>
          <div onClick={(e) => { e.stopPropagation(); setOpen(false); }} style={{ position: 'fixed', inset: 0, zIndex: 60 }} />
          <div role="menu" style={{ position: 'fixed', top: pos.top, right: pos.right, width: MENU_W, zIndex: 61 }}
            className="overflow-hidden rounded-md border border-border bg-surface shadow-slab">
            {items.map((it) => {
              const Icon = it.icon;
              return (
                <button key={it.label} type="button" role="menuitem"
                  onClick={(e) => { e.stopPropagation(); setOpen(false); it.onClick(); }}
                  className={`flex w-full items-center gap-2 px-3 text-left text-[12px] ${it.danger ? 'text-err hover:bg-err/10' : 'hover:bg-accent-soft/30'}`}
                  style={{ height: ROW_H }}>
                  <Icon size={13} strokeWidth={1.8} />
                  <span className="truncate">{it.label}</span>
                </button>
              );
            })}
          </div>
        </>,
        document.body,
      )}
    </>
  );
}
