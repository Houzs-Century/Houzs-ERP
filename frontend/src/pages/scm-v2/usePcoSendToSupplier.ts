import { useState } from 'react';
import { authedFetch } from '../../vendor/scm/lib/authed-fetch';
import { resolvePoRecipients, type SupplierEmails } from '../../vendor/shared/supplier-emails';
import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import type { warehouseDeliverTo } from '../../vendor/scm/lib/warehouse-deliver-to';
import { useNotify } from '../../vendor/scm/components/NotifyDialog';

export { SENDABLE_PO_STATUSES as PCO_SENDABLE_STATUSES } from '../../../../shared/src/vendor/scm/lib/po-status';

type PdfFn = typeof import('../../vendor/scm/lib/purchase-order-pdf').purchaseOrderPdfBase64;
type PdfHeader = Parameters<PdfFn>[0];
type PdfItem = Parameters<PdfFn>[1][number];
type PcoForEmail = PdfHeader & { id: string; status: string; supplier?: SupplierEmails | null };

/**
 * Email a PC Order to its supplier — the same path as a PO (recipients from the
 * supplier record, confirm, PDF attached, server re-checks and logs a SEND row
 * in History). PC Order lines carry no photos, so the PDF goes without them.
 */
export function usePcoSendToSupplier(
  po: PcoForEmail | null,
  pcNo: string,
  items: readonly PdfItem[],
  deliverTo: ReturnType<typeof warehouseDeliverTo>,
): { send: () => Promise<void>; sending: boolean } {
  const confirm = useConfirm();
  const notify = useNotify();
  const [sending, setSending] = useState(false);

  const send = async () => {
    if (!po || sending) return;
    const recipients = resolvePoRecipients(po.supplier);
    if (!recipients.ok) {
      void notify(recipients.error === 'no_supplier_email'
        ? { title: 'No supplier email', body: 'This supplier has no email address on file. Add one on the supplier record, then send.', tone: 'error' }
        : { title: 'Supplier email not valid', body: `The supplier's email address (${recipients.address}) is not a valid address. Fix it on the supplier record, then send again.`, tone: 'error' });
      return;
    }
    const recipientLine = recipients.cc.length ? `${recipients.to}, with a copy (Cc) to ${recipients.cc.join(', ')}` : recipients.to;
    const ok = await confirm({
      title: `Email PC Order ${pcNo} to the supplier?`,
      body: `It will be sent to ${recipientLine} with the PC Order attached as a PDF. Check the addresses are the right ones for this supplier.`,
      confirmLabel: 'Send to supplier',
    });
    if (!ok) return;
    setSending(true);
    try {
      const { purchaseOrderPdfBase64 } = await import('../../vendor/scm/lib/purchase-order-pdf');
      const pdfBase64 = await purchaseOrderPdfBase64(
        { ...po, po_number: pcNo, ...deliverTo },
        items.map((it) => ({ ...it, photo_urls: [] })),
        { docTitle: 'PURCHASE CONSIGNMENT ORDER' },
      );
      const res = await authedFetch<{ sent: boolean; to: string; result: { reason?: string } | null }>(
        `/purchase-consignment-orders/${po.id}/send-to-supplier`,
        { method: 'POST', body: JSON.stringify({ pdfBase64 }) },
      );
      if (res.sent) {
        void notify({ title: 'Sent to supplier', body: `PC Order emailed to ${res.to}.` });
      } else {
        void notify({ title: 'Not sent', body: res.result?.reason ?? 'The email channel may be off. Check email settings.', tone: 'error' });
      }
    } catch (e) {
      void notify({ title: 'Send failed', body: e instanceof Error ? e.message : 'Something went wrong.', tone: 'error' });
    } finally {
      setSending(false);
    }
  };

  return { send, sending };
}
