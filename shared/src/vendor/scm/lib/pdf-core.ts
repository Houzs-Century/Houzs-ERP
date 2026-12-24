
import { fmtDate, fmtDateTime, fmtMoneySen } from '@2990s/shared';
import { pdfHost, type PdfLogo } from './pdf-host';
import { drawDocLetterhead, letterheadLine, LETTERHEAD_PT } from './doc-letterhead';

export const COMPANY = {
  get name(): string { return pdfHost().letterhead().name; },
  get reg(): string { return pdfHost().letterhead().reg; },
  get addressLines(): string[] { return pdfHost().letterhead().addressLines; },
  get phone(): string { return pdfHost().letterhead().phone; },
  get email(): string { return pdfHost().letterhead().email; },
  get website(): string { return pdfHost().letterhead().website; },
  get csPhone(): string { return pdfHost().letterhead().csPhone; },
  get csEmail(): string { return pdfHost().letterhead().csEmail; },
  get portalLabel(): string { return pdfHost().letterhead().portalLabel; },
};

/* ── CJK-safe text ─────────────────────────────────────────────────────
   jspdf paints the built-in helvetica through WinAnsiEncoding (jspdf 2.5.2
   jspdf.node.js:1617). Its Unicode→WinAnsi table (:26984) knows exactly the 27
   codepoints listed below — and nothing else above U+00FF — folding each down
   to one byte. For ANY other codepoint above U+00FF, to8bitStream re-encodes
   the WHOLE STRING to UCS-2BE
   (:3442-3447 → :3465-3480), which WinAnsi then paints one byte per glyph — so
   a single character corrupts its ENTIRE field, the English part included:
   "陈大文 Sdn Bhd" prints as "–HY'e‡" plus a NUL-interleaved tail. This is not
   theoretical for punctuation either — a fullwidth "（" (U+FF08) is what a
   Chinese IME emits, and it reaches live delivery addresses.

   jspdf cannot warn: the throw at :3470 needs a codepoint above 16 bits and
   charCodeAt() never returns one, so the corruption is silent end-to-end.

   Fix: a document that carries such a codepoint embeds a Noto Sans SC subset
   and is drawn through it. A document that carries none fetches nothing and is
   byte-identical to before — which is why the 27 must be excluded rather than
   testing `> 0xFF`: the em dash every "Tax  —" row prints is one of them, so
   the crude test would make EVERY document pay the download. */
const WINANSI_ABOVE_LATIN1 = new Set([
  0x0152, 0x0153, 0x0160, 0x0161, 0x0178, 0x017d, 0x017e, 0x0192, 0x02c6, 0x02dc,
  0x2013, 0x2014, 0x2018, 0x2019, 0x201a, 0x201c, 0x201d, 0x201e, 0x2020, 0x2021,
  0x2022, 0x2026, 0x2030, 0x2039, 0x203a, 0x20ac, 0x2122,
]);

const PAPER_FOLDS: ReadonlyArray<[RegExp, string]> = [
  [/→/g, '->'], [/←/g, '<-'], [/−/g, '-'], [/≈/g, '~'], [/\u0131/g, 'i'],
  [/[ -   　]/g, ' '], [/[​-‏⁠﻿]/g, ''],
];
export const paperText = (s: string): string => PAPER_FOLDS.reduce((acc, [re, to]) => acc.replace(re, to), s);

const isHanzi = (cp: number): boolean =>
  (cp >= 0x3400 && cp <= 0x4dbf) ||
  (cp >= 0x4e00 && cp <= 0x9fff) ||
  (cp >= 0xf900 && cp <= 0xfaff);

const CJK_FAMILY = 'NotoSansSC';

