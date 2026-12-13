import { Link } from 'react-router-dom';
import { formatDate } from '../../../lib/utils';
import { useOnLoan } from '../lib/on-loan-queries';

const cardCls = 'rounded-lg border border-border bg-surface p-4 shadow-stone';
const titleCls = 'mb-3 font-mono text-[10px] font-semibold uppercase tracking-brand text-ink-muted';

/** The goods on loan in the hidden ON LOAN warehouse: one note's (`noteId`) or every note's (null). Desktop and phone share it. Renders nothing when the company has no ON LOAN warehouse or, for one note, nothing is on loan. */
export function OnLoanCard({ noteId }: { noteId: string | null }) {
  const q = useOnLoan(noteId);
  if (q.error) return <p className="text-[12px] text-err">Could not load the goods on loan: {q.error instanceof Error ? q.error.message : 'Something went wrong.'}</p>;
  if (!q.data?.enabled) return null;
  const rows = q.data.rows;
  if (noteId && rows.length === 0) return null;
  const total = rows.reduce((a, r) => a + r.qtyOnLoan, 0);
  return (
    <div className={cardCls} data-testid="on-loan-card">
      <div className={titleCls}>On loan ({total} {total === 1 ? 'unit' : 'units'})</div>
      {rows.length === 0 ? (
        <p className="text-[12px] text-ink-muted">Nothing is on loan right now.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[12px]">
            <thead className="text-[10px] uppercase tracking-brand text-ink-muted">
              <tr>
                {!noteId && <th className="py-1 pr-3 font-semibold">CN No.</th>}
                {!noteId && <th className="py-1 pr-3 font-semibold">Customer</th>}
                <th className="py-1 pr-3 font-semibold">Item</th>
                <th className="py-1 pr-3 font-semibold">Description</th>
                <th className="py-1 pr-3 text-right font-semibold">Qty on loan</th>
                <th className="py-1 pr-3 font-semibold">On loan since</th>
                <th className="py-1 font-semibold">Sales Order</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.noteId ?? ''}|${r.itemCode}|${r.variantKey}`} className="border-t border-border">
                  {!noteId && (
                    <td className="py-1.5 pr-3 font-semibold">
                      {r.noteId ? <Link to={`/scm/consignment-notes/${r.noteId}`} className="text-primary">{r.noteNo ?? 'Open'}</Link> : 'Unknown'}
                    </td>
                  )}
                  {!noteId && <td className="py-1.5 pr-3 text-ink">{r.debtorName ?? r.debtorCode ?? '-'}</td>}
                  <td className="py-1.5 pr-3 font-semibold text-ink">{r.itemCode}</td>
                  <td className="py-1.5 pr-3 text-ink-secondary">{r.description ?? '-'}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{r.qtyOnLoan}</td>
                  <td className="py-1.5 pr-3 text-ink-secondary">{r.since ? formatDate(r.since) : '-'}</td>
                  <td className="py-1.5 text-ink-secondary">{r.soDocNos.length ? r.soDocNos.join(', ') : 'Not linked'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
