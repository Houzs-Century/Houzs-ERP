import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  useLoanerDocLines, useSetLoanerLink, useSoLineCandidates, useSoLoaners,
  type LoanerDocKind, type LoanerDocLine,
} from '../lib/loaner-queries';

const cardCls = 'rounded-lg border border-border bg-surface p-4 shadow-stone';
const titleCls = 'mb-3 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted';
const btnCls = 'inline-flex min-h-9 items-center rounded-md border border-border px-3 text-[12px] font-semibold text-primary hover:bg-primary-soft disabled:opacity-50';

/** Sales Order: the Consignment Notes / Orders lending goods to this customer while the order is open. Renders nothing when there are none. */
export function LoanerOutCard({ docNo }: { docNo: string | null }) {
  const q = useSoLoaners(docNo);
  const links = q.data?.links ?? [];
  if (links.length === 0) return null;
  return (
    <div className={cardCls} data-testid="loaner-out-card">
      <div className={titleCls}>Loaner out</div>
      <ul className="space-y-2 text-[12px]">
        {links.map((l) => (
          <li key={`${l.kind}|${l.lineId}`} className="flex flex-col gap-0.5">
            <span className="font-semibold text-ink">
              Loaner out:{' '}
              <Link to={l.kind === 'cn' ? `/scm/consignment-notes/${l.docId}` : `/scm/consignment-orders/${encodeURIComponent(l.docId)}`} className="text-primary">{l.docNo}</Link>
            </span>
            <span className="text-ink-secondary">{l.itemCode} x{l.qty}{l.soItemCode ? ` · for ${l.soItemCode}` : ''}{l.docStatus ? ` · ${l.docStatus}` : ''}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SoLinePicker({ kind, line, onPick, onCancel, busy }: {
  kind: LoanerDocKind; line: LoanerDocLine; onPick: (soItemId: string) => void; onCancel: () => void; busy: boolean;
}) {
  const [q, setQ] = useState('');
  const cands = useSoLineCandidates(kind, q.trim(), line.itemCode, true);
  const rows = cands.data?.candidates ?? [];
  return (
    <div className="mt-2 rounded-md border border-border bg-surface-2 p-3" data-testid="so-line-picker">
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Search SO no. or customer"
        aria-label="Search SO no. or customer"
        className="min-h-9 w-full rounded-md border border-border bg-surface px-2 text-[12px]"
      />
      {cands.error ? <p className="mt-2 text-[12px] text-err">Could not load Sales Order lines: {cands.error instanceof Error ? cands.error.message : 'Something went wrong.'}</p> : null}
      <ul className="mt-2 max-h-56 space-y-1 overflow-auto text-[12px]">
        {rows.length === 0 && !cands.isLoading && <li className="text-ink-muted">{q.trim() ? 'No Sales Order line matches.' : `No open order line for ${line.itemCode}. Search by SO no. or customer.`}</li>}
        {rows.map((r) => (
          <li key={r.soItemId} className="flex items-center justify-between gap-2">
            <span>
              <span className="font-semibold text-ink">{r.soDocNo}</span>
              <span className="text-ink-secondary"> · {r.itemCode} x{r.qty}{r.debtorName ? ` · ${r.debtorName}` : ''}</span>
            </span>
            <button type="button" className={btnCls} disabled={busy} onClick={() => onPick(r.soItemId)}>Link</button>
          </li>
        ))}
      </ul>
      <button type="button" className={`${btnCls} mt-2`} onClick={onCancel}>Cancel</button>
    </div>
  );
}

/** Consignment Note / Order: which Sales Order line each loaned line serves, with Link / Change / Unlink. */
export function LoanerLinksSection({ kind, docId, editable }: { kind: LoanerDocKind; docId: string | null; editable: boolean }) {
  const q = useLoanerDocLines(kind, docId);
  const set = useSetLoanerLink(kind, docId ?? '');
  const [picking, setPicking] = useState<string | null>(null);
  if (!docId) return null;
  if (q.error) return <p className="text-[12px] text-err">Could not load the Sales Order links: {q.error instanceof Error ? q.error.message : 'Something went wrong.'}</p>;
  const lines = q.data?.lines ?? [];
  if (lines.length === 0) return null;
  const save = (lineId: string, soItemId: string | null) => set.mutate({ lineId, soItemId }, { onSuccess: () => setPicking(null) });
  return (
    <div className={cardCls} data-testid="loaner-links-section">
      <div className={titleCls}>Loaner for Sales Order</div>
      <ul className="space-y-3 text-[12px]">
        {lines.map((l) => (
          <li key={l.lineId}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <span className="font-semibold text-ink">{l.itemCode} x{l.qty}</span>
                <span className="text-ink-secondary">
                  {' · '}
                  {l.soDocNo
                    ? <>Serves <Link to={`/scm/sales-orders/${encodeURIComponent(l.soDocNo)}`} className="font-semibold text-primary">{l.soDocNo}</Link>{l.soItemCode ? ` · ${l.soItemCode}` : ''}</>
                    : 'Not linked to a Sales Order'}
                </span>
              </span>
              {editable && picking !== l.lineId && (
                <span className="flex gap-2">
                  <button type="button" className={btnCls} disabled={set.isPending} onClick={() => setPicking(l.lineId)}>{l.soItemId ? 'Change' : 'Link SO line'}</button>
                  {l.soItemId && <button type="button" className={btnCls} disabled={set.isPending} onClick={() => save(l.lineId, null)}>Unlink</button>}
                </span>
              )}
            </div>
            {editable && picking === l.lineId && (
              <SoLinePicker kind={kind} line={l} busy={set.isPending} onCancel={() => setPicking(null)} onPick={(soItemId) => save(l.lineId, soItemId)} />
            )}
          </li>
        ))}
      </ul>
      {set.error ? <p className="mt-2 text-[12px] text-err">Sales Order link not saved: {set.error instanceof Error ? set.error.message : 'Something went wrong.'}</p> : null}
    </div>
  );
}
