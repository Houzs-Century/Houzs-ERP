import { deliverPdf, safeName, type PdfAction } from './pdf-common';
import { loadCustomerFabricMaps } from './supplier-doc-data';
import { PDF_COMPRESS } from '../../../../../shared/src/vendor/scm/lib/pdf-options';
import { drawDeliveryReturnInto, type DrHeader, type DrItem, type DrOpts, type DrPdfSources } from '../../../../../shared/src/vendor/scm/lib/delivery-return-pdf-render';

const browserSources: DrPdfSources = {
  customerFabricMaps: (items) => loadCustomerFabricMaps(items),
};

export function renderDeliveryReturnInto(
  doc: import('jspdf').jsPDF,
  autoTable: Parameters<typeof drawDeliveryReturnInto>[1],
  header: DrHeader,
  items: DrItem[],
  opts?: DrOpts,
): Promise<void> {
  return drawDeliveryReturnInto(doc, autoTable, browserSources, header, items, opts);
}

export async function generateDeliveryReturnPdf(
  header: DrHeader,
  items: DrItem[],
  opts?: DrOpts & { action?: PdfAction },
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: 'a4' });
  await renderDeliveryReturnInto(doc, autoTable, header, items, opts);
  deliverPdf(doc, `${header.return_number}-${safeName(header.debtor_name)}.pdf`, opts?.action);
}

export async function generateCombinedDeliveryReturnPdf(
  docs: Array<{ header: DrHeader; items: DrItem[] }>,
  opts?: { fileName?: string; docTitle?: string; docNoLabel?: string; amountLabel?: string; totalLabel?: string; action?: PdfAction },
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: 'a4' });
  for (let i = 0; i < docs.length; i += 1) {
    if (i > 0) doc.addPage();
    await renderDeliveryReturnInto(doc, autoTable, docs[i]!.header, docs[i]!.items, opts);
  }
  deliverPdf(doc, opts?.fileName ?? 'delivery-returns.pdf', opts?.action);
}
