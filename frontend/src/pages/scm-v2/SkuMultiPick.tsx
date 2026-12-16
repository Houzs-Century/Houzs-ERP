import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { measurePanel, type PanelPos } from '../../vendor/scm/components/SearchCombo';
import { mfgCategoryLabel } from '../../vendor/scm/lib/mfg-products-queries';
import { sortByText } from '../../vendor/scm/lib/sort-options';

export type SkuOption = { id: string | number; code: string; name: string; category?: string };

const MAX_HITS = 100;

/** PURE. The SKUs whose code or name holds every typed word. */
export function skuHits(skus: readonly SkuOption[], text: string): SkuOption[] {
  const tokens = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const sorted = sortByText([...skus]);
  if (!tokens.length) return sorted;
  return sorted.filter((s) => {
    const hay = `${s.code} ${s.name}`.toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

/** The SKU box of a stock adjustment line: type to filter, click one to pick it, or (when `multi`) tick several and add them as one line each (owner 2026-12-16). */
export function SkuMultiPick({
  value, skus, onType, onPickMany, className, ariaLabel, multi,
}: {
  value: string;
  skus: readonly SkuOption[];
  onType: (code: string) => void;
  onPickMany: (codes: string[]) => void;
  className: string;
  ariaLabel: string;
  multi: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [ticked, setTicked] = useState<string[]>([]);
  const [highlight, setHighlight] = useState(0);
  const [pos, setPos] = useState<PanelPos | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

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

  const exact = skus.some((s) => s.code === value);
  const all = useMemo(() => skuHits(skus, exact ? '' : value), [skus, value, exact]);
  const hits = all.slice(0, MAX_HITS);

  const close = () => { setOpen(false); setTicked([]); };
  const pickOne = (code: string) => { onType(code); close(); };
  const toggle = (code: string) => setTicked((t) => (t.includes(code) ? t.filter((c) => c !== code) : [...t, code]));
  const addTicked = () => { if (ticked.length) { onPickMany(ticked); close(); } };

  return (
    <div
      ref={wrapRef}
      style={{ position: 'relative' }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (!wrapRef.current?.contains(to) && !panelRef.current?.contains(to)) close();
      }}
    >
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-label={ariaLabel}
        autoComplete="off"
        value={value}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        onChange={(e) => { onType(e.target.value); setOpen(true); setHighlight(0); }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setHighlight((h) => Math.min(h + 1, hits.length - 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight((h) => Math.max(h - 1, 0)); }
          else if (e.key === 'Enter' && open) {
            e.preventDefault();
            if (ticked.length) addTicked();
            else if (hits[highlight]) pickOne(hits[highlight].code);
          }
          else if (e.key === 'Escape') close();
        }}
        placeholder="Type or pick a SKU code…"
        className={className}
        style={{ fontFamily: 'var(--font-mono)' }}
      />
      {open && pos && createPortal(
        <div
          ref={panelRef}
          role="listbox"
          aria-label={`${ariaLabel} options`}
          aria-multiselectable={multi}
          onMouseDown={(e) => { e.preventDefault(); }}
          style={{
            position: 'fixed', zIndex: 1000, left: pos.left, width: Math.max(pos.width, 360),
            ...(pos.up ? { bottom: window.innerHeight - pos.top + 2 } : { top: pos.bottom + 2 }),
            maxHeight: pos.maxH, display: 'flex', flexDirection: 'column',
            background: 'var(--c-paper, var(--hz-c-surface))', border: '1px solid var(--line, rgba(34,31,32,0.2))',
            borderRadius: 'var(--radius-md, 8px)', boxShadow: '0 8px 24px rgba(0,0,0,0.12)', fontSize: 'var(--fs-13)',
          }}
        >
          <div style={{ overflowY: 'auto', flex: 1 }}>
            {hits.length === 0 && <div style={{ padding: '8px 12px', color: 'var(--fg-muted)' }}>No SKU matches &ldquo;{value}&rdquo;</div>}
            {hits.map((s, i) => {
              const on = ticked.includes(s.code);
              return (
                <div
                  key={s.id}
                  role="option"
                  aria-selected={on}
                  onMouseEnter={() => setHighlight(i)}
                  onMouseDown={(e) => { e.preventDefault(); if (ticked.length) toggle(s.code); else pickOne(s.code); }}
                  title={ticked.length ? 'Tick or untick' : multi ? 'Pick this one; tick boxes to add several lines' : 'Pick this one'}
                  style={{
                    display: 'flex', alignItems: 'center', gap: 8, padding: '5px 10px', cursor: 'pointer',
                    background: i === highlight ? 'var(--c-cream, #f5f1ea)' : 'transparent',
                  }}
                >
                  {multi && <input
                    type="checkbox"
                    checked={on}
                    readOnly
                    tabIndex={-1}
                    aria-label={`Tick ${s.code}`}
                    onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); toggle(s.code); }}
                    style={{ width: 14, height: 14, margin: 0, flex: '0 0 14px', accentColor: 'var(--c-orange)' }}
                  />}
                  <span style={{ fontFamily: 'var(--font-mono)', fontWeight: s.code === value ? 600 : 400, whiteSpace: 'nowrap' }}>{s.code}</span>
                  <span style={{ color: 'var(--fg-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {s.name} · {mfgCategoryLabel(s.category)}
                  </span>
                </div>
              );
            })}
            {all.length > hits.length && (
              <div style={{ padding: '6px 12px', fontSize: 'var(--fs-11)', color: 'var(--fg-muted)' }}>
                Showing {hits.length} of {all.length}; type more to narrow.
              </div>
            )}
          </div>
          {ticked.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 10px', borderTop: '1px solid var(--line)' }}>
              <span style={{ flex: 1, fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' }}>{ticked.length} ticked</span>
              <button type="button" onClick={() => setTicked([])}
                style={{ background: 'none', border: 0, color: 'var(--fg-muted)', cursor: 'pointer', fontSize: 'var(--fs-12)' }}>
                Clear
              </button>
              <button type="button" onClick={addTicked}
                style={{ background: 'var(--c-orange)', color: 'var(--c-paper, #fff)', border: 0, borderRadius: 'var(--radius-sm, 4px)', padding: '4px 10px', cursor: 'pointer', fontSize: 'var(--fs-12)', fontWeight: 600 }}>
                Add {ticked.length} line{ticked.length === 1 ? '' : 's'}
              </button>
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
