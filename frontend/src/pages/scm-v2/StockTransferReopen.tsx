import type { CSSProperties, ReactNode } from 'react';
import { fmtQty } from '@2990s/shared';
import { usePrompt } from '../../vendor/scm/components/PromptDialog';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import { variantKeyLabel } from '../../vendor/scm/lib/variant-key-label';
import { warehouseLabel } from '../../vendor/scm/lib/warehouse-label';
import {
  useReopenStockTransfer, transferReopenRefusal,
  type StockTransferDetail, type TransferReopenShortage,
} from '../../vendor/scm/lib/stock-queries';

const MAX_ROWS = 5;
const box: CSSProperties = { display: 'block', border: '1px solid var(--line)', borderRadius: 'var(--radius-md)', padding: 'var(--space-2) var(--space-3)', marginTop: 'var(--space-3)' };
const dangerBox: CSSProperties = { ...box, borderColor: 'rgba(178, 58, 58, 0.4)', background: 'rgba(178, 58, 58, 0.04)' };
const boxTitle: CSSProperties = { display: 'block', fontWeight: 700, fontSize: 'var(--fs-12, 12px)', marginBottom: 'var(--space-1)' };
const row: CSSProperties = { display: 'flex', justifyContent: 'space-between', gap: 'var(--space-3)', fontSize: 'var(--fs-13)' };
const muted: CSSProperties = { color: 'var(--fg-muted, #6b6b6b)' };

const itemLabel = (code: string, variant: string | null) => (variant ? `${code} · ${variantKeyLabel(variant, '')}` : code);

function Rows({ title, rows, style }: { title: string; rows: Array<{ key: string; label: string; value: string }>; style: CSSProperties }): ReactNode {
  const shown = rows.slice(0, MAX_ROWS);
  return (
    <span style={style}>
      <span style={boxTitle}>{title}</span>
      {shown.map((r) => (
        <span key={r.key} style={row}><span>{r.label}</span><span>{r.value}</span></span>
      ))}
      {rows.length > shown.length && <span style={{ ...row, ...muted }}>{rows.length - shown.length} more {rows.length - shown.length === 1 ? 'line' : 'lines'}</span>}
    </span>
  );
}

function refusedBody(warehouse: string, shortages: TransferReopenShortage[]): ReactNode {
  return (
    <>
      <span style={{ display: 'block' }}>{warehouse} no longer has enough to send. Nothing was changed.</span>
      <Rows
        title={`Send / now in ${warehouse}`}
        style={dangerBox}
        rows={shortages.map((s, i) => ({
          key: `${s.itemCode}-${s.variantKey}-${s.batchNo ?? ''}-${i}`,
          label: `${itemLabel(s.itemCode, s.variantKey || null)}${s.batchNo ? ` · ${s.batchNo}` : ''}`,
          value: `${fmtQty(s.requested)} / ${fmtQty(s.available)}`,
        }))}
      />
      <span style={{ display: 'block', marginTop: 'var(--space-3)' }}>Start a new transfer for the quantities that are there now.</span>
    </>
  );
}

/** The Reopen action of a cancelled stock transfer: asks for a reason, then moves the goods again. */
export function useReopenTransferFlow(detail: StockTransferDetail | undefined, onDone: () => void) {
  const prompt = usePrompt();
  const notify = useNotify();
  const reopen = useReopenStockTransfer();

  const start = async () => {
    if (!detail) return;
    const t = detail.transfer;
    const from = warehouseLabel(t.from_warehouse) ?? 'the sending warehouse';
    const to = warehouseLabel(t.to_warehouse) ?? 'the receiving warehouse';
    const reason = await prompt({
      title: `Reopen ${t.transfer_no}?`,
      body: (
        <>
          <span style={{ display: 'block' }}>The transfer moves the goods again, {from} to {to}, and goes back to Confirmed. Stock is checked at {from} now.</span>
          <Rows
            title={`${from} → ${to}`}
            style={box}
            rows={detail.lines.map((l) => ({ key: l.id, label: itemLabel(l.item_code, l.variant_key), value: fmtQty(l.qty) }))}
          />
          <span style={{ display: 'block', marginTop: 'var(--space-3)', fontWeight: 700 }}>Reason (required)</span>
        </>
      ),
      placeholder: 'e.g. Cancelled by mistake',
      multiline: true,
      cancelLabel: 'Keep cancelled',
      confirmLabel: 'Reopen',
      validate: (v) => (v.trim() ? null : 'Type why this transfer is being reopened.'),
    });
    if (reason == null) return;
    reopen.mutate({ id: t.id, reason: reason.trim() }, {
      onSuccess: (res) => {
        onDone();
        if (res.rackErrors?.length) {
          void notify({ title: 'Reopened, but the racks were not updated', body: res.rackErrors.join('\n'), tone: 'error' });
        }
      },
      onError: (err) => {
        const refused = transferReopenRefusal(err);
        void notify(refused
          ? { title: 'This transfer can\'t be reopened', body: refusedBody(refused.warehouse, refused.shortages), tone: 'error' }
          : { title: 'Reopen failed', body: err instanceof Error ? err.message : 'Something went wrong.', tone: 'error' });
      },
    });
  };

  return { start, pending: reopen.isPending };
}