/* Two subsets, because the two cases cost 20x apart and the cheap one is the
   common one. `punct` (~52 kB/face) carries Latin + the 27 above + CJK
   punctuation — enough for an address that only picked up a stray "（" from an
   IME. `hanzi` (~1.1 MB/face) adds GB2312 level 1 (3755 hanzi, ~99.5% of modern
   text) for documents with real Chinese. Both are fetched only when a document
   needs them, then browser-cached.
   /fonts/* is served immutable for a year, so the name carries the first 8 hex
   of the file's sha256: #4705 regenerated these in place and browsers that had
   printed before kept the old subset and still refused KŌRI (2026-10-20).
   pdf-font-names.test.ts fails if a face's bytes change without a new name. */
type CjkTier = 'punct' | 'hanzi';
export type FontAssetUrl = `/fonts/${string}.ttf`;
export const TIER_FACES: Record<CjkTier, Record<'normal' | 'bold', FontAssetUrl>> = {
  punct: { normal: '/fonts/noto-sans-sc-punct-400.620dd6b3.ttf', bold: '/fonts/noto-sans-sc-punct-700.1c0db80c.ttf' },
  hanzi: { normal: '/fonts/noto-sans-sc-hanzi-400.9f7451f3.ttf', bold: '/fonts/noto-sans-sc-hanzi-700.7f9ab99f.ttf' },
};

const CJK_FETCH_FAILED =
  'This document has Chinese text and the Chinese font could not be loaded — please check your connection and try again.';
/* Not worded as "Chinese": the same guard catches anything helvetica can't
   paint that the subset doesn't carry either — a traditional 陳, a rare given
   name, an emoji someone pasted into a remark. */
const glyphMissing = (cps: readonly number[]): string =>
  `This document has a character we cannot print yet (${cps.slice(0, 5).map((cp) => `"${String.fromCodePoint(cp)}" U+${cp.toString(16).toUpperCase()}`).join(', ')}), so the PDF was not created. Remove it from the document and try again.`;

const addCodepoints = (s: string, into: Set<number>): void => {
  for (const ch of paperText(s)) {
    const cp = ch.codePointAt(0);
    if (cp != null && cp > 0xff && !WINANSI_ABOVE_LATIN1.has(cp)) into.add(cp);
  }
};

const collectCodepoints = (value: unknown, into: Set<number>, depth = 0): void => {
  if (value == null || depth > 8) return;
  if (typeof value === 'string') { addCodepoints(value, into); return; }
  if (Array.isArray(value)) { for (const v of value) collectCodepoints(v, into, depth + 1); return; }
  if (value instanceof Map) {
    for (const [k, v] of value) { collectCodepoints(k, into, depth + 1); collectCodepoints(v, into, depth + 1); }
    return;
  }
  if (value instanceof Set) { for (const v of value) collectCodepoints(v, into, depth + 1); return; }
  if (typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) collectCodepoints(v, into, depth + 1);
  }
};


const tierMemo = new Map<CjkTier, Promise<Record<'normal' | 'bold', string>>>();
const loadTier = (tier: CjkTier): Promise<Record<'normal' | 'bold', string>> => {
  let inflight = tierMemo.get(tier);
  if (!inflight) {
    inflight = (async () => {
      const [normal, bold] = await Promise.all([
        pdfHost().fontFace(TIER_FACES[tier].normal),
        pdfHost().fontFace(TIER_FACES[tier].bold),
      ]);
      return { normal, bold };
    })();
    inflight.catch(() => tierMemo.delete(tier));
    tierMemo.set(tier, inflight);
  }
  return inflight;
};

const docTiers = new WeakMap<object, Set<CjkTier>>();
const docShimmed = new WeakSet<object>();
const docFolded = new WeakSet<object>();

