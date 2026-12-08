// ----------------------------------------------------------------------------
// Delivery Order PDF — customer-facing signed POD.
//
// 2026-09-08 REBUILT FOR THE PRINTER IT ACTUALLY GOES THROUGH. The DO is
// printed on an Epson LQ-310 dot-matrix printer onto 9.5 x 11 inch 2-ply
// continuous paper (owner). The Theme C "Ink & Petrol" sheet of 2026-08-07 was
// designed as CSS for a screen and printed unreadably there — see
// delivery-order-theme.ts for the three mechanisms. What changed:
//
//   · PAGE: Letter (8.5 x 11 in), not A4. 9.5 x 11 continuous paper is 8.5 in
//     wide once the tractor strips are torn off, and 11 in tall; A4 is 18mm
//     taller, so the print dialog was shrinking every sheet to fit — which
//     shrank the type with it.
//   · INK: black only. No grey text, no tinted fills, no pills, no rounded
//     paper panels or header bands — an impact printer dithers every one of
//     those into a field of dots.
//   · FACE: one family (helvetica) at the DO_SIZE scale, nothing under 9pt.
//     The courier identifier columns are gone.
//
// This renderer does NOT use the shared pdf-common letterhead / info block /
// signature helpers: the DO's header, panel and signature areas are specific
// to this document. The other seven documents keep the shared ones.
//
// Page anatomy (Letter portrait, padding 14/14/12mm): header → info panel →
// items table (the flexing item) → signature → footer. The signature and
// footer are pinned to the BOTTOM of the last page, so a 3-line DO and a
// 30-line DO both close the same way; the table absorbs the slack and repeats
// its header on every page it spills onto.
// ----------------------------------------------------------------------------

import { formatPhone } from '@2990s/shared/phone';
import {
  COMPANY,
  deliverPdf,
  ensurePdfCjkFont,
  fmtDocDate,
  safeName,
  warehousePrintName,
  type PdfAction,
} from './pdf-common';
import {
  getBrandingCompanyCode,
  getBrandingLogoCache,
  HOUZS_COMPANY_CODE,
  type BrandingLogo,
} from '../../../lib/branding';
import { DO_SIZE as S, DO_THEME as T, SANS, charSpace, pt, type Rgb } from './delivery-order-theme';
import { docVariantLine, loadCustomerFabricMaps } from './supplier-doc-data';
import { stripBookText } from '../../../../../shared/src/vendor/scm/lib/book-text';
import { drawQrIntoPdf } from './pdf-qr';
import {
  appendPhotoMarker,
  buildPhotoGroups,
  collectPhotoImages,
  drawItemPhotosBlock,
  fetchLinePhotoForPdf,
  photoKeyOwners,
  photoKeysOf,
  type PdfPhotoImage,
} from '../../../../../shared/src/vendor/scm/lib/pdf-item-photos';
import { blobToSquarePdfImage } from './pdf-item-photos-canvas';
import { fetchDoItemPhotoBlob } from './sales-order-queries';
import { PDF_COMPRESS } from '../../../../../shared/src/vendor/scm/lib/pdf-options';
import { markSuggestedRacks, shortRackLabels } from './rack-label';
import { displayChains, type SourceChain } from '../../../lib/sourceChain';

type DoHeader = {
  id?: string | null;
  do_number: string;
  status: string;
  /* The PUBLIC scan token (64 hex), stamped by armDoScanToken. Not a row id:
     the QR encodes /d/<token>, which opens with no login, because a driver has
     no account (owner: 「就跟hookka一样」). Absent = print no QR. */
  scanToken?: string | null;
  do_date: string;
  so_doc_no: string | null;
  debtor_code: string | null;
  debtor_name: string;
  expected_delivery_at: string | null;
  dispatched_at: string | null;
  signed_at: string | null;
  delivered_at: string | null;
  driver_name: string | null;
  vehicle: string | null;
  address1: string | null;
  address2: string | null;
  city: string | null;
  state: string | null;
  postcode: string | null;
  phone: string | null;
  notes: string | null;
  m3_total_milli: number | null;
  /* The customer's OWN reference for this order. Houzs prints it beside our SO
     number; 2990 does not (owner 2026-08-07). Resolution mirrors the DO detail
     page's refOf() so the document and the screen never disagree. All optional:
     the Consignment Note reuse passes a header without them. */
  po_doc_no?: string | null;
  customer_so_no?: string | null;
  ref?: string | null;
  salesperson?: string | null;
  time_range?: string | null;
  warehouse_name?: string | null;
  warehouse_code?: string | null;
};

