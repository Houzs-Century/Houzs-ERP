import { useRef, useState } from 'react';
import { ChevronDown, ListChecks } from 'lucide-react';
import { Button } from '../../../components/Button';
import { AnchoredMenu } from '../../../components/AnchoredMenu';
import { UNTICK_ACTIONS, UNTICK_ACTION_LABEL, type UntickAfterPrefs } from '../lib/dp-untick-after';

/** Delivery Planning header button: which actions untick the rows they saved (owner 2026-12-01). */
export function UntickAfterMenu({ prefs, onChange }: {
  prefs: UntickAfterPrefs;
  onChange: (next: UntickAfterPrefs) => void;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div ref={anchorRef}>
      <Button
        variant="secondary"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Choose which actions untick the rows they saved"
        onClick={() => setOpen((v) => !v)}
      >
        <ListChecks size={16} strokeWidth={1.75} />
        Untick after
        <ChevronDown size={14} strokeWidth={1.75} />
      </Button>
      {open && (
        <AnchoredMenu
          anchorRef={anchorRef}
          onClose={() => setOpen(false)}
          menuStyle={{
            width: 270,
            background: 'var(--hz-c-surface)', border: '1px solid var(--line)', borderRadius: 'var(--radius-md, 10px)',
            boxShadow: '0 8px 28px rgba(34, 31, 32, 0.14)', padding: '10px 12px',
          }}
        >
          <div role="menu" aria-label="Untick after">
            <div style={{ fontSize: 'var(--fs-13, 13px)', fontWeight: 600, color: 'var(--ink, #221f20)' }}>Untick after</div>
            <div style={{ fontSize: 'var(--fs-12, 12px)', color: 'var(--c-muted, var(--hz-c-ink-muted))', marginBottom: 6 }}>
              Saved rows untick. Failed rows stay ticked.
            </div>
            {UNTICK_ACTIONS.map((action) => (
              <label
                key={action}
                role="menuitemcheckbox"
                aria-checked={prefs[action]}
                style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 0', fontSize: 'var(--fs-13, 13px)', color: 'var(--ink, #221f20)', cursor: 'pointer' }}
              >
                <input
                  type="checkbox"
                  checked={prefs[action]}
                  onChange={(e) => onChange({ ...prefs, [action]: e.target.checked })}
                />
                {UNTICK_ACTION_LABEL[action]}
              </label>
            ))}
            <div style={{ borderTop: '1px solid var(--line)', marginTop: 6, paddingTop: 6, fontSize: 'var(--fs-12, 12px)', color: 'var(--c-muted, var(--hz-c-ink-muted))' }}>
              Send, Sync to Connect and Transfer to DO always untick.
            </div>
          </div>
        </AnchoredMenu>
      )}
    </div>
  );
}
