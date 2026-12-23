// ----------------------------------------------------------------------------
// SearchCombo — a type-to-filter replacement for a long native <select>.
//
// Born 2026-09-02 from the owner typing into a 40-account dropdown: 我无法快速
// 打关键字眼搜索account. A native select cannot filter; this is an input that
// shows the chosen option's label, opens a listbox on focus, and narrows it as
// you type — every space-separated token must match somewhere in the label,
// case-insensitively, so "hong current" finds "331-0000 · Bank — Hong Leong
// Current".
//
// Contract with callers: value in / value out (never the label), '' = nothing
// chosen. Closing without picking RESTORES the chosen label — typing is how
// you search, never how you set a value, so a half-typed word can't leave the
// field lying about what is selected. Keyboard: ↑/↓ move, Enter picks, Esc
// closes.
// ----------------------------------------------------------------------------

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type ComboOption = { value: string; label: string; group?: string };

/* Where the list lives, opens, and how tall it may be.

   Round 1 (owner 2026-09-04: 为什么我能选的这么少 / 选account 时会无法看到
   下面的): the panel opened DOWN unconditionally at 280px — viewport math
   was added so it could flip up. Round 2, same day, 还是一样 — because the
   REAL clipper was never the viewport: the panel rendered absolute INSIDE
   the form card, and .card carries overflow:hidden for its rounded corners
   (SalesOrderDetail.module.css), so anything past the card's edge was cut,
   scrollbar included, whatever the viewport said. Eight "adver" matches
   existed; the card showed four.

   So the panel now PORTALS to document.body and positions FIXED off the
   input's live rect: no ancestor overflow, transform or stacking context
   can clip it. While open it re-measures on scroll (capture phase, so any
   scroller counts) and on resize; it flips UP when the space below can't
   fit the panel and above offers more, and caps its height to the side
   actually available — the whole list, its own scrollbar included, always
   on screen. */
const PANEL_MAX = 280;
const PANEL_MIN = 120;
const EDGE_GAP = 8;
/* Round 3 (owner 2026-09-05: 选择时要优化,你看现在挤在一起这样): the panel
   used to inherit the INPUT's width, so inside a tight table column (~180px)
   every account label wrapped to three lines. The panel now takes at least
   PANEL_MIN_W, shifting left when that would run off the viewport's right
   edge — the input anchors it, it no longer straitjackets it. */
const PANEL_MIN_W = 320;

export type PanelPos = { up: boolean; maxH: number; left: number; width: number; top: number; bottom: number };

export function measurePanel(input: HTMLElement): PanelPos {
  const r = input.getBoundingClientRect();
  const below = window.innerHeight - r.bottom - EDGE_GAP;
  const above = r.top - EDGE_GAP;
  const up = below < PANEL_MAX && above > below;
  const width = Math.min(Math.max(r.width, PANEL_MIN_W), window.innerWidth - EDGE_GAP * 2);
  return {
    up,
    maxH: Math.max(PANEL_MIN, Math.min(PANEL_MAX, up ? above : below)),
    left: Math.max(EDGE_GAP, Math.min(r.left, window.innerWidth - width - EDGE_GAP)),
    width,
    top: r.top,
    bottom: r.bottom,
  };
}