type DoItem = {
  id?: string | null;
  item_code: string;
  description: string | null;
  qty: number;
  m3_milli: number | null;
  unit_price_sen: number;
  item_group?: string | null;
  variants?: Record<string, unknown> | null;
  source_pos?: string[] | null;
  /** Owner 2026-12-02: the document chain behind the goods (lib/sourceChain.ts). */
  source_chains?: SourceChain[] | null;
  racks?: string[] | null;
  rack_suggested?: boolean | null;
  source_state?: 'locked' | 'worked_out' | null;
  photo_urls?: string[] | null;
};

type Doc = import('jspdf').jsPDF;

/** A Source PO or Rack cell: one value per line, a dash when empty. A worked-out
 *  value prints plain, never starred (owner 2026-12-04). */
export function pickingCell(vals: string[] | null | undefined): string {
  if (!vals || vals.length === 0) return '—';
  return vals.join('\n');
}

/** The Source cell's values: one per chain, origin first then "via" the
 *  transfers / returns (the GRN is left off for room), else the PO chips. */
export function sourceCellValues(it: Pick<DoItem, 'source_pos' | 'source_chains'>): string[] {
  const chains = displayChains(it.source_pos ?? [], it.source_chains);
  if (chains.length === 0) return it.source_pos ?? [];
  return chains.map((d) => {
    const origin = d.parts.find((p) => p.role === 'origin')?.text ?? '';
    const via = d.parts.filter((p) => p.role === 'via').map((p) => p.text);
    return via.length ? `${origin} via ${via.join(', ')}` : origin;
  });
}

/* jsPDF 'letter': 8.5 x 11 in. The 9.5 x 11 continuous form is 8.5 in between
   its perforations, so this is the sheet the storekeeper tears off — not A4,
   which is 18mm taller and was being scaled down to fit (owner 2026-09-08). */
export const DO_PAGE_FORMAT = 'letter';
export const DO_PAGE_W = 215.9;
export const DO_PAGE_H = 279.4;
export const DO_MARGIN = 14;
const PAGE_W = DO_PAGE_W;
const PAGE_H = DO_PAGE_H;
const M = DO_MARGIN;
const PAD_BOTTOM = 12;
const CONTENT_W = PAGE_W - M * 2;

const EM_DASH = '—';

const LINE = 1.4;

const BASELINE_DROP = 0.78;
export const baselineOf = (topMm: number, sizePt: number): number => topMm + pt(sizePt) * BASELINE_DROP;

export const setInk = (doc: Doc, rgb: Rgb): void => { doc.setTextColor(rgb[0], rgb[1], rgb[2]); };
const setStroke = (doc: Doc, rgb: Rgb): void => { doc.setDrawColor(rgb[0], rgb[1], rgb[2]); };

export const RULE_THIN = 0.25;
export const RULE_HEAVY = 0.6;

export const rule = (doc: Doc, x1: number, y: number, x2: number, widthMm: number): void => {
  setStroke(doc, T.line);
  doc.setLineWidth(widthMm);
  doc.line(x1, y, x2, y);
};

export const font = (doc: Doc, sizePt: number, style: 'normal' | 'bold' = 'normal'): void => {
  doc.setFont(SANS, style);
  doc.setFontSize(sizePt);
};

/** What the DO letterhead prints on its right: the title (one entry per printed
 *  line), the number line, an optional line under it, and the scan QR. The
 *  packing list draws the same letterhead with its own values (owner
 *  2026-11-27: same frame as the Delivery Order). */
export type LetterheadSpec = {
  titleLines: string[];
  docNoText: string;
  subLine: string | null;
  qr: { url: string; caption: string } | null;
  logo: BrandingLogo | null;
  docNoPt: number;
  writeInBoxLabel: string | null;
};

function drawDoHeader(
  doc: Doc,
  header: DoHeader,
  opts: { docTitle: string; logo?: BrandingLogo | null },
): number {
  return drawLetterhead(doc, {
    titleLines: [opts.docTitle.trim()],
    // Owner 2026-09-21: label the number "No. :" so it reads as the document
    // number, not a bare code.
    docNoText: `No. : ${header.do_number}`,
    subLine: null,
    qr: null,
    logo: opts.logo ?? null,
    docNoPt: S.docNoDo,
    writeInBoxLabel: 'TRIP',
  });
}

