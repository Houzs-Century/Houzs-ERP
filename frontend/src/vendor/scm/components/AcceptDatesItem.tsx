import { CalendarCheck } from 'lucide-react';
import type { AcceptDates } from '../lib/use-accept-suggested-dates';

/** The Actions-menu item that accepts the ticked rows' suggested dates. */
export function AcceptDatesItem({ accept, onPick }: { accept: AcceptDates; onPick: () => void }) {
  const disabled = accept.saving || accept.count === 0;
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={() => { onPick(); void accept.run(); }}
      title="Save each ticked order's suggested date as its Delivery Date. No message is sent."
      style={{ display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '8px 10px', background: 'transparent', border: 'none', borderRadius: 8, cursor: disabled ? 'default' : 'pointer', textAlign: 'left', fontSize: 'var(--fs-13, 13px)', fontWeight: 600, color: 'var(--ink, #221f20)', opacity: disabled ? 0.5 : 1 }}
      onMouseEnter={(e) => { if (!disabled) e.currentTarget.style.background = 'var(--bg, #f4f2ec)'; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
    >
      <CalendarCheck size={14} strokeWidth={1.75} /> {accept.saving ? 'Saving dates…' : `Accept suggested dates (${accept.count})`}
    </button>
  );
}
