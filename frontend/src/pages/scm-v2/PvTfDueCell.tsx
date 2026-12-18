// ----------------------------------------------------------------------------
// PvTfDueCell — a payment's trade finance due date on its details (owner
// 2026-12-17: 用 Trade Finance 还 Supplier 的情况下，我需要做 Payment 的时候可以放
// Due Date，然后它也会 reflect 在我的 Daily Bank 那边). Not money, so approval
// does not lock it: Finance sets, changes or clears it at any stage but
// cancelled (PATCH /payment-vouchers/:id/tf-due), and Daily Bank lists the
// repayment until a voucher repays it.
// ----------------------------------------------------------------------------

import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { fmtDateOrDash } from '../../../../shared/src/vendor/shared/format';
import { DateField } from '../../vendor/scm/components/DateField';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { useSetPvTfDue } from '../../vendor/scm/lib/payment-voucher-queries';

const LABEL = { fontSize: 'var(--fs-11)', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--fg-muted)', marginBottom: 2 } as const;

export function PvTfDueCell({ pvId, dueDate, voucherDate, canChange }: {
  pvId: string;
  dueDate: string | null;
  voucherDate: string | null;
  canChange: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const setTfDue = useSetPvTfDue();
  const notify = useNotify();

  const save = (tfDueDate: string | null) => {
    setTfDue.mutate({ id: pvId, tfDueDate }, {
      onSuccess: () => setEditing(false),
      onError: (err) => notify({ title: 'Trade finance due date not saved', body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' }),
    });
  };

  if (editing) {
    return (
      <div>
        <div style={LABEL}>Trade finance due date</div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <DateField value={draft} onChange={(iso) => setDraft(iso)} min={voucherDate ?? undefined} aria-label="Trade finance due date" disabled={setTfDue.isPending} />
          <Button variant="primary" size="sm" disabled={setTfDue.isPending || draft === ''} onClick={() => save(draft)}>
            {setTfDue.isPending ? 'Saving...' : 'Save'}
          </Button>
          {dueDate && (
            <Button variant="ghost" size="sm" disabled={setTfDue.isPending} onClick={() => save(null)}>Clear</Button>
          )}
          <Button variant="ghost" size="sm" disabled={setTfDue.isPending} onClick={() => setEditing(false)}>Cancel</Button>
        </div>
        <div style={{ fontSize: 'var(--fs-11)', color: 'var(--fg-muted)', marginTop: 4 }}>
          Only when this payment was made with trade finance. Daily Bank lists the repayment, and voucher makers are reminded on the day.
        </div>
      </div>
    );
  }
  return (
    <div>
      <div style={LABEL}>Trade finance due date</div>
      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <span style={{ color: dueDate ? 'var(--fg)' : 'var(--fg-muted)' }}>{dueDate ? fmtDateOrDash(dueDate) : '—'}</span>
        {canChange && (
          <button type="button" onClick={() => { setDraft(dueDate ?? ''); setEditing(true); }}
            title={dueDate ? 'Change or clear the trade finance due date' : 'Set the trade finance due date'}
            aria-label={dueDate ? 'Change the trade finance due date' : 'Set the trade finance due date'}
            style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--c-orange)', padding: 2, display: 'inline-flex' }}>
            <Pencil size={12} strokeWidth={1.75} />
          </button>
        )}
      </div>
    </div>
  );
}