const foldPaperTextOnDoc = (doc: import('jspdf').jsPDF): void => {
  if (docFolded.has(doc)) return;
  const fold = <T>(t: T): T =>
    (typeof t === 'string' ? paperText(t)
      : Array.isArray(t) ? t.map((x) => (typeof x === 'string' ? paperText(x) : x))
        : t) as T;
  const text = doc.text.bind(doc);
  doc.text = ((t: string | string[], ...rest: unknown[]) =>
    (text as (...a: unknown[]) => unknown)(fold(t), ...rest)) as typeof doc.text;
  const split = doc.splitTextToSize.bind(doc);
  doc.splitTextToSize = ((t: string, ...rest: unknown[]) =>
    (split as (...a: unknown[]) => unknown)(fold(t), ...rest)) as typeof doc.splitTextToSize;
  const width = doc.getTextWidth.bind(doc);
  doc.getTextWidth = (t: string) => width(fold(t));
  const unitWidth = doc.getStringUnitWidth.bind(doc);
  doc.getStringUnitWidth = ((t: string, ...rest: unknown[]) =>
    (unitWidth as (...a: unknown[]) => number)(fold(t), ...rest)) as typeof doc.getStringUnitWidth;
  docFolded.add(doc);
};

/**
 * Make `doc` safe for any non-WinAnsi text in `payload` (plus the branding
 * letterhead, which is owner-editable and read straight from the cache here).
 *
 * No-op — and no fetch — when the document is pure WinAnsi, which is almost all
 * of them. Otherwise embeds the subset the document needs and redirects the
 * generators' 'helvetica' onto it. THROWS rather than draw text it knows will
 * come out corrupted.
 */
export async function ensurePdfCjkFont(
  doc: import('jspdf').jsPDF,
  payload: unknown,
): Promise<void> {
  const needed = new Set<number>();
  for (const s of [COMPANY.name, COMPANY.reg, ...COMPANY.addressLines, COMPANY.phone,
    COMPANY.email, COMPANY.website, COMPANY.portalLabel]) addCodepoints(s, needed);
  collectCodepoints(payload, needed);
  foldPaperTextOnDoc(doc);
  if (needed.size === 0) return;

  const tier: CjkTier = [...needed].some(isHanzi) ? 'hanzi' : 'punct';
  const seen = docTiers.get(doc) ?? new Set<CjkTier>();
  if (!seen.has(tier)) {
    let faces: Record<'normal' | 'bold', string>;
    try {
      faces = await loadTier(tier);
    } catch {
      throw new Error(CJK_FETCH_FAILED);
    }
    for (const style of ['normal', 'bold'] as const) {
      const vfs = `${CJK_FAMILY}-${tier}-${style}.ttf`;
      doc.addFileToVFS(vfs, faces[style]);
      doc.addFont(vfs, CJK_FAMILY, style);
    }
    seen.add(tier);
    docTiers.set(doc, seen);
  }

  /* The subset itself is the source of truth for what we can paint: jspdf parses
     the embedded TTF's cmap, so ask it rather than trusting our charset list. A
     name outside GB2312 level 1 (a traditional 陳, a rare given name) would
     otherwise print as a blank box — silent corruption again, just quieter. */
  doc.setFont(CJK_FAMILY, 'normal');
  const codeMap = doc.getFont().metadata?.cmap?.unicode?.codeMap as
    | Record<number, number>
    | undefined;
  const missing = [...needed].filter((cp) => codeMap?.[cp] === undefined);
  if (missing.length > 0) throw new Error(glyphMissing(missing));

  if (!docShimmed.has(doc)) {
    const inner = doc.setFont.bind(doc);
    doc.setFont = (family: string, style?: string, weight?: string | number) => {
      if (typeof family !== 'string' || family.toLowerCase() !== 'helvetica') {
        return inner(family, style, weight);
      }
      const upright = style === 'italic' ? 'normal' : style === 'bolditalic' ? 'bold' : style;
      return inner(CJK_FAMILY, upright, weight);
    };
    docShimmed.add(doc);
  }
}

