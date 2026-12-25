import { pdfHost, type PdfLogo } from './pdf-host';

type Doc = import('jspdf').jsPDF;

/** The letterhead type scale in points, owner-approved on the Delivery Order (PR #6305). */
export const LETTERHEAD_PT = {
  min: 9,
  title: 18,
  titleWrap: 16,
  titleMin: 13,
  company: 15,
  companyMin: 10,
  meta: 10,
  docNo: 13,
} as const;

/** Logo box in mm (owner 2026-08-07: both companies' marks carry equal weight). */
export const LETTERHEAD_LOGO_BOX = { w: 28.8, h: 20 } as const;

/** Heavy rule under the letterhead, in mm. */
export const LETTERHEAD_RULE = 0.6;

const PT = 25.4 / 72;
const pt = (points: number): number => points * PT;
const BASELINE_DROP = 0.78;
const baselineOf = (topMm: number, sizePt: number): number => topMm + pt(sizePt) * BASELINE_DROP;
const LINE = 1.4;
const GUTTER = 7;
const TITLE_TRACKING_EM = 0.06;
const RIGHT_MIN_W = 50;
const LEFT_COMFORT_W = 100;

/** What one document prints in the approved letterhead's right-hand column. */
export type DocLetterheadSpec = {
  title: string;
  docNoText: string | null;
  docNoPt: number;
  subLines: string[];
  writeInBoxLabel: string | null;
  logo: PdfLogo | null;
  margin: number;
  top: number;
};

/** Where the letterhead put things; the tests read it to prove the layout. */
export type DocLetterheadLayout = {
  ruleY: number;
  companyPt: number;
  titleLines: string[];
  leftMaxW: number;
};

const font = (doc: Doc, sizePt: number, style: 'normal' | 'bold' = 'normal'): void => {
  doc.setFont('helvetica', style);
  doc.setFontSize(sizePt);
};

const trackedWidth = (doc: Doc, s: string, sizePt: number): number =>
  doc.getTextWidth(s) + pt(sizePt) * TITLE_TRACKING_EM * Math.max(0, s.length - 1);

function balancedLines(words: string[], count: number): string[] {
  if (count <= 1 || words.length <= 1) return [words.join(' ')];
  const total = words.join(' ').length;
  const target = total / count;
  const out: string[] = [];
  let cur: string[] = [];
  for (const w of words) {
    const next = [...cur, w].join(' ');
    if (cur.length > 0 && next.length > target && out.length < count - 1) {
      out.push(cur.join(' '));
      cur = [w];
    } else {
      cur.push(w);
    }
  }
  if (cur.length) out.push(cur.join(' '));
  return out;
}

function fitTitle(doc: Doc, title: string, room: number): { lines: string[]; sizePt: number } {
  const words = title.trim().toUpperCase().split(/\s+/).filter(Boolean);
  const attempt = (sizePt: number, count: number): string[] | null => {
    font(doc, sizePt, 'bold');
    const lines = balancedLines(words, count);
    return Math.max(...lines.map((l) => trackedWidth(doc, l, sizePt))) <= room ? lines : null;
  };
  for (let count = 1; count <= Math.min(3, words.length); count += 1) {
    for (let sizePt: number = LETTERHEAD_PT.title; sizePt >= LETTERHEAD_PT.titleWrap; sizePt -= 1) {
      const lines = attempt(sizePt, count);
      if (lines) return { lines, sizePt };
    }
  }
  for (let sizePt: number = LETTERHEAD_PT.titleWrap - 1; sizePt >= LETTERHEAD_PT.titleMin; sizePt -= 1) {
    const lines = attempt(sizePt, Math.min(3, words.length));
    if (lines) return { lines, sizePt };
  }
  return { lines: balancedLines(words, Math.min(3, words.length)), sizePt: LETTERHEAD_PT.titleMin };
}