export function drawLetterhead(doc: Doc, spec: LetterheadSpec): number {
  const rightEdge = PAGE_W - M;
  const titleWords = spec.titleLines;
  const titleTracking = charSpace(S.title, 0.06);

  font(doc, S.title, 'bold');
  let rightW = 0;
  for (const word of titleWords) {
    rightW = Math.max(rightW, doc.getTextWidth(word) + titleTracking * Math.max(0, word.length - 1));
  }

  let ty = baselineOf(M, S.title);
  setInk(doc, T.ink);
  for (const word of titleWords) {
    doc.text(word.toUpperCase(), rightEdge, ty, { align: 'right', charSpace: titleTracking });
    ty += pt(S.title * 1.1);
  }

  const docNoBaseline = ty - pt(S.title * 1.1) + pt(spec.docNoPt) + 2.5;
  font(doc, spec.docNoPt, 'bold');
  const docNoText = spec.docNoText;
  doc.text(docNoText, rightEdge, docNoBaseline, { align: 'right' });
  rightW = Math.max(rightW, doc.getTextWidth(docNoText));

  /* Owner 2026-11-27: the issue date (the day the DO was opened) is kept on
     the record but never printed; the customer only sees the Delivery Date. */
  let rightBottom = docNoBaseline + 1.2;
  if (spec.subLine) {
    font(doc, S.meta);
    const subBaseline = docNoBaseline + pt(S.meta) + 2;
    doc.text(spec.subLine, rightEdge, subBaseline, { align: 'right' });
    rightW = Math.max(rightW, doc.getTextWidth(spec.subLine));
    rightBottom = subBaseline + 1.2;
  }
  if (spec.writeInBoxLabel) {
    const BOX_W = 38;
    const BOX_H = 9;
    const boxTop = rightBottom + 2;
    setStroke(doc, T.line);
    doc.setLineWidth(RULE_THIN);
    doc.rect(rightEdge - BOX_W, boxTop, BOX_W, BOX_H, 'S');
    font(doc, S.min);
    setInk(doc, T.ink);
    doc.text(spec.writeInBoxLabel, rightEdge - BOX_W + 1.5, baselineOf(boxTop + 1, S.min));
    rightW = Math.max(rightW, BOX_W);
    rightBottom = boxTop + BOX_H;
  }

  /* THE SCAN QR. It points at the PUBLIC page now (2026-08-26): the driver has
     no account, so the link must open without one — the owner's call,
     「就跟hookka一样」 — and the 64-hex token in it is the only credential. It
     used to encode /scm/do-load?id=<uuid>, which only signed-in office staff
     could open.

     THE CAPTION CHANGED WITH IT, and had to. "SCAN · MARK LOADED" was written
     when the code did exactly one thing (DRAFT -> LOADED). Since the three-scan
     ladder it does four — confirm loading, confirm loaded onto the lorry,
     confirm departure, confirm delivered — so a caption naming one of them is
     wrong on three of the four papers a storekeeper picks up, and the one it
     names is the rung most papers never see. "SCAN AT EACH STEP" is what is
     true of every rung, and it tells the person holding the paper the thing the
     old caption did not: that this code is scanned more than once.

     It sits BESIDE the title column, not under it (2026-09-08). Stacked under
     the date it added ~18mm to the letterhead, and on the Letter sheet that
     alone pushed a three-line DO's signature onto a second form. Beside the
     title it costs the left column some measure and the letterhead no height.
     The header rule still clears whichever column ran longer. */
  if (spec.qr) {
    /* 14mm, DOWN FROM 16 (owner, 2026-08-27: 「我不要 16mm，只想要 10mm，太大了可能
       会有影响」). 10mm was measured and refused back to him: the smallest QR that
       exists is 21 modules square, so 10mm cannot carry a URL at a readable module
       size no matter how short the link — it lands at 0.303mm, WORSE than the 16mm
       it replaced. 14mm with the shortened token is 0.424mm, which is both smaller
       on the sheet than today AND better to scan than today.

       This number is a FLOOR, not a promise: drawQrIntoPdf grows the code when the
       payload needs more room, so a delivery order still carrying a legacy 64-char
       token prints readable instead of silently unscannable. The code is drawn
       from its LEFT edge inside a 20mm reserve, so growing never runs it into
       the title column. */
    const QR = 14;
    const QR_BOX = 20;
    const QR_GAP = 6;
    const qrRight = rightEdge - rightW - QR_GAP;
    const drawn = drawQrIntoPdf(doc, spec.qr.url, qrRight - QR_BOX, M, QR);
    font(doc, S.footer, 'bold');
    setInk(doc, T.ink);
    const caption = spec.qr.caption;
    const labelBaseline = baselineOf(M + Math.max(drawn, QR_BOX) + 1, S.footer);
    doc.text(caption, qrRight, labelBaseline, { align: 'right' });
    rightW += QR_GAP + Math.max(QR_BOX, drawn, doc.getTextWidth(caption));
    rightBottom = Math.max(rightBottom, labelBaseline + 0.8);
  }

  const GUTTER = 7;
  let textX = M;
  let logoBottom = 0;
  const logo = spec.logo ?? getBrandingLogoCache();
  if (logo) {
    /* The box is 28.8 x 20mm: wide enough for 2990's WIDE mark (≈2.25:1) to
       fill edge to edge, tall enough that Houzs's stacked, near-square lockup
       covers about the same area (20² ≈ 28.8 x 12.8) so the two companies'
       documents carry equal weight (owner 2026-08-07).
       A logo is never distorted to fill the box: it is scaled to fit and
       CENTRED in it, because the text column starts after the box's full
       width either way, and a narrow mark pinned left reads as though it had
       drifted away from the wordmark. */
    const BOX_W = 28.8;
    const BOX_H = 20;
    const scale = Math.min(BOX_W / logo.width, BOX_H / logo.height);
    const w = logo.width * scale;
    const h = logo.height * scale;
    try {
      doc.addImage(logo.dataUrl, logo.format, M + (BOX_W - w) / 2, M + 1, w, h);
      textX = M + BOX_W + 4;
      logoBottom = M + 1 + h;
    } catch { }
  }

  const leftMaxW = Math.max(40, rightEdge - rightW - GUTTER - textX);

  font(doc, S.company, 'bold');
  const nameLines = doc.splitTextToSize(COMPANY.name, leftMaxW) as string[];
  let y = baselineOf(M, S.company);
  setInk(doc, T.ink);
  nameLines.forEach((line, i) => {
    if (i) y += pt(S.company * 1.15);
    doc.text(line, textX, y);
  });

  font(doc, S.meta);
  if (COMPANY.reg) {
    y += 2 + pt(S.meta);
    doc.text(COMPANY.reg, textX, y);
  }

  const addressLines = doc.splitTextToSize(
    COMPANY.addressLines.map((l) => l.trim()).filter(Boolean).join(' '), leftMaxW,
  ) as string[];
  let first = true;
  for (const line of addressLines) {
    y += first ? 2 + pt(S.meta) : pt(S.meta * LINE);
    first = false;
    doc.text(line, textX, y);
  }

  /* Customer-service contact (owner 2026-08-07). A delivery note is the one
     document a customer holds while something is wrong with the delivery, so
     the desk to call belongs on it.
     The dedicated Branding fields are an OVERRIDE, not a requirement: a company
     that has not set them falls back to its own headline phone / email, which
     is what the letterhead would print anyway and is the number a customer
     would find regardless. Houzs's headline number IS its service desk.
     The fallback reads THIS company's row, so a 2990 sheet still cannot print a
     Houzs contact — the invariant survives. Both blank ⇒ the line is omitted. */
  const cs = [COMPANY.csPhone || COMPANY.phone, COMPANY.csEmail || COMPANY.email]
    .map((v) => (v || '').trim())
    .filter(Boolean);
  if (cs.length > 0) {
    font(doc, S.meta);
    const label = 'Customer Service';
    const labelW = doc.getTextWidth(label) + 2;
    const valueW = Math.max(30, leftMaxW - labelW);
    const oneLine = cs.join('  ·  ');
    const csRows: Array<[number, string]> = doc.getTextWidth(oneLine) <= valueW
      ? [[textX + labelW, oneLine]]
      : cs.map((v, i) => [i > 0 && doc.getTextWidth(v) > valueW ? textX : textX + labelW, v]);
    csRows.forEach(([x, text], i) => {
      y += i === 0 ? 2 + pt(S.meta) : pt(S.meta * LINE);
      if (i === 0) doc.text(label, textX, y);
      doc.text(text, x, y);
    });
  }

  const ruleY = Math.max(y + 1.2, rightBottom, logoBottom) + 5;
  rule(doc, M, ruleY, PAGE_W - M, RULE_HEAVY);
  return ruleY;
}