const ONES = [
  'ZERO', 'ONE', 'TWO', 'THREE', 'FOUR', 'FIVE', 'SIX', 'SEVEN', 'EIGHT', 'NINE',
  'TEN', 'ELEVEN', 'TWELVE', 'THIRTEEN', 'FOURTEEN', 'FIFTEEN', 'SIXTEEN',
  'SEVENTEEN', 'EIGHTEEN', 'NINETEEN',
] as const;
const TENS = [
  '', '', 'TWENTY', 'THIRTY', 'FORTY', 'FIFTY', 'SIXTY', 'SEVENTY', 'EIGHTY', 'NINETY',
] as const;

const below1000ToWords = (n: number): string => {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const r = n % 100;
  if (h > 0) parts.push(`${ONES[h]} HUNDRED`);
  if (r >= 20) {
    const t = TENS[Math.floor(r / 10)];
    const o = r % 10;
    parts.push(o > 0 ? `${t}-${ONES[o]}` : (t as string));
  } else if (r > 0) {
    parts.push(ONES[r] as string);
  }
  return parts.join(' ');
};

/** Spell a non-negative integer in English words (caps), up to billions. */
export const intToWords = (n: number): string => {
  const v = Math.max(0, Math.floor(n));
  if (v === 0) return 'ZERO';
  const scales: Array<[number, string]> = [
    [1_000_000_000, 'BILLION'],
    [1_000_000, 'MILLION'],
    [1_000, 'THOUSAND'],
  ];
  const parts: string[] = [];
  let rest = v;
  for (const [div, label] of scales) {
    if (rest >= div) {
      parts.push(`${below1000ToWords(Math.floor(rest / div))} ${label}`);
      rest %= div;
    }
  }
  if (rest > 0) parts.push(below1000ToWords(rest));
  return parts.join(' ');
};

/** Sen amount → "RINGGIT MALAYSIA … AND SEN … ONLY" (AutoCount footer). */
export const amountInWordsMyr = (centi: number | null | undefined): string => {
  const v = Math.max(0, Math.round(centi ?? 0));
  const rm = Math.floor(v / 100);
  const sen = v % 100;
  const senPart = sen > 0 ? ` AND SEN ${intToWords(sen)}` : '';
  return `RINGGIT MALAYSIA ${intToWords(rm)}${senPart} ONLY`;
};

export const warehousePrintName = (h: { warehouse_name?: string | null; warehouse_code?: string | null }): string | null =>
  (h.warehouse_name ?? '').trim() || (h.warehouse_code ?? '').trim() || null;

export const fmtRm = (centi: number | null, currency = 'MYR'): string => fmtMoneySen(centi, currency);

/** Document date → "31/05/2026". Null-safe ("—"). Delegates to the shared
 *  {@link fmtDate} so PDFs and the SPA share ONE date format (no 2nd source). */
export const fmtDocDate = (d: string | null | undefined): string => fmtDate(d);

/** Generated-stamp timestamp → "31/05/2026, 11:20 AM". */
export const fmtDocStamp = (d: Date = new Date()): string => fmtDateTime(d);

/* ── Shared line-item table look (owner 2026-08-07) ──────────────────────────
   Printed documents carry NO decorative fills: no near-black header band, no
   zebra striping. Both are ink the reader doesn't need, and both read as
   smudges once a sheet has been photocopied or faxed — which is what happens
   to a Delivery Order. Structure comes from rules instead: a hairline between
   rows, a heavier rule above and below the header.

   Spread these into autoTable rather than copying the values, so the eight
   documents cannot drift apart again:

     theme: 'plain',
     styles: { ...DOC_TABLE_STYLES, fontSize: 8.5 },
     headStyles: DOC_TABLE_HEAD_STYLES,

   Fills that carry MEANING are not covered by this and must stay — the
   Amendment's red/green added-vs-removed rows are information, not decoration.
*/
export const DOC_TABLE_STYLES = {
  cellPadding: 2,
  valign: 'top' as const,
  lineColor: [120, 120, 120] as [number, number, number],
  lineWidth: 0.1,
};

