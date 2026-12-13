import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { fmtDateOrDash } from '@2990s/shared';
import { convertToLink, transferToLabel } from '../../../lib/convertScope';
import { CONSIGNMENT_SOLD_STATUS_LABEL, assignedText, useConsignmentSource, useConvertSoldToPi, usePcDocSold, usePcReceiveAssigned } from '../lib/consignment-sold-queries';

/** Lines of a Delivery Order (or every DO of a Sales Order) that shipped supplier consignment stock, with the PC Receive each came from. Renders nothing when there are none. */
export function ConsignmentSourceCard({ kind, id }: { kind: 'do' | 'so'; id: string | null }) {
  const q = useConsignmentSource(kind, id);
  const lines = q.data?.lines ?? [];
  if (lines.length === 0) return null;
  return (
    <div className="rounded-lg border border-border bg-surface p-4 shadow-stone" data-testid="consignment-source-card">
      <div className="mb-3 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Supplier consignment stock</div>
      <ul className="space-y-2 text-[12px]">
        {lines.map((l) => (
          <li key={`${l.deliveryOrderId}|${l.itemCode}|${l.variantKey}|${l.receiveId ?? ''}`} className="flex flex-col gap-0.5">
            <span className="font-semibold text-ink">{l.itemCode} x{l.qtySold}</span>
            <span className="text-ink-secondary">
              {l.supplierName ?? 'Supplier'}
              {' · '}
              {l.receiveId && l.receiveNumber
                ? <Link to={`/scm/purchase-consignment-receives/${l.receiveId}`} className="font-semibold text-primary">{l.receiveNumber}</Link>
                : (l.pcOrderNo ?? 'PC Receive unknown')}
              {kind === 'so' && l.doNumber ? ` · ${l.doNumber}` : ''}
            </span>
            <span className="text-ink-muted">{CONSIGNMENT_SOLD_STATUS_LABEL[l.status]}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Phone view of a PC Order / PC Receive: per line received / sold / returned / still with us, and who each sold unit went to. */
export function ConsignmentSoldList({ kind, id }: { kind: 'order' | 'receive'; id: string | null }) {
  const q = usePcDocSold(kind, id);
  const assignedQ = usePcReceiveAssigned(kind === 'receive' ? id : null);
  const convert = useConvertSoldToPi();
  const navigate = useNavigate();
  const [created, setCreated] = useState<string | null>(null);
  if (q.error) return <p className="px-4 py-2 text-[12px] text-err">Could not load sold units: {q.error instanceof Error ? q.error.message : 'Something went wrong.'}</p>;
  const lines = q.data?.lines ?? [];
  const soldTo = q.data?.soldTo ?? [];
  if (lines.length === 0) return null;
  return (
    <div className="mx-3 my-3 rounded-lg border border-border bg-surface p-4" data-testid="consignment-sold-list">
      <div className="mb-2 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Sold / still with us</div>
      <ul className="space-y-1 text-[12px]">
        {lines.map((l) => (
          <li key={l.receiveItemId ?? l.pcOrderItemId ?? l.itemCode}>
            <span className="font-semibold text-ink">{l.itemCode}</span>
            <span className="text-ink-secondary"> · received {l.received} · sold {l.sold} · returned {l.returnedToSupplier} · with us {l.withUs}</span>
            {l.sold === 0 && l.receiveItemId && assignedText((assignedQ.data?.assigned ?? []).filter((a) => a.receiveItemId === l.receiveItemId)) && (
              <span className="block text-ink-secondary" data-testid="pcr-line-assigned">
                {assignedText((assignedQ.data?.assigned ?? []).filter((a) => a.receiveItemId === l.receiveItemId))}
              </span>
            )}
          </li>
        ))}
      </ul>
      {soldTo.length > 0 && (
        <>
          <div className="mb-2 mt-3 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted">Sold to</div>
          <ul className="space-y-2 text-[12px]">
            {soldTo.map((r) => (
              <li key={r.key} className="flex flex-col">
                <span className="font-semibold text-ink">{r.itemCode} x{r.qtySold} · {CONSIGNMENT_SOLD_STATUS_LABEL[r.status]}</span>
                <span className="text-ink-secondary">{[r.soDocNo, r.doNumber, r.shippedAt ? `sold ${fmtDateOrDash(r.shippedAt)}` : null, r.customerName, r.supplierInvoiceNo].filter(Boolean).join(' · ')}</span>
              </li>
            ))}
          </ul>
          {kind === 'order' && soldTo.some((r) => r.status === 'TO_BILL') && (
            <button type="button" className="btn-primary" style={{ width: '100%', marginTop: 10 }} disabled={convert.isPending}
              onClick={() => convert.mutate(soldTo.filter((r) => r.status === 'TO_BILL').map((r) => r.key), { onSuccess: (res) => setCreated(res.invoiceNumber) })}
              data-testid="convert-sold-to-pi-mobile">
              {convert.isPending ? 'Creating...' : 'Convert to Purchase Invoice'}
            </button>
          )}
          {created && <p className="mt-2 text-[12px] text-ink-secondary">Draft {created} created. Check the prices and post it under Purchase Invoices.</p>}
        </>
      )}
      {kind === 'receive' && id && lines.some((l) => (l.toBill ?? 0) > 0) && (
        <button type="button" className="btn-primary" style={{ width: '100%', marginTop: 10 }}
          onClick={() => navigate(convertToLink('pcrToPi', id))} data-testid="pcr-transfer-to-pi-mobile">
          {transferToLabel('pi')}
        </button>
      )}
    </div>
  );
}
