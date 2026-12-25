import { useMemo, useRef, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@2990s/design-system';
import {
  orderIssued, useRaiseProductRequestAmendment, type AmendLineInput, type ProductRequest,
} from '../../vendor/scm/lib/product-request-queries';
import { useMfgProducts } from '../../vendor/scm/lib/mfg-products-queries';
import { sortByText } from '../../vendor/scm/lib/sort-options';
import { Modal } from '../../vendor/scm/components/Modal';
import { NumberInput } from '../../vendor/scm/components/NumberInput';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';
import styles from './SalesOrderDetail.module.css';

type Draft = AmendLineInput & { rid: string };

const soft: React.CSSProperties = { fontSize: 'var(--fs-12)', color: 'var(--fg-muted)' };
const mono: React.CSSProperties = { fontFamily: 'var(--font-mono)' };
const th: React.CSSProperties = { fontSize: 10, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', textAlign: 'left', padding: '4px 6px', background: 'var(--hz-c-surface-dim)', borderBottom: '2px solid #d6d9d2' };
const td: React.CSSProperties = { padding: '4px 6px', borderBottom: '1px solid var(--line, #ece9e2)', verticalAlign: 'top' };
const cell: React.CSSProperties = { width: '100%', minWidth: 0, padding: '4px 6px', border: '1px solid var(--line)', borderRadius: 4, fontSize: 'var(--fs-12)' };

/** Ticket 2990-0080: change the lines of an approved request, or one with its order; the Purchaser approves it. */
export function ProductRequestAmendModal({ request, onClose }: { request: ProductRequest; onClose: () => void }) {
  const raise = useRaiseProductRequestAmendment();
  const notify = useNotify();
  const skus = useMfgProducts();
  const skuList = useMemo(() => sortByText(skus.data ?? []), [skus.data]);
  const [lines, setLines] = useState<Draft[]>(() => request.lines.map((l) => ({
    rid: l.id, id: l.id, itemCode: l.item_code, qty: l.qty, unitPriceSen: l.unit_price_sen, remarks: l.remarks,
  })));
  const [reason, setReason] = useState('');
  const setLine = (rid: string, patch: Partial<Draft>) => setLines((prev) => prev.map((l) => (l.rid === rid ? { ...l, ...patch } : l)));
  const newRows = useRef(0);
  const addLine = () => { newRows.current += 1; const rid = `new-${newRows.current}`; setLines((prev) => [...prev, { rid, id: null, itemCode: null, qty: 1, unitPriceSen: null, remarks: null }]); };
  const order = request.po ? `the Purchase Order ${request.po.poNumber}: a PO amendment is raised for the PO desk` : request.pco ? `the PC Order ${request.pco.pcNumber}` : null;

  const submit = async () => {
    const unknown = lines.find((l) => !l.id && !skuList.some((p) => p.code === (l.itemCode ?? '').trim()));
    if (unknown) { void notify({ title: 'Not yet complete', body: 'Pick a SKU from the list on every added line.', tone: 'error' }); return; }
    try {
      const res = await raise.mutateAsync({
        requestId: request.id,
        reason: reason.trim() || null,
        lines: lines.map(({ rid: _rid, ...l }) => ({ ...l, itemCode: l.itemCode?.trim() || null, remarks: l.remarks?.trim() || null })),
      });
      void notify({ title: `${res.amendment.amendment_no} sent`, body: 'The Purchaser approves or rejects it. Nothing changes until then.' });
      onClose();
    } catch { }
  };

  return (
    <Modal title={`Amend ${request.request_no}`} onClose={onClose} width="min(920px, 100%)" ariaLabel={`Amend ${request.request_no}`}
      actions={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button variant="primary" size="sm" onClick={() => void submit()} disabled={raise.isPending || lines.length === 0}>{raise.isPending ? 'Sending…' : 'Send amendment'}</Button>
        </>
      )}>
      <div style={soft}>
        Change a qty or a remark, remove a line, or add a SKU. On approval the request lines change{orderIssued(request) && order ? `, and so does ${order}` : ''}.
      </div>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 'var(--fs-12)' }} aria-label={`Amended lines of ${request.request_no}`}>
          <thead>
            <tr>
              <th style={th}>#</th>
              <th style={th}>SKU</th>
              <th style={{ ...th, textAlign: 'right' }}>Qty</th>
              <th style={th}>Remarks</th>
              <th style={th} />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const n = i + 1;
              return (
                <tr key={l.rid}>
                  <td style={{ ...td, ...soft }}>{n}</td>
                  <td style={{ ...td, ...mono }}>
                    {l.id
                      ? l.itemCode ?? '—'
                      : <input style={{ ...cell, ...mono }} list="pr-amend-skus" value={l.itemCode ?? ''} onChange={(e) => setLine(l.rid, { itemCode: e.target.value })} aria-label={`SKU line ${n}`} placeholder="Type or pick a SKU code…" />}
                  </td>
                  <td style={td}>
                    <NumberInput value={l.qty} sign="unsigned" decimal={false} onValueChange={(q) => setLine(l.rid, { qty: q ?? 0 })} aria-label={`Qty line ${n}`} style={{ ...cell, textAlign: 'right' }} />
                  </td>
                  <td style={td}>
                    <input style={cell} value={l.remarks ?? ''} onChange={(e) => setLine(l.rid, { remarks: e.target.value || null })} aria-label={`Remarks line ${n}`} maxLength={500} />
                  </td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    <button type="button" onClick={() => setLines((prev) => prev.filter((x) => x.rid !== l.rid))} aria-label={`Remove line ${n}`} title="Remove line"
                      style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'var(--fg-muted)', display: 'inline-flex' }} disabled={lines.length === 1}>
                      <Trash2 size={14} strokeWidth={1.75} />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <datalist id="pr-amend-skus">{skuList.map((p) => <option key={p.id} value={p.code}>{p.name}</option>)}</datalist>
      <div>
        <Button variant="secondary" size="sm" onClick={addLine}><Plus size={14} strokeWidth={1.75} /> Add SKU</Button>
      </div>
      <label className={styles.field}>
        <span className={styles.fieldLabel}>Reason</span>
        <textarea className={styles.fieldInput} value={reason} onChange={(e) => setReason(e.target.value)} aria-label="Reason for the amendment" rows={2} maxLength={2000} placeholder="e.g. the customer now wants 3 pieces" />
      </label>
    </Modal>
  );
}
