// ----------------------------------------------------------------------------
// ConvertOrderSearch — the "Another order" box of the three Convert pickers
// (owner 2026-12-08: 打的时候调出来选): the order panel's Move to a new order,
// the payment row's Convert from another SO, and the phone's field. Typing
// part of an order number, a customer's name or a phone drops down the orders
// that still have money to move; arrows move, Enter or a tap picks, Esc
// closes. Enter while no answer for the typed text is up still takes the
// typed number, as the Add button does. The list portals to the body and sits
// fixed off the box (SearchCombo's measurePanel) so no card can clip it; a
// pick lands on click, not on press, so a phone's tap cannot fall through to
// whatever lies under the list once it closes.
// ----------------------------------------------------------------------------

import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { measurePanel, type PanelPos } from './SearchCombo';
import {
  CONVERT_SEARCH_MIN, fmtRmPlain, useConvertSearch, type AddedConvertSources, type ConvertSource,
} from '../lib/so-money-queries';

const statusWord = (status: string | null): string | null =>
  status ? (status.charAt(0).toUpperCase() + status.slice(1).toLowerCase()).replace(/_/g, ' ') : null;

/** The box: `picker` holds its text and the orders added; `into` is the order the money goes to, never offered. */
export function ConvertOrderSearch({ picker, into, onPick, onEnter, ariaLabel, placeholder, className, style }: {
  picker: AddedConvertSources;
  into: string | null;
  onPick: (source: ConvertSource) => void;
  onEnter: () => void;
  ariaLabel: string;
  placeholder: string;
  className?: string;
  style?: CSSProperties;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const typed = picker.more.trim();
  const search = useConvertSearch(picker.more);
  const hits = useMemo(() => search.hits.filter((h) => h.docNo !== into), [search.hits, into]);
  const answered = search.settled === typed;
  const shown = open && typed.length >= CONVERT_SEARCH_MIN;

  const [pos, setPos] = useState<PanelPos | null>(null);
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!shown || !el) { setPos(null); return; }
    const update = () => { setPos(measurePanel(el)); };
    update();
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [shown]);
  useEffect(() => { setHighlight(0); }, [search.settled]);

  const choose = (src: ConvertSource) => {
    setOpen(false);
    onPick(picker.pick(src));
  };

  let status: { text: string; failed: boolean } | null = null;
  if (search.failed && answered) status = { text: `Search failed: ${search.failed}`, failed: true };
  else if (hits.length === 0) status = { text: answered ? `No order with money to move matches "${typed}".` : 'Searching...', failed: false };

  return (
    <>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={shown}
        aria-controls={listId}
        aria-autocomplete="list"
        autoComplete="off"
        className={className}
        style={style}
        placeholder={placeholder}
        value={picker.more}
        onFocus={() => { setOpen(true); }}
        onBlur={() => { setOpen(false); }}
        onChange={(e) => { picker.setMore(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHighlight((i) => Math.min(i + 1, Math.max(hits.length - 1, 0))); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight((i) => Math.max(i - 1, 0)); }
          else if (e.key === 'Escape') { setOpen(false); }
          else if (e.key === 'Enter') {
            e.preventDefault();
            const hit = shown && answered ? hits.at(highlight) : undefined;
            if (hit) choose(hit);
            else onEnter();
          }
        }}
      />
      {shown && pos && createPortal(
        <div
          id={listId}
          role="listbox"
          aria-label={`${ariaLabel}: orders with money to move`}
          onMouseDown={(e) => { e.preventDefault(); }}
          style={{
            position: 'fixed', zIndex: 3000, left: pos.left, width: pos.width,
            ...(pos.up ? { bottom: window.innerHeight - pos.top + 2 } : { top: pos.bottom + 2 }),
            maxHeight: pos.maxH, overflowY: 'auto',
            background: 'var(--c-paper, var(--hz-c-surface, #fff))', border: '1px solid var(--line, rgba(34,31,32,0.2))',
            borderRadius: 'var(--radius-md, 8px)', boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
            fontSize: 'var(--fs-13, 13px)', textAlign: 'left',
          }}
        >
          {status && (
            <div style={{ padding: '8px 12px', color: status.failed ? 'var(--c-danger, var(--hz-dk-err, #a33))' : 'var(--fg-muted, #777)' }}>{status.text}</div>
          )}
          {hits.map((h, i) => (
            <div
              key={h.docNo}
              role="option"
              aria-selected={i === highlight}
              onClick={() => { choose(h); }}
              onMouseEnter={() => { setHighlight(i); }}
              style={{ padding: '6px 12px', cursor: 'pointer', background: i === highlight ? 'var(--c-cream, #f5f1ea)' : 'transparent' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span style={{ fontFamily: 'var(--font-mono, monospace)' }}>{h.docNo}</span>
                <span style={{ whiteSpace: 'nowrap' }}>{fmtRmPlain(h.movableSen)} {h.keepSen > 0 ? 'can move' : 'left'}</span>
              </div>
              <div style={{ fontSize: 'var(--fs-11, 11px)', color: 'var(--fg-muted, #777)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {[h.customer, statusWord(h.status)].filter((x): x is string => Boolean(x)).join(' · ')}
              </div>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </>
  );
}