function drawCaption(doc: Doc, text: string, x: number, top: number): number {
  font(doc, S.caption, 'bold');
  setInk(doc, T.ink);
  doc.text(text.toUpperCase(), x, baselineOf(top, S.caption));
  return top + pt(S.caption) + 3;
}

function doScanQr(header: DoHeader): { url: string; caption: string } | null {
  return header.scanToken && typeof window !== 'undefined'
    ? { url: `${window.location.origin}/d/${encodeURIComponent(header.scanToken)}`, caption: 'SCAN AT EACH STEP' }
    : null;
}

function drawInfoPanel(doc: Doc, top: number, header: DoHeader, qr: { url: string; caption: string } | null): number {
  const PAD_X = 5;
  const PAD_Y = 3;
  const GAP = 8;
  const innerW = CONTENT_W - PAD_X * 2;
  const colW = (innerW - GAP) / 2;
  const leftX = M + PAD_X;
  const rightX = leftX + colW + GAP;
  const contentTop = top + PAD_Y;

  const address = [
    header.address1,
    header.address2,
    [header.postcode, header.city, header.state]
      .map((s) => (typeof s === 'string' ? s.trim() : ''))
      .filter(Boolean)
      .join(' '),
  ]
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter(Boolean)
    .join(', ');

  const drawLeft = (draw: boolean): number => {
    let y = draw ? drawCaption(doc, 'Deliver To', leftX, contentTop) : contentTop + pt(S.caption) + 3;

    font(doc, S.customer, 'bold');
    const nameLines = doc.splitTextToSize(
      `Customer :  ${header.debtor_name || EM_DASH}`,
      colW,
    ) as string[];
    for (const line of nameLines) {
      y += pt(S.customer) * 1.2;
      if (draw) { setInk(doc, T.ink); doc.text(line, leftX, y); }
    }
    // Customer account code (debtor_code) is deliberately NOT printed on the
    // customer's copy (owner 2026-09-21) — it is an internal account number. The
    // field is still carried on DoHeader for search / dedup elsewhere.

    font(doc, S.body);
    const addrLines = doc.splitTextToSize(address || EM_DASH, Math.min(78, colW)) as string[];
    y += 2.5 + pt(S.body);
    if (draw) doc.text('Address:', leftX, y);
    for (const line of addrLines) {
      y += pt(S.body * LINE);
      if (draw) doc.text(line, leftX, y);
    }

    y += 2 + pt(S.body);
    if (draw) {
      const tel = header.phone ? formatPhone(header.phone) : EM_DASH;
      font(doc, S.body);
      doc.text('Tel :', leftX, y);
      const labelW = doc.getTextWidth('Tel :') + 1.6;
      font(doc, S.body, 'bold');
      doc.text(tel, leftX + labelW, y);
    }

    const note = (header.notes || '').trim();
    if (note) {
      font(doc, S.body);
      const noteLines = doc.splitTextToSize(note, Math.min(78, colW)) as string[];
      y += 2.5 + pt(S.body);
      if (draw) doc.text('Note:', leftX, y);
      for (const line of noteLines) {
        y += pt(S.body * LINE);
        if (draw) doc.text(line, leftX, y);
      }
    }
    return y;
  };

  const LABEL_W = 30;
  const ROW_GAP = 2.2;
  const QR = 14;
  const QR_BOX = qr ? 18 : 0;
  /* Houzs prints OUR number and the CUSTOMER'S own reference on separate lines;
     2990 prints the single "SO Ref" (owner 2026-08-07). The customer reference
     resolves exactly as the DO detail page's refOf() does — po_doc_no, then
     customer_so_no, then ref — so the document and the screen can never
     disagree about which of the three a given record actually carries. */
  const isHouzs = getBrandingCompanyCode() === HOUZS_COMPANY_CODE;
  const customerRef = header.po_doc_no || header.customer_so_no || header.ref || null;
  const soRows = isHouzs
    ? [
        { label: 'SO No', value: header.so_doc_no, bold: true },
        { label: 'Ref No.', value: customerRef },
      ]
    : [{ label: 'SO Ref', value: header.so_doc_no, bold: true }];

  const rows: Array<{ label: string; value: string | null; bold?: boolean }> = [
    ...soRows,
    ...(header.salesperson && header.salesperson.trim()
      ? [{ label: 'Salesperson', value: header.salesperson.trim() }]
      : []),
    {
      label: 'Delivery Date',
      value: header.expected_delivery_at ? fmtDocDate(header.expected_delivery_at) : null,
    },
    ...(header.time_range && header.time_range.trim()
      ? [{ label: 'Time Slot', value: header.time_range.trim(), bold: true }]
      : []),
    ...(warehousePrintName(header) ? [{ label: 'Warehouse', value: warehousePrintName(header) }] : []),
    ...(header.driver_name ? [{ label: 'Driver', value: header.driver_name }] : []),
    ...(header.vehicle ? [{ label: 'Vehicle', value: header.vehicle }] : []),
  ];

  const drawRight = (draw: boolean): number => {
    let y = draw ? drawCaption(doc, 'Delivery Details', rightX, contentTop) : contentTop + pt(S.caption) + 3;
    for (const row of rows) {
      font(doc, S.body, row.bold ? 'bold' : 'normal');
      const lines = doc.splitTextToSize(row.value || EM_DASH, colW - LABEL_W - 4 - QR_BOX) as string[];
      y += ROW_GAP + pt(S.body);
      if (draw) {
        font(doc, S.body);
        doc.text(row.label, rightX, y);
        font(doc, S.body, row.bold ? 'bold' : 'normal');
      }
      lines.forEach((line, i) => {
        if (i > 0) y += pt(S.body) + 1;
        if (draw) doc.text(line, rightX + LABEL_W + 4, y);
      });
    }
    return y;
  };

  const qrBottom = qr ? contentTop + QR : 0;
  const bottom = Math.max(drawLeft(false), drawRight(false), qrBottom) + PAD_Y;
  const panelH = bottom - top;

  setStroke(doc, T.line);
  doc.setLineWidth(RULE_THIN);
  doc.rect(M, top, CONTENT_W, panelH, 'S');

  drawLeft(true);
  drawRight(true);
  if (qr) {
    const qrX = M + CONTENT_W - PAD_X - QR;
    drawQrIntoPdf(doc, qr.url, qrX, contentTop, QR);
  }
  return top + panelH;
}