export const DOC_TABLE_HEAD_STYLES = {
  fontStyle: 'bold' as const,
  lineWidth: { top: 0.4, bottom: 0.4 } as never,
};

/** The document header: the approved letterhead (doc-letterhead.ts) with this
 *  document's title, its number (`docNo`, null for a listing or report) and its
 *  own right-hand lines. Returns the y the body starts at. */
export function drawHeader(
  doc: import('jspdf').jsPDF,
  opts: {
    docTitle: string;
    docNo: { label: string; value: string } | null;
    rightMeta: Array<{ label: string; value: string }>;
    logo?: PdfLogo | null;
  },
): number {
  const lineWidth = doc.getLineWidth();
  const { ruleY } = drawDocLetterhead(doc, {
    title: opts.docTitle,
    docNoText: opts.docNo ? letterheadLine(opts.docNo.label, opts.docNo.value) : null,
    docNoPt: LETTERHEAD_PT.docNo,
    subLines: opts.rightMeta.map((m) => letterheadLine(m.label, m.value)),
    writeInBoxLabel: null,
    logo: opts.logo ?? null,
    margin: 14,
    top: 14,
  });
  doc.setLineWidth(lineWidth);
  doc.setDrawColor(180);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10);
  return ruleY + 4;
}

export function drawTwoColInfo(
  doc: import('jspdf').jsPDF,
  startY: number,
  leftTitle: string,
  rightTitle: string,
  leftLines: Array<string | null | undefined>,
  rightLines: Array<string | null | undefined>,
): number {
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 14;
  let y = startY;
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9);
  doc.text(leftTitle, margin, y);
  doc.text(rightTitle, pageW / 2, y);
  y += 4;
  doc.setFont('helvetica', 'normal');
  const lefts = leftLines.filter(Boolean) as string[];
  const rights = rightLines.filter(Boolean) as string[];
  const top = y;
  lefts.forEach((l, i) => doc.text(l, margin, top + i * 4));
  rights.forEach((l, i) => doc.text(l, pageW / 2, top + i * 4));
  return top + Math.max(lefts.length, rights.length, 1) * 4 + 4;
}

export function drawInfoColumns(
  doc: import('jspdf').jsPDF,
  startY: number,
  left: { title: string; rows: Array<[string, string | null | undefined]> },
  right: { title: string; rows: Array<[string, string | ReadonlyArray<string> | null | undefined]> },
  marginX = 14,
): number {
  const pageW = doc.internal.pageSize.getWidth();
  const margin = marginX;
  const midX = pageW / 2 + 2;
  const leftW = midX - margin - 6;
  const gutter = 20;
  const rValX = midX + 33;
  const rValW = pageW - margin - rValX;
  const lh = 4;

  doc.setFont('helvetica', 'bold'); doc.setFontSize(9);
  doc.text(left.title, margin, startY);
  doc.text(right.title, midX, startY);
  let ly = startY + 4.6;
  let ry = startY + 4.6;

  doc.setFontSize(8.5);
  for (const [label, value] of left.rows) {
    const v = (value ?? '').toString().trim();
    if (!v) continue;
    doc.setFont('helvetica', 'normal');
    if (label) {
      doc.setTextColor(110); doc.text(label, margin, ly); doc.setTextColor(0);
      const wrapped = doc.splitTextToSize(v, leftW - gutter) as string[];
      doc.text(wrapped, margin + gutter, ly);
      ly += Math.max(1, wrapped.length) * lh;
    } else {
      const wrapped = doc.splitTextToSize(v, leftW) as string[];
      doc.text(wrapped, margin, ly);
      ly += Math.max(1, wrapped.length) * lh;
    }
  }
  for (const [label, value] of right.rows) {
    if (Array.isArray(value)) {
      const parts = value.map((p) => p.trim()).filter(Boolean);
      if (!parts.length) continue;
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(110); doc.text(label, midX, ry); doc.setTextColor(0);
      parts.forEach((p, i) => {
        const wrapped = doc.splitTextToSize(`${i === 0 ? ':' : ' '} ${p}`, rValW) as string[];
        doc.text(wrapped, rValX, ry);
        ry += Math.max(1, wrapped.length) * lh;
      });
      continue;
    }
    const v = (value ?? '').toString().trim();
    if (!v) continue;
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(110); doc.text(label, midX, ry); doc.setTextColor(0);
    const wrapped = doc.splitTextToSize(`: ${v}`, rValW) as string[];
    doc.text(wrapped, rValX, ry);
    ry += Math.max(1, wrapped.length) * lh;
  }
  return Math.max(ly, ry) + 4;
}

