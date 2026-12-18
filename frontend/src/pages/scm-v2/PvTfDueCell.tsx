// ----------------------------------------------------------------------------
// PvTfDueCell — a payment's trade finance due date on its details (owner
// 2026-12-17: 用 Trade Finance 还 Supplier 的情况下，我需要做 Payment 的时候可以放
// Due Date，然后它也会 reflect 在我的 Daily Bank 那边), with the interest and fee
// the bank takes with the principal on that day, typed from its notice (owner
// 2026-12-18: 会有手续费和利息; his pick 照银行单打). Not money moved, so approval
// does not lock it: Finance sets, changes or clears it at any stage but
// cancelled (PATCH /payment-vouchers/:id/tf-due), and Daily Bank lists the
// repayment until a voucher repays it.
// ----------------------------------------------------------------------------

import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { Button } from '@2990s/design-system';
import { fmtDateOrDash, fmtSen } from '../../../../shared/src/vendor/shared/format';
import { DateField } from '../../vendor/scm/components/DateField';
import { MoneyInput } from '../../vendor/scm/components/MoneyInput';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { useSetPvTfDue } from '../../vendor/scm/lib/payment-voucher-queries';

const LABEL = { fontSize: 'var(--fs-11)', textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--fg-muted)', marginBottom: 2 } as const;
const NOTE = { fontSize: 'var(--fs-11)', color: 'var(--fg-muted)', marginTop: 4 } as const;
const MONEY = { width: 110, padding: '4px 6px', border: '1px solid var(--hz-c-border)', borderRadius: 4, font: 'inherit' } as const;

const typed = (sen: number | null): string => (sen === null ? '—' : fmtSen(sen));

type Saved = { tfDueDate: string | null; tfInterestSen: number | null; tfFeeSen: number | null };

export function PvTfDueCell({ pvId, dueDate, interestSen, feeSen, voucherDate, canChange }: {
  pvId: string;
  dueDate: string | null;
  interestSen: number | null;
  feeSen: number | null;
  voucherDate: string | null;
  canChange: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [draftInterest, setDraftInterest] = useState<number | null>(null);
  const [draftFee, setDraftFee] = useState<number | null>(null);
  const setTfDue = useSetPvTfDue();
  const notify = useNotify();

  const save = (next: Saved) => {
    setTfDue.mutate({ id: pvId, ...next }, {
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
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 6 }}>
          <span style={{ color: 'var(--fg-muted)' }}>Interest</span>
          <MoneyInput bare allowBlank valueSen={draftInterest} onCommit={setDraftInterest} aria-label="Trade finance interest" style={MONEY} disabled={setTfDue.isPending} />
          <span style={{ color: 'var(--fg-muted)' }}>Fee</span>
          <MoneyInput bare allowBlank valueSen={draftFee} onCommit={setDraftFee} aria-label="Trade finance fee" style={MONEY} disabled={setTfDue.isPending} />
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 6 }}>
          <Button variant="primary" size="sm" disabled={setTfDue.isPending || draft === ''}
            onClick={() => save({ tfDueDate: draft, tfInterestSen: draftInterest, tfFeeSen: draftFee })}>
            {setTfDue.isPending ? 'Saving...' : 'Save'}
          </Button>
          {dueDate && (
            <Button variant="ghost" size="sm" disabled={setTfDue.isPending} onClick={() => save({ tfDueDate: null, tfInterestSen: null, tfFeeSen: null })}>Clear</Button>
          )}
          <Button variant="ghost" size="sm" disabled={setTfDue.isPending} onClick={() => setEditing(false)}>Cancel</Button>
        </div>
        <div style={NOTE}>
          Only when this payment was made with trade finance. Interest and fee: what the bank takes with the principal on the due date, as on its notice; leave blank until known. Daily Bank lists the total to repay, and voucher makers are reminded on the day.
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
          <button type="button" onClick={() => { setDraft(dueDate ?? ''); setDraftInterest(interestSen); setDraftFee(feeSen); setEditing(true); }}
            title={dueDate ? 'Change or clear the trade finance due date, interest and fee' : 'Set the trade finance due date'}
            aria-label={dueDate ? 'Change the trade finance due date' : 'Set the trade finance due date'}
            style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--c-orange)', padding: 2, display: 'inline-flex' }}>
            <Pencil size={12} strokeWidth={1.75} />
          </button>
        )}
      </div>
      {dueDate && <div style={NOTE}>Interest {typed(interestSen)} · Fee {typed(feeSen)}</div>}
    </div>
  );
}
