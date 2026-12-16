// ----------------------------------------------------------------------------
// DS sticker (owner 2026-12-15): one 100 x 150 mm page per piece, laid out like
// the Hookka FG packing sticker. Company name on top, the DS number as large as
// fits, then model, name, category, colour and the size fields of the piece,
// warehouse, rack and date, and a QR of the DS page's full URL. The old PO
// number is deliberately not printed.
// ----------------------------------------------------------------------------
import { deliverPdf, ensurePdfCjkFont, type PdfAction } from './pdf-common';
import { drawQrIntoPdf } from './pdf-qr';
import { variantRowsFor } from './ds-variant-rows';
import { PDF_COMPRESS } from '../../../../../shared/src/vendor/scm/lib/pdf-options';

export type DsSticker = {
  dsNo: string; companyName: string; itemCode: string; productName: string | null; category: string | null;
  variantKey: string; warehouseCode: string | null; rackLabel: string | null; date: string; url: string;
  setSeq: number; setSize: number; setCodes: string[];
  pcs: number | null;
};

const W = 100;
const H = 150;
const PAD = 6;

/** PURE. The set's composition the sticker prints: "5119-1A(P)(LHF) + L(RHF) + 1NA" (the model once). */
export function setLabel(codes: readonly string[]): string {
  const model = (c: string) => (c.includes('-') ? c.slice(0, c.indexOf('-') + 1) : null);
  const m = model(codes[0] ?? '');
  if (m && codes.every((c) => model(c) === m)) return m + codes.map((c) => c.slice(m.length)).join(' + ');
  return codes.join(' + ');
}

export async function generateDsStickersPdf(stickers: DsSticker[], action: PdfAction = 'preview'): Promise<void> {
  if (!stickers.length) return;
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: [W, H], orientation: 'portrait' });
  await ensurePdfCjkFont(doc, stickers);
  stickers.forEach((s, i) => {
    if (i > 0) doc.addPage([W, H], 'portrait');
    doc.setDrawColor(0);
    doc.setLineWidth(0.4);
    doc.rect(3, 3, W - 6, H - 6, 'S');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.setTextColor(0);
    doc.text(s.companyName.toUpperCase(), W / 2, 12, { align: 'center' });
    doc.setLineWidth(0.3);
    doc.line(PAD, 15, W - PAD, 15);

    let size = 40;
    doc.setFontSize(size);
    while (size > 14 && doc.getTextWidth(s.dsNo) > W - PAD * 2) { size -= 2; doc.setFontSize(size); }
    doc.text(s.dsNo, W / 2, 31, { align: 'center' });
    doc.line(PAD, 36, W - PAD, 36);

    const isSet = s.setSize > 1;
    const rows: Array<[string, string]> = [
      ['Model', s.itemCode],
      ...(isSet ? [['Set', setLabel(s.setCodes)] as [string, string]] : []),
      ['Name', s.productName ?? '-'],
      ['Category', s.category ?? '-'],
      ...variantRowsFor(s.category, s.variantKey, s.itemCode),
      ['Warehouse', s.warehouseCode ?? '-'],
      ['Rack', s.rackLabel && s.rackLabel !== '-' ? s.rackLabel : 'No rack'],
      ['Date', s.date],
    ];
    let y = 43;
    for (const [label, value] of rows) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(90);
      doc.text(label, PAD, y);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(label === 'Rack' || label === 'Model' ? 14 : 11);
      doc.setTextColor(0);
      const lines = doc.splitTextToSize(value, W - PAD - 32) as string[];
      doc.text(lines.slice(0, 2), 32, y);
      y += 6.2 * Math.min(2, lines.length) + (label === 'Rack' ? 1.5 : 0);
    }
    const qrSize = Math.min(44, H - 8 - y);
    if (qrSize > 20) drawQrIntoPdf(doc, s.url, isSet || s.pcs != null ? PAD : (W - qrSize) / 2, H - 6 - qrSize, qrSize);
    if (s.pcs != null) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.text((s.category ?? '').toUpperCase(), W - PAD, H - 30, { align: 'right' });
      doc.setFontSize(26);
      doc.text(`${s.pcs} pcs`, W - PAD, H - 12, { align: 'right' });
    } else if (isSet) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.text((s.category ?? '').toUpperCase(), W - PAD, H - 30, { align: 'right' });
      doc.setFontSize(30);
      doc.text(`${s.setSeq}/${s.setSize}`, W - PAD, H - 12, { align: 'right' });
    }
  });
  deliverPdf(doc, stickers.length === 1 ? `${stickers[0]!.dsNo}.pdf` : `ds-stickers-${stickers.length}.pdf`, action);
}

/** PURE. The short company name a sticker header carries ("HOUZS CENTURY SDN BHD" -> "HOUZS CENTURY"). */
export const stickerCompanyName = (letterheadName: string): string =>
  letterheadName.replace(/\s*(SDN\.?\s*BHD\.?|BERHAD|BHD\.?)\s*$/i, '').trim() || letterheadName;