export const FOOTER_RULE_Y = PAGE_H - PAD_BOTTOM - 6;
/* The MINIMUM blank signing space reserved above the signature rule — a page-
   break threshold, NOT a drawn box: drawClosing always strikes the rule at
   SIG_TITLE_TOP, so a short DO keeps a large blank above it either way. At 20mm
   (+6mm gap = 26mm reserved) even a five-line DO spilled a near-empty second
   Letter sheet. Trimmed to 8mm (+4mm gap = 12mm floor, owner 2026-09-21): still
   room to sign, and normal DOs now close on one page. */
const SIG_BOX_H = 8;
const SIG_FIELD_ROW = pt(S.sigField) + 3.6;
const SIG_TITLE_TOP = FOOTER_RULE_Y - 6 - SIG_FIELD_ROW * 2 - 2 - pt(S.sigTitle) - 2.5;
const SIG_BOX_TOP = SIG_TITLE_TOP - SIG_BOX_H;
const CLOSING_TOP = SIG_BOX_TOP - 4;
export const DO_PHOTOS_PAGE_BOTTOM = CLOSING_TOP;
export function doClosingNeedsNewPage(contentEndY: number): boolean {
  return contentEndY > CLOSING_TOP;
}

function drawClosing(doc: Doc, header: DoHeader, pageOf: { page: number; total: number }): void {
  drawSignatureClosing(doc, {
    titles: ['Customer Acknowledged Receipt', `${COMPANY.name} — Driver Signature`],
    fields: ['Name', 'Date'],
    footLeft: 'By signing above, the customer confirms receipt of the items listed in good order and condition.',
    footRight: `${header.do_number} · Page : ${pageOf.page} of ${pageOf.total}`,
  });
}

