import { deliverPdf, deliverPdfBlob, safeName, type PdfAction } from './pdf-common';
import { fetchPvPrintBundle } from './payment-voucher-queries';
import { PDF_COMPRESS } from '../../../../../shared/src/vendor/scm/lib/pdf-options';
import {
  drawPaymentVoucherInto,
  type AccountNamer,
  type PvPdfAllocation,
  type PvPdfHeader,
  type PvPdfLine,
} from '../../../../../shared/src/vendor/scm/lib/payment-voucher-pdf-render';

export {
  drawPaymentVoucherInto as renderPaymentVoucherInto,
  type AccountNamer,
  type PvPdfAllocation,
  type PvPdfHeader,
  type PvPdfLine,
} from '../../../../../shared/src/vendor/scm/lib/payment-voucher-pdf-render';

export function pdfBytesToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export async function generatePaymentVoucherPdf(
  header: PvPdfHeader,
  lines: PvPdfLine[],
  allocations: PvPdfAllocation[],
  accountName: AccountNamer,
  opts?: { action?: PdfAction; withFilesOf?: string | null },
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: 'a4' });
  await drawPaymentVoucherInto(doc, autoTable, header, lines, allocations, accountName);
  const fileName = `${header.pv_number}-${safeName(header.payee_name)}.pdf`;
  if (!opts?.withFilesOf) {
    deliverPdf(doc, fileName, opts?.action);
    return;
  }
  const blob = await fetchPvPrintBundle([
    { pvId: opts.withFilesOf, voucherBase64: pdfBytesToBase64(doc.output('arraybuffer') as ArrayBuffer) },
  ]);
  deliverPdfBlob(blob, fileName, opts.action);
}