function fitSize(doc: Doc, text: string, from: number, floor: number, room: number, style: 'normal' | 'bold'): number {
  for (let sizePt = from; sizePt > floor; sizePt -= 0.5) {
    font(doc, sizePt, style);
    if (doc.getTextWidth(text) <= room) return sizePt;
  }
  return floor;
}

/**
 * The owner-approved document letterhead (Delivery Order, PR #6305): logo box
 * top-left, the company name on ONE line, registration no., the address wrapped
 * to the left column, the customer-service line; on the right the title, the
 * document number and the document's own lines, then a heavy rule. Every
 * printed document draws its header through this one function.
 */
export function drawDocLetterhead(doc: Doc, spec: DocLetterheadSpec): DocLetterheadLayout {
  const M = spec.margin;
  const T = spec.top;
  const pageW = doc.internal.pageSize.getWidth();
  const rightEdge = pageW - M;

  let textX = M;
  let logoBox: { w: number; h: number } | null = null;
  const logo = spec.logo ?? pdfHost().companyLogo();
  if (logo) {
    const scale = Math.min(LETTERHEAD_LOGO_BOX.w / logo.width, LETTERHEAD_LOGO_BOX.h / logo.height);
    logoBox = { w: logo.width * scale, h: logo.height * scale };
    textX = M + LETTERHEAD_LOGO_BOX.w + 4;
  }

  const COMPANY = pdfHost().letterhead();
  const name = COMPANY.name;
  font(doc, LETTERHEAD_PT.company, 'bold');
  const nameW = doc.getTextWidth(name);
  const maxRight = Math.max(30, rightEdge - textX - GUTTER - nameW);
  font(doc, spec.docNoPt, 'bold');
  let rightNeed = Math.max(RIGHT_MIN_W, spec.docNoText ? doc.getTextWidth(spec.docNoText) : 0);
  font(doc, LETTERHEAD_PT.meta);
  for (const sub of spec.subLines) rightNeed = Math.max(rightNeed, doc.getTextWidth(sub));
  const titleRoom = Math.min(maxRight, Math.max(rightNeed, rightEdge - textX - GUTTER - LEFT_COMFORT_W));
  const oneLine = fitTitle(doc, spec.title, maxRight);
  const title = oneLine.lines.length === 1 && oneLine.sizePt >= LETTERHEAD_PT.titleWrap ? oneLine : fitTitle(doc, spec.title, titleRoom);
  const tracking = pt(title.sizePt) * TITLE_TRACKING_EM;

  font(doc, title.sizePt, 'bold');
  const titleW = Math.max(...title.lines.map((l) => trackedWidth(doc, l, title.sizePt)));
  let rightW = title.lines.length > 1 ? titleW : 0;
  doc.setTextColor(0, 0, 0);
  let ty = baselineOf(T, title.sizePt);
  for (const line of title.lines) {
    doc.text(line, rightEdge - trackedWidth(doc, line, title.sizePt), ty, { charSpace: tracking });
    ty += pt(title.sizePt * 1.1);
  }
  let rightBottom = ty - pt(title.sizePt * 1.1) + 1.2;
  const rightRoom = Math.max(rightW, rightNeed, titleRoom);

  if (spec.docNoText) {
    const noPt = fitSize(doc, spec.docNoText, spec.docNoPt, LETTERHEAD_PT.meta, rightRoom, 'bold');
    font(doc, noPt, 'bold');
    const baseline = rightBottom - 1.2 + pt(noPt) + 2.5;
    doc.text(spec.docNoText, rightEdge, baseline, { align: 'right' });
    rightW = Math.max(rightW, Math.min(rightRoom, doc.getTextWidth(spec.docNoText)));
    rightBottom = baseline + 1.2;
  }

  font(doc, LETTERHEAD_PT.meta);
  let firstSub = true;
  for (const sub of spec.subLines) {
    for (const piece of doc.splitTextToSize(sub, rightRoom) as string[]) {
      const baseline = rightBottom - 1.2 + pt(LETTERHEAD_PT.meta) + (firstSub ? 2 : 0.8);
      firstSub = false;
      doc.text(piece, rightEdge, baseline, { align: 'right' });
      rightW = Math.max(rightW, doc.getTextWidth(piece));
      rightBottom = baseline + 1.2;
    }
  }

  if (spec.writeInBoxLabel) {
    const BOX_W = 38;
    const BOX_H = 9;
    const boxTop = rightBottom + 2;
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(0.25);
    doc.rect(rightEdge - BOX_W, boxTop, BOX_W, BOX_H, 'S');
    font(doc, LETTERHEAD_PT.min);
    doc.text(spec.writeInBoxLabel, rightEdge - BOX_W + 1.5, baselineOf(boxTop + 1, LETTERHEAD_PT.min));
    rightW = Math.max(rightW, BOX_W);
    rightBottom = boxTop + BOX_H;
  }

  const drawCompanyBlock = (x0: number, draw: boolean) => {
    const leftMaxW = Math.max(40, rightEdge - rightW - GUTTER - x0);
    const textX = x0;
    const put = (t: string, x: number, yy: number) => { if (draw) doc.text(t, x, yy); };
    const companyPt = fitSize(doc, name, LETTERHEAD_PT.company, LETTERHEAD_PT.companyMin, leftMaxW, 'bold');
    font(doc, companyPt, 'bold');
    let y = baselineOf(T, companyPt);
    put(name, textX, y);

    font(doc, LETTERHEAD_PT.meta);
    if (COMPANY.reg) {
      y += 2 + pt(LETTERHEAD_PT.meta);
      put(COMPANY.reg, textX, y);
    }

    const addressLines = doc.splitTextToSize(
      COMPANY.addressLines.map((l) => l.trim()).filter(Boolean).join(' '), leftMaxW,
    ) as string[];
    let first = true;
    for (const line of addressLines) {
      y += first ? 2 + pt(LETTERHEAD_PT.meta) : pt(LETTERHEAD_PT.meta * LINE);
      first = false;
      put(line, textX, y);
    }

    const cs = [COMPANY.csPhone || COMPANY.phone, COMPANY.csEmail || COMPANY.email]
      .map((v) => (v || '').trim())
      .filter(Boolean);
    if (cs.length > 0) {
      const label = 'Customer Service';
      const labelW = doc.getTextWidth(label) + 2;
      const valueW = Math.max(30, leftMaxW - labelW);
      const oneLine = cs.join('  ·  ');
      const csRows: Array<[number, string]> = doc.getTextWidth(oneLine) <= valueW
        ? [[textX + labelW, oneLine]]
        : cs.map((v, i) => [i > 0 && doc.getTextWidth(v) > valueW ? textX : textX + labelW, v]);
      csRows.forEach(([x, text], i) => {
        y += i === 0 ? 2 + pt(LETTERHEAD_PT.meta) : pt(LETTERHEAD_PT.meta * LINE);
        if (i === 0) put(label, textX, y);
        put(text, x, y);
      });
    }
    return { y, companyPt, leftMaxW };
  };

  let logoBottom = 0;
  if (logo && logoBox) {
    const blockBottom = drawCompanyBlock(textX, false).y + 1.2;
    const logoTop = T + Math.max(1, (blockBottom - T - logoBox.h) / 2);
    try {
      doc.addImage(logo.dataUrl, logo.format, M + (LETTERHEAD_LOGO_BOX.w - logoBox.w) / 2, logoTop, logoBox.w, logoBox.h);
      logoBottom = logoTop + logoBox.h;
    } catch {
      textX = M;
    }
  }
  const { y, companyPt, leftMaxW } = drawCompanyBlock(textX, true);

  const ruleY = Math.max(y + 1.2, rightBottom, logoBottom) + 5;
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(LETTERHEAD_RULE);
  doc.line(M, ruleY, pageW - M, ruleY);
  return { ruleY, companyPt, titleLines: title.lines, leftMaxW };
}

/** "Label : value", the approved letterhead's number line (DO: "No. : HC-DO-…"). */
export const letterheadLine = (label: string, value: string): string => `${label} : ${value}`;