/** The DO's closing — signature blocks side by side above the footer rule,
 *  pinned to the bottom of the page — for any number of signers. */
export function drawSignatureClosing(
  doc: Doc,
  spec: { titles: string[]; fields: string[]; footLeft: string; footRight: string },
): void {
  const GAP = 10;
  const colW = (CONTENT_W - GAP * (spec.titles.length - 1)) / spec.titles.length;
  const blocks = spec.titles.map((title, i) => ({ x: M + i * (colW + GAP), title }));
  font(doc, S.sigField);
  const labelW = Math.max(doc.getTextWidth('Date') + 3, ...spec.fields.map((f) => doc.getTextWidth(f) + 1));

  for (const block of blocks) {
    rule(doc, block.x, SIG_BOX_TOP + SIG_BOX_H, block.x + colW, RULE_THIN);

    font(doc, S.sigTitle, 'bold');
    setInk(doc, T.ink);
    const titleLines = doc.splitTextToSize(block.title, colW) as string[];
    doc.text(titleLines[0]!, block.x, baselineOf(SIG_TITLE_TOP + 2.5, S.sigTitle));

    font(doc, S.sigField);
    let y = SIG_TITLE_TOP + 2.5 + pt(S.sigTitle) + 2;
    for (const label of spec.fields) {
      const baseline = baselineOf(y, S.sigField);
      doc.text(label, block.x, baseline);
      rule(doc, block.x + labelW, baseline + 0.8, block.x + colW, RULE_THIN);
      y += SIG_FIELD_ROW;
    }
  }

  drawFooterLine(doc, spec.footLeft, spec.footRight);
}

/** The footer rule and its one line: a note on the left, page count on the right. */
export function drawFooterLine(doc: Doc, left: string, right: string): void {
  rule(doc, M, FOOTER_RULE_Y, PAGE_W - M, RULE_THIN);
  const footBaseline = baselineOf(FOOTER_RULE_Y + 3, S.footer);
  font(doc, S.footer);
  setInk(doc, T.ink);
  doc.text(left, M, footBaseline);
  doc.text(right, PAGE_W - M, footBaseline, { align: 'right' });
}