export function SearchCombo({
  options,
  value,
  onChange,
  className,
  fill = false,
  clearable = false,
  placeholder = '— type to search —',
  disabled,
  id,
  'aria-label': ariaLabel,
}: {
  options: ComboOption[];
  value: string;
  onChange: (value: string) => void;
  className?: string;
  /** Fill the column it sits in — an account's code and name need the room
      (the journal form, owner 2026-09-18: JE 显示 hide 掉名字了). */
  fill?: boolean;
  /** Delete on the chosen name picks '' at once; a box left empty picks '' too
      (dispatch crew cells, owner 2026-12-22: 直接按delete = none). */
  clearable?: boolean;
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
}) {
  const chosen = useMemo(() => options.find((o) => o.value === value) ?? null, [options, value]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const [highlight, setHighlight] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const [pos, setPos] = useState<PanelPos | null>(null);
  useLayoutEffect(() => {
    if (!open) { setPos(null); return; }
    const el = inputRef.current;
    if (!el) return;
    const update = () => { setPos(measurePanel(el)); };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [open]);

  const shown = query ?? chosen?.label ?? '';

  const hits = useMemo(() => {
    const q = (query ?? '').trim().toLowerCase();
    if (!q) return options;
    const tokens = q.split(/\s+/);
    return options.filter((o) => {
      const hay = o.label.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [options, query]);

  useEffect(() => { setHighlight(0); }, [query, open]);

  /* Round 4 (owner 2026-09-06: SUPPLIER 选的时候我希望可以按往下选): ↓ moved
     the highlight fine, but the panel never scrolled with it — past the
     seventh row the highlighted option was below the fold, so to the eye the
     key did nothing. The highlighted row now follows the key into view. */
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-hit="${highlight}"]`);
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
  }, [highlight, open]);

  /* Round 5 (owner 2026-12-07: 我选了account，我要改时我要delete 到完再选关键字):
     the name was selected only when the box GAINED focus. A click on a box
     that already had it (right after a pick, or a second click) left the
     caret where it landed and the list shut, so a typed word went into the
     middle of the old name and matched nothing. Now a press on a box that is
     not mid-search selects the whole name and opens the list, and a pick or
     Esc leaves the name selected: typing always starts a new search. It is
     the PRESS, default prevented: a select() on click is undone, because the
     browser puts the caret where a press inside a selection landed only
     after the click event has run. */
  const [reselect, setReselect] = useState(0);
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (reselect > 0 && el && document.activeElement === el) el.select();
  }, [reselect]);

  const close = (restore: boolean) => {
    setOpen(false);
    if (restore) { setQuery(null); setReselect((n) => n + 1); }
  };
  const pick = (v: string) => {
    onChange(v);
    setQuery(null);
    setOpen(false);
    setReselect((n) => n + 1);
  };

  const leave = () => {
    const leftEmpty = clearable && query === '' && document.activeElement !== inputRef.current;
    if (leftEmpty && value !== '') onChange('');
    close(true);
  };

  const rows = useMemo(() => {
    const out: Array<{ t: 'head'; label: string } | { t: 'opt'; o: ComboOption; i: number }> = [];
    let lastGroup: string | undefined;
    hits.forEach((o, i) => {
      if (o.group && o.group !== lastGroup) { out.push({ t: 'head', label: o.group }); lastGroup = o.group; }
      out.push({ t: 'opt', o, i });
    });
    return out;
  }, [hits]);

  return (
    <div
      ref={wrapRef}
      style={{ position: 'relative', ...(fill ? { display: 'block', width: '100%' } : {}) }}
      onBlur={(e) => {
        if (!wrapRef.current?.contains(e.relatedTarget as Node | null)) leave();
      }}
    >
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-label={ariaLabel}
        autoComplete="off"
        className={className}
        style={fill ? { width: '100%' } : undefined}
        title={chosen?.label}
        placeholder={placeholder}
        disabled={disabled}
        value={shown}
        onFocus={(e) => { setOpen(true); e.target.select(); }}
        onMouseDown={(e) => {
          if (e.button !== 0 || query !== null) return;
          e.preventDefault();
          e.currentTarget.focus();
          e.currentTarget.select();
          setOpen(true);
        }}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            if (!open) { setOpen(true); setHighlight(0); }
            else setHighlight((h) => Math.min(h + 1, hits.length - 1));
          }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight((h) => Math.max(h - 1, 0)); }
          else if (e.key === 'Enter') { if (open && hits[highlight]) { e.preventDefault(); pick(hits[highlight].value); } }
          else if (e.key === 'Escape') { close(true); }
          else if (e.key === 'Delete' && clearable && query === null) {
            const el = e.currentTarget;
            const wholeName = el.selectionStart === 0 && el.selectionEnd === el.value.length;
            if (!wholeName) return;
            e.preventDefault();
            if (value !== '') pick('');
          }
        }}
      />
      {open && !disabled && pos && createPortal(
        <div
          ref={listRef}
          role="listbox"
          onMouseDown={(e) => { e.preventDefault(); }}
          style={{
            position: 'fixed', zIndex: 1000, left: pos.left, width: pos.width,
            ...(pos.up
              ? { bottom: window.innerHeight - pos.top + 2 }
              : { top: pos.bottom + 2 }),
            maxHeight: pos.maxH, overflowY: 'auto',
            background: 'var(--c-paper, var(--hz-c-surface))', border: '1px solid var(--line, rgba(34,31,32,0.2))',
            borderRadius: 'var(--radius-md, 8px)', boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
            fontSize: 'var(--fs-13)',
          }}
        >
          {rows.length === 0 && (
            <div style={{ padding: '8px 12px', color: 'var(--fg-muted, #777)' }}>No account matches &ldquo;{query}&rdquo;</div>
          )}
          {rows.map((r) => r.t === 'head' ? (
            <div key={`h-${r.label}`} style={{ padding: '6px 12px 2px', fontSize: 'var(--fs-11)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--fg-muted, #777)' }}>
              {r.label}
            </div>
          ) : (
            <div
              key={r.o.value}
              role="option"
              data-hit={r.i}
              aria-selected={r.o.value === value}
              onMouseDown={(e) => { e.preventDefault(); pick(r.o.value); }}
              onMouseEnter={() => setHighlight(r.i)}
              title={r.o.label}
              style={{
                padding: '6px 12px', cursor: 'pointer',
                whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
                background: r.i === highlight ? 'var(--c-cream, #f5f1ea)' : 'transparent',
                fontWeight: r.o.value === value ? 600 : 400,
              }}
            >
              {r.o.label}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
