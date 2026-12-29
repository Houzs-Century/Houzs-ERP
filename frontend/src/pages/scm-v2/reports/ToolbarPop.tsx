import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Info, SlidersHorizontal } from 'lucide-react';
import { useSmallViewport } from '../../../hooks/useSmallViewport';
import { placePopover } from '../../../lib/popoverPlacement';
import tokens from '../finance/finance-ui.module.css';
import shell from './ReportShell.module.css';
import s from './ToolbarPop.module.css';

/** A button of a report's toolbar and what it opens under itself (owner 2026-12-29: 「这里太密密麻麻了」). It stays open while
 *  what is in it is used; a press outside it, Escape, or `children`'s own `close` shuts it. A phone keeps the toolbar's tools
 *  behind Options, where what is in it stands in the line. */
export function ToolbarPop({ label, look, button, children }: { label: string; look: string; button: ReactNode; children: ReactNode | ((close: () => void) => ReactNode) }) {
  const small = useSmallViewport();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const down = (e: MouseEvent) => {
      const on = e.target as Node;
      if (!trigger.current?.contains(on) && !pop.current?.contains(on)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) { setAt(null); return undefined; }
    const place = () => {
      const under = trigger.current?.getBoundingClientRect();
      if (under && pop.current) setAt(placePopover(under, pop.current.offsetWidth, pop.current.offsetHeight, window.innerWidth, window.innerHeight));
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [open]);

  const placed = at !== null;
  useLayoutEffect(() => { if (placed) pop.current?.focus({ preventScroll: true }); }, [placed]);

  const inside = typeof children === 'function' ? children(() => setOpen(false)) : children;
  if (small) return <>{inside}</>;
  return (
    <>
      <button ref={trigger} type="button" className={`${look} ${open ? shell.btnOn : ''}`} aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={label} onClick={() => setOpen((x) => !x)}>
        {button}
      </button>
      {open && createPortal(
        <div ref={pop} className={`${tokens.root} ${s.pop}`} role="dialog" aria-label={label} tabIndex={-1} style={at ?? { left: 0, top: 0, visibility: 'hidden' }}>{inside}</div>,
        document.body,
      )}
    </>
  );
}

/** How the figures are shown, set once and left: the levels, the % beside, the codes … */
export function DisplayTools({ children }: { children: ReactNode }) {
  return (
    <ToolbarPop label="Display" look={shell.btn} button={<><SlidersHorizontal size={14} strokeWidth={1.75} aria-hidden />Display<ChevronDown size={13} strokeWidth={1.75} aria-hidden /></>}>
      {children}
    </ToolbarPop>
  );
}

/** What there is to know about the figures, a sentence or two each, behind an "i". */
export function AboutFigures({ says }: { says: readonly string[] }) {
  if (says.length === 0) return null;
  return (
    <ToolbarPop label="About these figures" look={s.about} button={<Info size={16} strokeWidth={1.75} aria-hidden />}>
      <ul className={s.says}>{says.map((x) => <li key={x}>{x}</li>)}</ul>
    </ToolbarPop>
  );
}
