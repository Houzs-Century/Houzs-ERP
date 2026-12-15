// ----------------------------------------------------------------------------
// eventCommissionPdf — Event Commission on paper, from eventCommissionExport
// (owner 2026-11-16: 导出的效果不满意 — 排版): landscape A4 on the shared letterhead
// (it went to A3 at 6.5 pt once a table passed eight columns, every column the
// same width), each table under its title with the columns its reader has
// showing, each as wide as what is in it; a salesperson's name over their lines,
// their subtotal shaded, the total shaded darker over a rule; for each salesperson
// in turn, each from a new page under their name, on every page that is theirs.
// "Page n of m" at the foot.
// A table's last lines stay with its total (owner 2026-12-15: 要整齐的): no page
// opens on a total alone, and a table that would leave only those lines for the
// next page goes there whole, under its title. They print as the table's foot,
// which the library never breaks over two pages: so few lines, and short ones.
// ----------------------------------------------------------------------------

import { __createTable, __drawTable, type Row, type Table } from 'jspdf-autotable';
import type { ExportCell } from '../../components/dataTableLineExport';
import { fmtDocDate, type PdfAction } from '../../vendor/scm/lib/pdf-common';
import { LISTING_BOTTOM, LISTING_CELL, LISTING_MARGIN, closeListing, listingDress, openListing, type Rgb } from '../../vendor/scm/lib/listing-pdf';
import type { EcBlock, EcColumn, EcRowKind, EcSection } from './eventCommissionExport';
import { fmtRm } from './eventCommissionModel';

/** A cell as printed: money in Finance's bracketed format, a day year first. Words in a
    date column — a table's foot label when its first column is a date — print as they are. */
export const ecPrintedText = (c: EcColumn, v: ExportCell): string => {
  if (v == null || v === '') return '';
  if (typeof v === 'number' && c.format === 'money') return fmtRm(Math.round(v * 100));
  if (c.format === 'date' && /^\d{4}[-/]\d{2}[-/]\d{2}/.test(String(v))) return fmtDocDate(String(v));
  return String(v);
};

export type EcPrintedCell = string | { content: string; colSpan: number };
/** A block exactly as printed — pure, so a test reads the cells without a PDF: a line's
    empty cell a dash; a salesperson's name across the row; a foot's empty cells blank. */
export function ecPrintedBlock(b: EcBlock): { head: string[]; body: EcPrintedCell[][]; kinds: EcRowKind[]; right: boolean[] } {
  return {
    head: b.columns.map((c) => c.label),
    body: b.rows.map((row): EcPrintedCell[] => {
      if (row.kind === 'group') return [{ content: row.cells.find((v) => v != null && v !== '')?.toString() ?? '', colSpan: Math.max(1, b.columns.length) }];
      return b.columns.map((c, i) => {
        const t = ecPrintedText(c, row.cells[i] ?? null);
        return t === '' && (row.kind === 'row' || row.kind === 'memo' || row.kind === 'inner') ? '–' : t;
      });
    }),
    kinds: b.rows.map((row) => row.kind),
    right: b.columns.map((c) => c.align === 'right'),
  };
}

const FILL: Partial<Record<EcRowKind, Rgb>> = { subtotal: [241, 242, 238], total: [227, 230, 224] };
const fontFor = (columns: number): number => (columns <= 9 ? 7.5 : columns <= 13 ? 7 : 6.5);
const TOP = 16;
const HEADING_HEIGHT = 8;
const TITLE_HEIGHT = 4;
const NOTE_LINE = 3.4;
const KEPT_WITH_TOTAL = { lines: 3, mm: 40 };
const tallOf = (rows: readonly Row[]): number => rows.reduce((mm, r) => mm + r.height, 0);

function keepLastLinesTogether(table: Table): void {
  let kept = 1;
  while (kept <= KEPT_WITH_TOTAL.lines && kept < table.body.length && tallOf(table.body.slice(-kept - 1)) <= KEPT_WITH_TOTAL.mm) kept += 1;
  table.foot.push(...table.body.splice(-kept));
}

