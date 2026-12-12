import { deliverPdf, safeName, type PdfAction } from './pdf-common';
import { loadSupplierDocData } from './supplier-doc-data';
import { PDF_COMPRESS } from '../../../../../shared/src/vendor/scm/lib/pdf-options';
import { drawPurchaseInvoiceInto, type PiHeader, type PiItem, type PiPdfSources } from '../../../../../shared/src/vendor/scm/lib/purchase-invoice-pdf-render';

const browserSources: PiPdfSources = {
  supplierDocData: (supplierId, items) => loadSupplierDocData(supplierId, items),
};

export function renderPurchaseInvoiceInto(
  doc: import('jspdf').jsPDF,
  autoTable: Parameters<typeof drawPurchaseInvoiceInto>[1],
  header: PiHeader,
  items: PiItem[],
): Promise<void> {
  return drawPurchaseInvoiceInto(doc, autoTable, browserSources, header, items);
}

export async function generatePurchaseInvoicePdf(
  header: PiHeader,
  items: PiItem[],
  opts?: { action?: PdfAction },
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: 'a4' });
  await renderPurchaseInvoiceInto(doc, autoTable, header, items);
  deliverPdf(doc, `${header.invoice_number}-${safeName(header.supplier?.name ?? 'supplier')}.pdf`, opts?.action);
}

export async function generateCombinedPurchaseInvoicePdf(
  docs: Array<{ header: PiHeader; items: PiItem[] }>,
  opts?: { fileName?: string; action?: PdfAction },
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: 'a4' });
  for (let i = 0; i < docs.length; i += 1) {
    if (i > 0) doc.addPage();
    await renderPurchaseInvoiceInto(doc, autoTable, docs[i]!.header, docs[i]!.items);
  }
  deliverPdf(doc, opts?.fileName ?? 'purchase-invoices.pdf', opts?.action);
}
