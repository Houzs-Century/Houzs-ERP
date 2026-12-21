import type { CSSProperties, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { fmtQty } from '@2990s/shared';
import { usePrompt } from '../../vendor/scm/components/ConfirmDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { authedFetch } from '../../vendor/scm/lib/authed-fetch';
import {
  useAdjustmentStatusChange,
  type AdjustmentCancelPreview, type StockAdjustmentDoc,
} from '../../vendor/scm/lib/stock-queries';

const MAX_ROWS = 5;
const box: CSSProperties = { display: 'block', border: '1px solid var(--line)', borderRadius: 'var(--radius-md)', padding: 'var(--space-2) var(--space-3)', marginTop: 'var(--space-3)' };
const dangerBox: CSSProperties = { ...box, borderColor: 'rgba(178, 58, 58, 0.4)', background: 'rgba(178, 58, 58, 0.04)' };
const boxTitle: CSSProperties = { display: 'block', fontWeight: 700, fontSize: 'var(--fs-12, 12px)', marginBottom: 'var(--space-1)' };
const row: CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', fontSize: 'var(--fs-13)' };
const muted: CSSProperties = { color: 'var(--fg-muted, #6b6b6b)' };

const signed = (q: number) => `${q > 0 ? '+' : ''}${fmtQty(q)}`;

function Rows({ title, rows, style }: { title: string; rows: Array<{ key: string; label: string; value: string }>; style: CSSProperties }): ReactNode {
  const shown = rows.slice(0, MAX_ROWS);
  return (
    <span style={style}>
      <span style={boxTitle}>{title}</span>
      {shown.map((r) => (
        <span key={r.key} style={row}><span>{r.label}</span><span style={{ fontFamily: 'var(--font-mono)' }}>{r.value}</span></span>
      ))}
      {rows.length > shown.length && <span style={{ ...row, ...muted }}>{rows.length - shown.length} more {rows.length - shown.length === 1 ? 'line' : 'lines'}</span>}
    </span>
  );
}

function cancelBody(p: AdjustmentCancelPreview): ReactNode {
  const orders = [...new Set(p.soLosing.map((s) => s.soDocNo))];
  return (
    <>
      <span style={{ display: 'block' }}>Stock goes back to how it was before this adjustment. The adjustment stays on record as Cancelled and can be reopened later.</span>
      {p.moves.length > 0 && (
        <Rows
          title={`Stock change at ${p.warehouse}`}
          style={box}
          rows={p.moves.map((m, i) => ({ key: `${m.itemCode}-${m.batchNo ?? ''}-${i}`, label: `${m.itemCode}${m.batchNo ? ` · ${m.batchNo}` : ''}`, value: signed(m.qty) }))}
        />
      )}
      {orders.length > 0 && (
        <Rows
          title={`${orders.length} sales order${orders.length === 1 ? '' : 's'} lose stock they were holding`}
          style={dangerBox}
          rows={p.soLosing.map((s, i) => ({ key: `${s.soDocNo}-${s.itemCode}-${i}`, label: `${s.soDocNo} · ${s.itemCode}`, value: fmtQty(s.qty) }))}
        />
      )}
    </>
  );
}

function reopenBody(doc: StockAdjustmentDoc, warehouse: string): ReactNode {
  return (
    <>
      <span style={{ display: 'block' }}>The adjustment moves stock again, the same lines as before, and goes back to Confirmed. Stock is checked at {warehouse} now.</span>
      <Rows
        title={`Stock change at ${warehouse}`}
        style={box}
        rows={doc.lines.map((l) => ({ key: l.id, label: `${l.item_code}${l.batch_no ? ` · ${l.batch_no}` : ''}`, value: signed(l.qty) }))}
      />
    </>
  );
}

/** Cancel and Reopen of a stock adjustment (HC-0294): each asks for a reason, then calls the server. */
export function useAdjustmentCancelFlows(doc: StockAdjustmentDoc | undefined, warehouse: string) {
  const prompt = usePrompt();
  const notify = useNotify();
  const qc = useQueryClient();
  const cancel = useAdjustmentStatusChange('cancel');
  const reopen = useAdjustmentStatusChange('reopen');

  const failed = (title: string) => (err: unknown) => {
    void notify({ title, body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' });
  };

  const startCancel = async () => {
    if (!doc) return;
    let preview: AdjustmentCancelPreview;
    try {
      preview = await qc.fetchQuery({
        queryKey: ['inventory', 'adjustments', 'cancel-preview', doc.id],
        queryFn: () => authedFetch<AdjustmentCancelPreview>(`/inventory/adjustments/${doc.id}/cancel-preview`),
        staleTime: 0,
      });
    } catch (err) {
      failed('This adjustment can\'t be cancelled')(err);
      return;
    }
    if (preview.refusal) {
      void notify({ title: 'This adjustment can\'t be cancelled', body: `${preview.refusal} Nothing was changed.`, tone: 'error' });
      return;
    }
    const reason = await prompt({
      title: `Cancel ${doc.adjustment_no}?`,
      body: cancelBody(preview),
      input: { label: 'Reason (required)', placeholder: 'e.g. Keyed into the wrong warehouse', required: true },
      cancelLabel: 'Keep it',
      confirmLabel: 'Cancel',
      danger: true,
    });
    if (reason == null) return;
    cancel.mutate({ id: doc.id, reason }, { onError: failed('This adjustment can\'t be cancelled') });
  };

  const startReopen = async () => {
    if (!doc) return;
    const reason = await prompt({
      title: `Reopen ${doc.adjustment_no}?`,
      body: reopenBody(doc, warehouse),
      input: { label: 'Reason (required)', placeholder: 'e.g. Cancelled by mistake', required: true },
      cancelLabel: 'Keep cancelled',
      confirmLabel: 'Reopen',
    });
    if (reason == null) return;
    reopen.mutate({ id: doc.id, reason }, { onError: failed('This adjustment can\'t be reopened') });
  };

  return { startCancel, startReopen, pending: cancel.isPending || reopen.isPending };
}