function drawFooterOnly(doc: Doc, header: DoHeader, pageOf: { page: number; total: number }): void {
  drawFooterLine(doc, COMPANY.portalLabel, `${header.do_number} · Page : ${pageOf.page} of ${pageOf.total}`);
}

export async function renderDeliveryOrderInto(
  doc: Doc,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  autoTable: any,
  header: DoHeader,
  items: DoItem[],
  opts?: {
    docTitle?: string;
    docNoLabel?: string;
    showPicking?: boolean;
    logo?: BrandingLogo | null;
  },
): Promise<void> {
  await ensurePdfCjkFont(doc, [header, items]);

  const showPicking = opts?.showPicking !== false;
  const startPage = doc.getNumberOfPages();

  /* Photos follow the line (owner spec 2026-08): fetch the `.thumb` sibling of
     every carried photo key up front, falling back to the original when the
     thumb 404s (fetchLinePhotoForPdf — the AutoCount cutover keys have no
     thumb; docs/bugs/0815), best-effort — a key whose fetch or decode fails is
     skipped and the PDF renders without it. The CN reuse has no header id, so
     it fetches nothing by construction. */
  const doId = header.id ?? null;
  const photoGroups = doId
    ? buildPhotoGroups(items.map((it) => ({
        code: it.item_code,
        photoKeys: photoKeysOf(it.photo_urls),
      })))
    : [];
  const photoOwners = photoKeyOwners(
    items.flatMap((it) => (it.id ? [{ id: it.id, photoKeys: photoKeysOf(it.photo_urls) }] : [])),
  );
  const photoImages: Map<string, PdfPhotoImage> = doId && photoGroups.length > 0
    ? await collectPhotoImages(
        photoGroups,
        (key) => {
          const ownerId = photoOwners.get(key);
          if (!ownerId) return Promise.reject(new Error('photo_owner_missing'));
          return fetchLinePhotoForPdf((k) => fetchDoItemPhotoBlob(doId, ownerId, k), key);
        },
        blobToSquarePdfImage,
      )
    : new Map<string, PdfPhotoImage>();

  const ruleY = drawDoHeader(doc, header, {
    docTitle: opts?.docTitle ?? 'DELIVERY ORDER',
    logo: opts?.logo,
  });
  const panelBottom = drawInfoPanel(doc, ruleY + 4, header, doScanQr(header));

  const fabric = await loadCustomerFabricMaps(items);
  // DO is QUANTITY-only (Owner 2026-06-26) — a delivery doc shows quantity /
  // volume, not money. The unit_price_sen still flows to the Sales Invoice.
  const descOf = (it: DoItem): string => {
    const composed = [it.description, docVariantLine(it, fabric.ext, fabric.desc)]
      .filter((s): s is string => Boolean(s));
    if (composed.length === 0) return EM_DASH;
    const lines = photoKeysOf(it.photo_urls).length > 0 ? appendPhotoMarker(composed) : composed;
    return stripBookText(lines.join('\n')) || EM_DASH;
  };
  const m3Of = (it: DoItem): string => (it.m3_milli != null ? (it.m3_milli / 1000).toFixed(3) : EM_DASH);

  const rows = items.map((it, idx) => {
    const seq = String(idx + 1).padStart(2, '0');
    return showPicking
      ? [seq, it.item_code, descOf(it), pickingCell(sourceCellValues(it)), pickingCell(markSuggestedRacks(shortRackLabels(it.racks), Boolean(it.rack_suggested))), String(it.qty), m3Of(it)]
      : [seq, it.item_code, descOf(it), String(it.qty), m3Of(it)];
  });

  const qtyTotal = items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
  const m3Total = items.reduce((sum, it) => sum + (it.m3_milli ?? 0), 0) / 1000;
  const foot = [[
    { content: 'TOTAL', colSpan: showPicking ? 5 : 3 },
    String(qtyTotal),
    m3Total.toFixed(3),
  ]];

  const pct = (p: number): number => (CONTENT_W * p) / 100;
  const idCol = { fontSize: S.tableHead, fontStyle: 'bold' as const };
  const columnStyles = showPicking
    ? {
        0: { cellWidth: pct(6), fontStyle: 'bold' as const },
        1: { cellWidth: pct(19), ...idCol },
        2: { cellWidth: 'auto' as const, fontStyle: 'bold' as const },
        3: { cellWidth: pct(20), ...idCol },
        4: { cellWidth: pct(9) },
        5: { cellWidth: pct(6), halign: 'right' as const, fontStyle: 'bold' as const },
        6: { cellWidth: pct(11), halign: 'right' as const },
      }
    : {
        0: { cellWidth: pct(6), fontStyle: 'bold' as const },
        1: { cellWidth: pct(19), ...idCol },
        2: { cellWidth: 'auto' as const, fontStyle: 'bold' as const },
        3: { cellWidth: pct(6), halign: 'right' as const, fontStyle: 'bold' as const },
        4: { cellWidth: pct(11), halign: 'right' as const },
      };

  const headRow = showPicking
    ? ['#', 'Item Code', 'Description', 'Source', 'Rack', 'Qty', 'm³']
    : ['#', 'Item Code', 'Description', 'Qty', 'm³'];
  const rightAlignedHead = new Set(showPicking ? [5, 6] : [3, 4]);

  autoTable(doc, {
    startY: panelBottom + 4,
    head: [headRow],
    body: rows,
    foot,
    showFoot: 'lastPage',
    theme: 'plain',
    rowPageBreak: 'avoid',
    styles: {
      font: SANS,
      fontSize: S.body,
      cellPadding: { top: 1.8, right: 2, bottom: 1.8, left: 2 },
      valign: 'top',
      textColor: T.ink,
      lineColor: T.line,
      lineWidth: { bottom: RULE_THIN } as never,
    },
    headStyles: { fillColor: false as never, textColor: T.ink },
    footStyles: {
      fillColor: false as never,
      lineWidth: { top: RULE_HEAVY } as never,
      lineColor: T.line,
      textColor: T.ink,
      fontSize: S.tableFoot,
      fontStyle: 'bold',
    },
    columnStyles,
    margin: { left: M, right: M, bottom: PAGE_H - FOOTER_RULE_Y + 6 },
    willDrawCell: (data: {
      section: string;
      column: { index: number };
      cell: {
        x: number; y: number; width: number; height: number;
        text: string[]; styles: { halign?: string };
      };
    }): boolean | void => {
      if (data.section !== 'head') return;
      if (data.column.index === 0) {
        rule(doc, M, data.cell.y + data.cell.height, PAGE_W - M, RULE_HEAVY);
      }
      const label = data.cell.text.join(' ').toUpperCase();
      font(doc, S.tableHead, 'bold');
      setInk(doc, T.ink);
      const baseline = baselineOf(data.cell.y + 2, S.tableHead);
      if (rightAlignedHead.has(data.column.index)) {
        doc.text(label, data.cell.x + data.cell.width - 2, baseline, { align: 'right' });
      } else {
        doc.text(label, data.cell.x + 2, baseline);
      }
      return false;
    },
  });

  let finalY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? panelBottom);
  if (photoImages.size > 0) {
    const photoRes = drawItemPhotosBlock(doc, photoGroups, photoImages, {
      margin: M,
      contentW: CONTENT_W,
      startY: finalY + 6,
      pageBottom: DO_PHOTOS_PAGE_BOTTOM,
      pageTop: M,
      side: null,
      onNewPage: null,
    });
    if (photoRes.drew) finalY = photoRes.endY;
  }

  if (doClosingNeedsNewPage(finalY)) doc.addPage();

  const pageCount = doc.getNumberOfPages();
  const total = pageCount - startPage + 1;
  for (let p = startPage; p <= pageCount; p += 1) {
    doc.setPage(p);
    const pageOf = { page: p - startPage + 1, total };
    if (p === pageCount) drawClosing(doc, header, pageOf);
    else drawFooterOnly(doc, header, pageOf);
    if (isDraftDo(header.status)) drawDraftWatermark(doc);
  }
  setInk(doc, T.ink);
}

/* A DRAFT DO can go out with the lorry before its goods are received and
   confirmed (owner 2026-11-18), so its paper says DRAFT across every page and
   can never pass for the shipped document. Same mark as a draft credit note. */
export const isDraftDo = (status: string | null | undefined): boolean => String(status ?? '').toUpperCase() === 'DRAFT';

export function drawDraftWatermark(doc: Pick<Doc, 'saveGraphicsState' | 'setGState' | 'GState' | 'setFont' | 'setFontSize' | 'setTextColor' | 'text' | 'restoreGraphicsState' | 'internal'>): void {
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  doc.saveGraphicsState();
  doc.setGState(doc.GState({ opacity: 0.14 }));
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(72);
  doc.setTextColor(180, 30, 30);
  doc.text('DRAFT', pageW / 2, pageH / 2, { align: 'center', angle: 30 });
  doc.restoreGraphicsState();
  doc.setTextColor(0, 0, 0);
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
