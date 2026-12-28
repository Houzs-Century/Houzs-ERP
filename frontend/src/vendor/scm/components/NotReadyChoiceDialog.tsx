import { useCallback, useState, type CSSProperties, type ReactNode } from 'react';
import { useEscapeLayer } from '../../../lib/escapeStack';
import type { ConvertPickLine, NotReadyChoice } from '../lib/convert-not-ready';

const backdrop: CSSProperties = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.28)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000, padding: 'var(--space-4)',
};
const card: CSSProperties = {
  background: 'var(--c-paper)', border: '1px solid var(--line-strong)', borderRadius: 'var(--radius-xl)',
  boxShadow: 'var(--shadow-3)', width: 'min(520px, 95vw)', maxHeight: '90vh', overflowY: 'auto', padding: 'var(--space-5)',
};
const title: CSSProperties = { fontFamily: 'var(--font-title)', fontWeight: 700, fontSize: 'var(--fs-18, 18px)', color: 'var(--c-ink)', margin: '0 0 var(--space-2)' };
const text: CSSProperties = { fontFamily: 'var(--font-sans)', fontSize: 'var(--fs-13)', color: 'var(--c-ink)', lineHeight: 1.5, margin: '0 0 var(--space-3)' };
const list: CSSProperties = { ...text, maxHeight: 260, overflowY: 'auto', border: '1px solid var(--line)', borderRadius: 'var(--radius-md)', padding: 'var(--space-2) var(--space-3)' };
const muted: CSSProperties = { color: 'var(--c-ink-2, var(--hz-dk-ink-muted, #666))' };
const actions: CSSProperties = { display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)', flexWrap: 'wrap', marginTop: 'var(--space-4)' };
const btn: CSSProperties = {
  fontFamily: 'var(--font-button)', fontSize: 'var(--fs-13)', fontWeight: 700,
  padding: 'var(--space-2) var(--space-4)', borderRadius: 'var(--radius-md)', cursor: 'pointer',
};
const ghost: CSSProperties = { ...btn, border: '1px solid var(--line)', background: 'var(--c-paper)', color: 'var(--c-ink)' };
const danger: CSSProperties = { ...btn, border: '1px solid var(--c-danger, #c0392b)', background: 'var(--c-paper)', color: 'var(--c-danger, var(--hz-dk-err, #c0392b))' };
const primary: CSSProperties = { ...btn, border: '1px solid var(--c-orange)', background: 'var(--c-orange)', color: '#fff' };

export type NotReadyChoiceDialogProps = {
  lines: ConvertPickLine[];
  onChoose: (choice: NotReadyChoice | null) => void;
};

/** One question for a whole Delivery Planning convert: leave the not-ready lines, or deliver them anyway (owner 2026-12-22). */
export const NotReadyChoiceDialog = ({ lines, onChoose }: NotReadyChoiceDialogProps) => {
  const cancel = () => onChoose(null);
  useEscapeLayer(cancel, true);
  const docs = new Set(lines.map((l) => l.docNo)).size;
  return (
    <div style={backdrop} onClick={cancel} role="presentation">
      <div style={card} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Items not ready">
        <h2 style={title}>Some items are not ready</h2>
        <p style={text}>
          {lines.length === 1 ? '1 line has' : `${lines.length} lines on ${docs === 1 ? '1 order' : `${docs} orders`} have`} no stock set aside yet
          (still waiting for goods, or the units on hand belong to earlier orders).
        </p>
        <div style={list}>
          {lines.map((l) => (
            <div key={l.soItemId} data-testid="not-ready-line">
              {l.itemCode} <span style={muted}>({l.docNo})</span>
            </div>
          ))}
        </div>
        <p style={text}>Ready items only: these lines stay on their Sales Order for a later Delivery Order.</p>
        <div style={actions}>
          <button type="button" style={ghost} onClick={cancel}>Cancel</button>
          <button type="button" style={danger} onClick={() => onChoose('all')}>Deliver all anyway</button>
          <button type="button" style={primary} onClick={() => onChoose('ready_only')} autoFocus>Ready items only</button>
        </div>
      </div>
    </div>
  );
};

/** `ask(lines)` resolves the choice, or null when the convert is stopped. */
export function useNotReadyChoice(): { ask: (lines: ConvertPickLine[]) => Promise<NotReadyChoice | null>; dialog: ReactNode } {
  const [state, setState] = useState<{ lines: ConvertPickLine[]; resolve: (c: NotReadyChoice | null) => void } | null>(null);
  const ask = useCallback((lines: ConvertPickLine[]) => new Promise<NotReadyChoice | null>((resolve) => {
    setState((prev) => { prev?.resolve(null); return { lines, resolve }; });
  }), []);
  const dialog = state
    ? <NotReadyChoiceDialog lines={state.lines} onChoose={(c) => { state.resolve(c); setState(null); }} />
    : null;
  return { ask, dialog };
}
