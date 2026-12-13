import { useLoanerDocLines } from '../lib/loaner-queries';
import { canTransferToSo, linkedSoDocNos, TRANSFER_TO_SO_LABEL, type LoanerSourceKind } from '../../../lib/consignmentToSo';

const linkCls = 'font-mono text-[12px] font-semibold text-primary hover:underline';
const btnCls = 'inline-flex min-h-9 items-center rounded-md border border-border px-3 text-[12px] font-semibold text-primary hover:bg-primary-soft';

/**
 * Consignment Note / Order: the Sales Order its lines already serve, or the
 * Transfer to Sales Order button while none does. One rule for the detail page,
 * the drawer and the phone.
 */
export function ConsignmentSoAction({ kind, docKey, status, onTransfer, onOpenSo }: {
  kind: LoanerSourceKind;
  docKey: string | null;
  status: string | null;
  onTransfer: () => void;
  onOpenSo: (soDocNo: string) => void;
}) {
  const q = useLoanerDocLines(kind, docKey);
  if (!docKey || q.isLoading) return null;
  if (q.error) return <span className="text-[12px] text-err">Could not load the Sales Order link: {q.error instanceof Error ? q.error.message : 'Something went wrong.'}</span>;
  const linked = linkedSoDocNos(q.data?.lines ?? []);
  if (linked.length > 0) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5 text-[12px] text-ink-secondary" data-testid="consignment-linked-so">
        Sales Order:
        {linked.map((no) => (
          <button key={no} type="button" className={linkCls} onClick={() => onOpenSo(no)}>{no}</button>
        ))}
      </span>
    );
  }
  if (!canTransferToSo(status)) return null;
  return <button type="button" className={btnCls} onClick={onTransfer} data-testid="consignment-transfer-to-so">{TRANSFER_TO_SO_LABEL}</button>;
}
