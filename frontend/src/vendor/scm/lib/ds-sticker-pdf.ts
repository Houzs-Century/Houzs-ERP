// ----------------------------------------------------------------------------
// DS sticker (owner 2026-12-15): one 100 x 150 mm page per piece, laid out like
// the Hookka FG packing sticker. Company name on top, the DS number as large as
// fits, then model, name, category, colour and the size fields of the piece,
// warehouse, rack and date, and a QR of the DS page's full URL. The old PO
// number is deliberately not printed.
// ----------------------------------------------------------------------------
import { deliverPdf, ensurePdfCjkFont, type PdfAction } from './pdf-common';
import { drawQrIntoPdf } from './pdf-qr';
import { PDF_COMPRESS } from '../../../../../shared/src/vendor/scm/lib/pdf-options';

export type DsSticker = {
  dsNo: string; companyName: string; itemCode: string; productName: string | null; category: string | null;
  variantKey: string; warehouseCode: string | null; rackLabel: string | null; date: string; url: string;
};

const W = 100;
const H = 150;
const PAD = 6;

const AXES: Array<[string, string]> = [
  ['fabriccode', 'Colour'], ['colourcode', 'Colour'], ['colorcode', 'Colour'], ['fabriccolor', 'Colour'],
  ['seatheight', 'Seat height'], ['seatsize', 'Seat size'], ['gap', 'Gap'], ['divanheight', 'Divan height'],
  ['legheight', 'Leg height'], ['sofalegheight', 'Leg height'], ['totalheight', 'Total height'], ['special', 'Special'],
];

/** PURE. The labelled fields a sticker prints for one variant key, in a fixed order. */
export function stickerFields(variantKey: string): Array<[string, string]> {
  const parts = new Map<string, string>();
  for (const p of (variantKey ?? '').split('|')) {
    const eq = p.indexOf('=');
    if (eq < 0) continue;
    const v = p.slice(eq + 1).trim();
    if (v) parts.set(p.slice(0, eq).trim().toLowerCase(), v);
  }
  const out: Array<[string, string]> = [];
  const seen = new Set<string>();
  for (const [slug, label] of AXES) {
    const v = parts.get(slug);
    if (!v || seen.has(label)) continue;
    seen.add(label);
    const inch = /^\d+(\.\d+)?$/.test(v) && label !== 'Colour' ? `${v}"` : v.toUpperCase();
    out.push([label, inch]);
  }
  return out;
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

    const rows: Array<[string, string]> = [
      ['Model', s.itemCode],
      ['Name', s.productName ?? '-'],
      ['Category', s.category ?? '-'],
      ...stickerFields(s.variantKey),
      ['Warehouse', s.warehouseCode ?? '-'],
      ['Rack', s.rackLabel ?? '-'],
      ['Date', s.date],
    ];
    let y = 43;
    for (const [label, value] of rows) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
      doc.setTextColor(90);
      doc.text(label, PAD, y);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(label === 'Rack' ? 14 : 11);
      doc.setTextColor(0);
      const lines = doc.splitTextToSize(value, W - PAD - 32) as string[];
      doc.text(lines.slice(0, 2), 32, y);
      y += 6.2 * Math.min(2, lines.length) + (label === 'Rack' ? 1.5 : 0);
    }
    const qrSize = Math.min(44, H - 8 - y);
    if (qrSize > 20) drawQrIntoPdf(doc, s.url, (W - qrSize) / 2, H - 6 - qrSize, qrSize);
  });
  deliverPdf(doc, stickers.length === 1 ? `${stickers[0]!.dsNo}.pdf` : `ds-stickers-${stickers.length}.pdf`, action);
}

/** PURE. The short company name a sticker header carries ("HOUZS CENTURY SDN BHD" -> "HOUZS CENTURY"). */
export const stickerCompanyName = (letterheadName: string): string =>
  letterheadName.replace(/\s*(SDN\.?\s*BHD\.?|BERHAD|BHD\.?)\s*$/i, '').trim() || letterheadName;
