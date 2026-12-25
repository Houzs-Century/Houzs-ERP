import { deliverPdf, safeName, type PdfAction } from './pdf-common';
import { getBrandingCompanyCode } from '../../../lib/branding';
import { loadCustomerFabricMaps } from './supplier-doc-data';
import { encodeQr } from './pdf-qr';
import { blobToSquarePdfImage } from './pdf-item-photos-canvas';
import { fetchDoItemPhotoBlob } from './sales-order-queries';
import { PDF_COMPRESS } from '../../../../../shared/src/vendor/scm/lib/pdf-options';
import {
  DO_PAGE_FORMAT,
  drawDeliveryOrderInto,
  type DoHeader,
  type DoItem,
  type DoPdfSources,
  type DoRenderOpts,
} from '../../../../../shared/src/vendor/scm/lib/delivery-order-pdf-render';

export {
  baselineOf,
  doClosingNeedsNewPage,
  doScanQr,
  DO_MARGIN,
  DO_PAGE_FORMAT,
  DO_PAGE_H,
  DO_PAGE_W,
  DO_PHOTOS_PAGE_BOTTOM,
  drawDraftWatermark,
  drawFooterLine,
  drawSignatureClosing,
  font,
  FOOTER_RULE_Y,
  isDraftDo,
  pickingCell,
  rule,
  RULE_HEAVY,
  RULE_THIN,
  setInk,
  sourceCellValues,
  type DoHeader,
  type DoItem,
  type DoPdfSources,
} from '../../../../../shared/src/vendor/scm/lib/delivery-order-pdf-render';

const browserSources = (): DoPdfSources => ({
  scanOrigin: typeof window !== 'undefined' ? window.location.origin : null,
  encodeQr,
  companyCode: () => getBrandingCompanyCode(),
  customerFabricMaps: (items) => loadCustomerFabricMaps(items),
  linePhoto: (doId, itemId, key) => fetchDoItemPhotoBlob(doId, itemId, key),
  photoImage: blobToSquarePdfImage,
});

export function renderDeliveryOrderInto(
  doc: import('jspdf').jsPDF,
  autoTable: Parameters<typeof drawDeliveryOrderInto>[1],
  header: DoHeader,
  items: DoItem[],
  opts?: DoRenderOpts,
): Promise<void> {
  return drawDeliveryOrderInto(doc, autoTable, browserSources(), header, items, opts);
}

export async function generateDeliveryOrderPdf(
  header: DoHeader,
  items: DoItem[],
  opts?: { docTitle?: string; docNoLabel?: string; showPicking?: boolean; action?: PdfAction },
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: DO_PAGE_FORMAT });
  await renderDeliveryOrderInto(doc, autoTable, header, items, opts);
  deliverPdf(doc, `${header.do_number}-${safeName(header.debtor_name || 'customer')}.pdf`, opts?.action);
}

export async function generateCombinedDeliveryOrderPdf(
  docs: Array<{ header: DoHeader; items: DoItem[] }>,
  opts?: { fileName?: string; docTitle?: string; docNoLabel?: string; showPicking?: boolean; action?: PdfAction },
): Promise<void> {
  const { jsPDF } = await import('jspdf');
  const autoTable = (await import('jspdf-autotable')).default;
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: DO_PAGE_FORMAT });
  for (let i = 0; i < docs.length; i += 1) {
    if (i > 0) doc.addPage();
    await renderDeliveryOrderInto(doc, autoTable, docs[i]!.header, docs[i]!.items, opts);
  }
  deliverPdf(doc, opts?.fileName ?? 'delivery-orders.pdf', opts?.action);
}