export function drawSignatureBoxes(
  doc: import('jspdf').jsPDF,
  startY: number,
  leftLabel: string,
  rightLabel: string,
): number {
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 14;
  let ty = startY;
  if (ty > 240) { doc.addPage(); ty = margin; }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(9);
  doc.text(leftLabel, margin, ty);
  doc.text(rightLabel, pageW / 2 + 5, ty);
  ty += 2;
  doc.setLineDashPattern([1.5, 1.5], 0);
  doc.setDrawColor(120);
  doc.rect(margin, ty, (pageW - margin * 2) / 2 - 5, 22);
  doc.rect(pageW / 2 + 5, ty, (pageW - margin * 2) / 2 - 5, 22);
  doc.setLineDashPattern([], 0);
  return ty + 28;
}

 
const ILLEGAL_IN_FILENAME = /[\x00-\x1f\x7f<>:"/\\|?*]+/g;
export const docPageLabel = (page: number, startPage: number, pageCount: number): string =>
  `Page ${page - startPage + 1} of ${pageCount - startPage + 1}`;

export const safeName = (s: string, maxLen = 32): string => {
  const cleaned = (s || '')
    .replace(ILLEGAL_IN_FILENAME, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .replace(/[\s-]+$/, '');
  return cleaned || 'doc';
};

/** The lines of a multi-line setting: trimmed, blank lines dropped. */
export const settingLines = (text: string | null | undefined): string[] =>
  String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

/** Where to pay (Settings › Branding, per company): a titled block of the
    lines as typed; nothing when blank. Moves to a fresh page when the block
    would not clear the foot. Returns the next y. */
export function drawPaymentDetails(doc: import('jspdf').jsPDF, y: number, text: string | null | undefined, marginX = 14): number {
  const lines = settingLines(text);
  if (lines.length === 0) return y;
  const pageH = doc.internal.pageSize.getHeight();
  const need = 6 + lines.length * 4;
  if (y + need > pageH - 40) { doc.addPage(); y = marginX; }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(0);
  doc.text('PAYMENT DETAILS', marginX, y);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5);
  doc.text(lines, marginX, y + 4);
  return y + 4 + lines.length * 4 + 2;
}

/** Terms & conditions (Settings › Branding): one term per line, numbered and
    wrapped; nothing when blank. Returns the next y. */
export function drawTermsBlock(doc: import('jspdf').jsPDF, y: number, text: string | null | undefined, marginX = 14): number {
  const terms = settingLines(text);
  if (terms.length === 0) return y;
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
  const wrapped = terms.map((t, i) => doc.splitTextToSize(`${i + 1}. ${t}`, pageW - marginX * 2) as string[]);
  const need = 6 + wrapped.reduce((sum, w) => sum + w.length * 3.2 + 0.8, 0);
  if (y + need > pageH - 40) { doc.addPage(); y = marginX; }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(8); doc.setTextColor(0);
  doc.text('TERMS & CONDITIONS', marginX, y);
  y += 4;
  doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(110);
  for (const w of wrapped) { doc.text(w, marginX, y); y += w.length * 3.2 + 0.8; }
  doc.setTextColor(0);
  return y + 2;
}