/** `title`: the letterhead's, e.g. EVENT COMMISSION; 2990's Commission prints with the same writer. */
export async function generateEcPdf(sections: readonly EcSection[], opts: {
  title: string; meta: Array<{ label: string; value: string }>; subtitle: string; fileName: string; action?: PdfAction;
}): Promise<void> {
  const { doc, startY } = await openListing(opts.title, opts.meta, opts.subtitle, sections);
  const pageH = doc.internal.pageSize.getHeight();
  const bottom = pageH - LISTING_BOTTOM;
  const width = doc.internal.pageSize.getWidth() - LISTING_MARGIN * 2;
  let y = startY;
  sections.forEach((s, si) => {
    const putHeading = (): void => {
      if (!s.heading) return;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(12); doc.setTextColor(0);
      doc.text(s.heading, LISTING_MARGIN, y + 2);
      y += HEADING_HEIGHT;
    };
    const newPage = (): void => { doc.addPage(); y = TOP; putHeading(); };
    const newPageStart = TOP + (s.heading ? HEADING_HEIGHT : 0);
    if (s.newPage && si > 0) newPage(); else putHeading();
    s.blocks.forEach((b, bi) => {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
      const note = b.note ? doc.splitTextToSize(b.note, width) as string[] : [];
      const p = ecPrintedBlock(b);
      const dress = listingDress(fontFor(b.columns.length));
      const table = __createTable(doc, {
        ...dress,
        ...(s.heading ? { margin: { ...dress.margin, top: newPageStart } } : {}),
        willDrawPage: (d) => { if (d.pageNumber > 1) { y = TOP; putHeading(); } },
        head: [p.head],
        body: p.body,
        tableWidth: b.narrow ? 'wrap' : 'auto',
        columnStyles: Object.fromEntries(p.right.map((right, i) => [i, { halign: right ? 'right' : 'left' }])),
        didParseCell: (d) => {
          if (d.section === 'head') { d.cell.styles.halign = p.right[d.column.index] ? 'right' : 'left'; return; }
          const kind = p.kinds.at(d.row.index);
          if (!kind) return;
          if (kind === 'group') { d.cell.styles.halign = 'left'; d.cell.styles.cellPadding = { ...LISTING_CELL, top: 3 }; }
          if (kind === 'group' || kind === 'subtotal' || kind === 'total') d.cell.styles.fontStyle = 'bold';
          if (kind === 'memo') d.cell.styles.textColor = 110;
          if ((kind === 'memo' || kind === 'inner') && d.column.index === 0) d.cell.styles.cellPadding = { ...LISTING_CELL, left: 4.5 };
          const fill = FILL[kind];
          if (fill) d.cell.styles.fillColor = fill;
          if (kind === 'total') d.cell.styles.lineWidth = { top: 0.3, right: 0, bottom: 0, left: 0 };
        },
      });
      keepLastLinesTogether(table);
      const above = (b.title ? TITLE_HEIGHT : 0) + note.length * NOTE_LINE + tallOf(table.head);
      const opening = above + tallOf([...table.body.slice(0, 1), ...table.foot]);
      const closing = tallOf([...table.body.slice(-1), ...table.foot]);
      const whole = above + tallOf([...table.body, ...table.foot]);
      const fitsOnlyOnANewPage = (mm: number): boolean => y + mm > bottom && newPageStart + mm <= bottom;
      const onlyItsLastLinesSpill = y + whole - closing <= bottom && fitsOnlyOnANewPage(whole);
      if (y > pageH - 40 || (bi > 0 && (fitsOnlyOnANewPage(opening) || onlyItsLastLinesSpill))) newPage();
      if (b.title) {
        doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5); doc.setTextColor(0);
        doc.text(b.title, LISTING_MARGIN, y);
        y += TITLE_HEIGHT;
      }
      if (note.length > 0) {
        doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(90);
        doc.text(note, LISTING_MARGIN, y);
        doc.setTextColor(0);
        y += note.length * NOTE_LINE;
      }
      table.settings.startY = y;
      __drawTable(doc, table);
      y = (table.finalY ?? y) + 7;
    });
    for (const note of s.notes) {
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5);
      const lines = doc.splitTextToSize(note, width) as string[];
      if (y + lines.length * NOTE_LINE > pageH - 14) newPage();
      doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(90);
      doc.text(lines, LISTING_MARGIN, y);
      doc.setTextColor(0);
      y += lines.length * NOTE_LINE + 2;
    }
  });
  closeListing(doc, opts.fileName, opts.action);
}
