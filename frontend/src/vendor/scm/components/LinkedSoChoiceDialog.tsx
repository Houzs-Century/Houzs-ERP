// Owner 2026-12-03: a PO line whose spec now differs from its linked Sales
// Order line(s) asks, before it saves, whether the SO changes too. Three
// answers, so not ConfirmDialog: raise an SO amendment, keep, or stop the save.

import { useCallback, useState, type CSSProperties, type ReactNode } from 'react';
import { useEscapeLayer } from '../../../lib/escapeStack';
import {
  LINKED_SO_MISMATCH_WARNING,
  linkedSoCanUpdate,
  type LinkedSoDecision,
  type LinkedSoLine,
} from '../lib/linked-docs-change';

const backdrop: CSSProperties = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.28)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 3000, padding: 'var(--space-4)',
};
const card: CSSProperties = {
  background: 'var(--c-paper)', border: '1px solid var(--line-strong)', borderRadius: 'var(--radius-xl)',
  boxShadow: 'var(--shadow-3)', width: 'min(560px, 95vw)', maxHeight: '90vh', overflowY: 'auto', padding: 'var(--space-5)',
};
const title: CSSProperties = { fontFamily: 'var(--font-title)', fontWeight: 700, fontSize: 'var(--fs-18, 18px)', color: 'var(--c-ink)', margin: '0 0 var(--space-2)' };
const text: CSSProperties = { fontFamily: 'var(--font-sans)', fontSize: 'var(--fs-13)', color: 'var(--c-ink)', lineHeight: 1.5, margin: '0 0 var(--space-3)' };
const warn: CSSProperties = { ...text, color: 'var(--c-danger, var(--hz-dk-err, #c0392b))', fontWeight: 700 };
const item: CSSProperties = { ...text, border: '1px solid var(--line)', borderRadius: 'var(--radius-md)', padding: 'var(--space-2) var(--space-3)', margin: '0 0 var(--space-2)' };
const muted: CSSProperties = { color: 'var(--c-ink-2, var(--hz-dk-ink-muted, #666))' };
const actions: CSSProperties = { display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-2)', flexWrap: 'wrap', marginTop: 'var(--space-4)' };
const btn: CSSProperties = {
  fontFamily: 'var(--font-button)', fontSize: 'var(--fs-13)', fontWeight: 700,
  padding: 'var(--space-2) var(--space-4)', borderRadius: 'var(--radius-md)', cursor: 'pointer',
};
const ghost: CSSProperties = { ...btn, border: '1px solid var(--line)', background: 'var(--c-paper)', color: 'var(--c-ink)' };
const primary: CSSProperties = { ...btn, border: '1px solid var(--c-orange)', background: 'var(--c-orange)', color: '#fff' };

export type LinkedSoChoiceDialogProps = {
  lines: LinkedSoLine[];
  onChoose: (decision: LinkedSoDecision | null) => void;
};

export const LinkedSoChoiceDialog = ({ lines, onChoose }: LinkedSoChoiceDialogProps) => {
  const cancel = () => onChoose(null);
  useEscapeLayer(cancel, true);
  const canUpdate = linkedSoCanUpdate(lines);
  return (
    <div style={backdrop} onClick={cancel} role="presentation">
      <div style={card} onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Linked Sales Order">
        <h2 style={title}>Change the Sales Order too?</h2>
        <p style={text}>This purchase order line is linked to {lines.length === 1 ? 'a Sales Order line' : `${lines.length} Sales Order lines`} with a different specification.</p>
        {lines.map((l) => (
          <div key={l.soItemId} style={item} data-testid="linked-so-line">
            <div><strong>{l.soDocNo}</strong> - {l.itemCode}{l.description && l.description !== l.itemCode ? ` (${l.description})` : ''}</div>
            <div><span style={muted}>Sales Order now:</span> {l.soSpec}</div>
            <div><span style={muted}>Purchase order new:</span> {l.poSpec}</div>
            {!l.canUpdate && l.blockedReason && <div style={{ color: 'var(--c-danger, var(--hz-dk-err, #c0392b))' }}>Cannot amend: {l.blockedReason}</div>}
          </div>
        ))}
        {canUpdate && <p style={text}>An amendment goes through the normal Sales Order approval. The price is worked out again when it is approved.</p>}
        <p style={warn}>{LINKED_SO_MISMATCH_WARNING}</p>
        <div style={actions}>
          <button type="button" style={ghost} onClick={cancel}>Cancel save</button>
          <button type="button" style={ghost} onClick={() => onChoose('keep')}>Keep the SO as is</button>
          {canUpdate && (
            <button type="button" style={primary} onClick={() => onChoose('amend')} autoFocus>
              Raise an SO amendment for the SO {lines.length === 1 ? 'line' : 'lines'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

/** `ask(lines)` resolves the user's decision, or null when the save is stopped. */
export function useLinkedSoChoice(): { ask: (lines: LinkedSoLine[]) => Promise<LinkedSoDecision | null>; dialog: ReactNode } {
  const [state, setState] = useState<{ lines: LinkedSoLine[]; resolve: (d: LinkedSoDecision | null) => void } | null>(null);
  const ask = useCallback((lines: LinkedSoLine[]) => new Promise<LinkedSoDecision | null>((resolve) => {
    setState((prev) => { prev?.resolve(null); return { lines, resolve }; });
  }), []);
  const dialog = state
    ? <LinkedSoChoiceDialog lines={state.lines} onChoose={(d) => { state.resolve(d); setState(null); }} />
    : null;
  return { ask, dialog };
}
