// ----------------------------------------------------------------------------
// report-sheet-pdf — a Finance report's sheet on paper, the way the screen
// draws it (owner 2026-09-19: export 出来 … pdf 不好看，就应该和原本的一样): the
// shared letterhead, the title and period, the same columns and rows — a
// block title bold, a category bold, an account row indented by its depth,
// an unassigned row italic, a total row shaded with a rule above, a
// subtotal (net) row shaded darker with a heavier rule — the screen's own
// shades. On By month a % that rides beside its amount prints BESIDE it in
// the same cell, small and grey, exactly as the screen has it (owner
// 2026-09-20: 百分比应该在数字旁边而不是下面). The paper grows with the table
// rather than the type shrinking: portrait A4 for a narrow statement,
// landscape A4 past four figure columns, landscape A3 past eight — so 累计
// and twelve months read at the same size as six. A figure never breaks over
// lines (owner 2026-12-21, the Cash Flow's forecast): a column too narrow for
// its widest figure takes the paper up a size, and past A3 the columns print in
// parts, one after another, the names again beside each and a month never parted.
// ----------------------------------------------------------------------------

import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  DOC_TABLE_HEAD_STYLES, DOC_TABLE_STYLES, deliverPdf, drawHeader, ensurePdfCjkFont, fmtDocStamp, type PdfAction,
} from './pdf-common';
import { fmtSenPlain } from '../../../../../shared/src/vendor/shared/format';
import { sheetText, sheetWithTotalsBelow, type ReportSheet, type SheetRow, type SheetRowKind, type SheetTable } from './report-sheet';
import { PDF_COMPRESS } from '../../../../../shared/src/vendor/scm/lib/pdf-options';

/** A printed column: which sheet columns it carries (an amount and the % beside it), whether
    a rule follows it, the heading it shares with the columns beside it, and the columns it
    stays on one sheet of paper with. */
export type PrintedColumn = { label: string; cols: number[]; edge: boolean; group?: string; keep?: string; align?: 'left' | 'right' };

/** The columns as printed: a % that rides beside an amount merges into its cell. */
export const printedColumns = (t: SheetTable): PrintedColumn[] => {
  const out: PrintedColumn[] = [];
  t.columns.forEach((c, i) => {
    if (c.beside && out.length > 0) {
      const last = out[out.length - 1];
      last.cols.push(i);
      if (c.edge) last.edge = true;
      return;
    }
    out.push({ label: c.label, cols: [i], edge: Boolean(c.edge), ...(c.group ? { group: c.group } : {}), ...(c.keep ? { keep: c.keep } : {}), ...(c.align ? { align: c.align } : {}) });
  });
  return out;
};

const alignOf = (pc: PrintedColumn): 'left' | 'right' => (pc.align === 'left' ? 'left' : 'right');
/** A cell as autoTable takes it: its text, or its text running across columns or rows. */
export type PrintedCell = string | { content: string; colSpan?: number; rowSpan?: number; styles?: { halign: 'center' | 'left' } };

/** The table exactly as printed — pure, so a test reads it without a PDF.
    `head` is the columns' names; `headRows` the header as printed — that one row, or,
    where columns share a heading (the Cash Flow's month over Settlement | Deposit), the
    headings over their columns and the names under them. `body` is each cell's text (an
    amount alone where a % rides beside it; a figure running across columns, centred, as
    one cell); `beside` is that %, drawn small and grey to the amount's right, or null. */
export function printedTable(t: SheetTable, fmt: (sen: number) => string = fmtSenPlain): {
  head: string[]; headRows: PrintedCell[][]; body: PrintedCell[][]; beside: Array<Array<string | null>>; printed: PrintedColumn[];
} {
  const printed = printedColumns(t);
  const head = [t.labelHeader ?? '', ...printed.map((p) => p.label)];
  const cellText = (r: SheetRow, ci: number): string => sheetText(t.columns[ci]!, r.cells[ci] ?? null, fmt);
  const printedAt = new Map<number, number>();
  printed.forEach((p, pi) => p.cols.forEach((ci) => printedAt.set(ci, pi)));
  const body = t.rows.map((r): PrintedCell[] => {
    if (r.cells.length === 0) return [r.label, ...printed.map(() => '')];
    const runs = new Map<number, number>();
    for (const [at, n] of Object.entries(r.spans ?? {})) {
      const from = printedAt.get(Number(at));
      const to = printedAt.get(Number(at) + (n ?? 1) - 1);
      if (from !== undefined && to !== undefined && to > from) runs.set(from, to - from + 1);
    }
    const out: PrintedCell[] = [r.label];
    for (let pi = 0; pi < printed.length; pi += 1) {
      const text = cellText(r, printed[pi]!.cols[0]!);
      const n = runs.get(pi);
      if (n) { out.push({ content: text, colSpan: n, styles: { halign: 'center' } }); pi += n - 1; } else out.push(text);
    }
    return out;
  });
  const beside = t.rows.map((r) => [null, ...printed.map((p) => (r.cells.length === 0 || p.cols.length < 2 ? null : cellText(r, p.cols[1]!)))]);
  const columnHead = printed.some((p) => p.group) ? groupedHead(printed, t.labelHeader ?? '') : [head];
  const titleRow: PrintedCell[][] = t.title ? [[{ content: t.title, colSpan: printed.length + 1, styles: { halign: 'left' } }]] : [];
  return { head, headRows: [...titleRow, ...columnHead], body, beside, printed };
}

function groupedHead(printed: PrintedColumn[], name = ''): PrintedCell[][] {
  const top: PrintedCell[] = [{ content: name, rowSpan: 2 }];
  const under: PrintedCell[] = [];
  printed.forEach((p, i) => {
    if (!p.group) { top.push({ content: p.label, rowSpan: 2 }); return; }
    under.push(p.label);
    if (printed[i - 1]?.group === p.group) return;
    let n = 1;
    while (printed[i + n]?.group === p.group) n += 1;
    top.push({ content: p.group, colSpan: n, styles: { halign: 'center' } });
  });
  return [top, under];
}

export type PrintedStyle = { bold: boolean; italic: boolean; soft: boolean; fill: [number, number, number] | null; rule: number };

/** A row's dress on paper — the screen's own: bold, a fill, a rule above. */
export const printedStyle = (kind: SheetRowKind): PrintedStyle => {
  switch (kind) {
    case 'block': return { bold: true, italic: false, soft: false, fill: null, rule: 0 };
    case 'category': return { bold: true, italic: false, soft: false, fill: null, rule: 0 };
    case 'unassigned': return { bold: false, italic: true, soft: true, fill: null, rule: 0 };
    case 'total': return { bold: true, italic: false, soft: false, fill: [236, 238, 234], rule: 0.2 };
    case 'net': return { bold: true, italic: false, soft: false, fill: [227, 230, 224], rule: 0.4 };
    default: return { bold: false, italic: false, soft: false, fill: null, rule: 0 };
  }
};

/** The page a sheet prints on: portrait A4 for a narrow statement, landscape
    A4 once a table prints more than four figure columns, landscape A3 past
    eight — the paper grows, the type stays readable. */
export type PrintedPage = { format: 'a4' | 'a3'; orientation: 'portrait' | 'landscape'; fontSize: number; labelW: number };
const A4_WIDE: PrintedPage = { format: 'a4', orientation: 'landscape', fontSize: 7, labelW: 80 };
const A3_WIDE: PrintedPage = { format: 'a3', orientation: 'landscape', fontSize: 6.5, labelW: 70 };
export const pageFor = (sheet: ReportSheet): PrintedPage => {
  const widest = Math.max(0, ...sheet.tables.map((t) => printedColumns(t).length));
  if (widest <= 4) return { format: 'a4', orientation: 'portrait', fontSize: 8.5, labelW: Math.max(55, Math.min(110, 182 - widest * 30)) };
  return widest <= 8 ? A4_WIDE : A3_WIDE;
};
export const isLandscape = (sheet: ReportSheet): boolean => pageFor(sheet).orientation === 'landscape';

const MARGIN = 14;
const PAD = 1.5;
const WORD_MAX = 45;
const PAGE_W = { a4: { portrait: 210, landscape: 297 }, a3: { portrait: 297, landscape: 420 } } as const;
const roomOn = (page: PrintedPage): number => PAGE_W[page.format][page.orientation] - MARGIN * 2 - page.labelW;
const total = (ns: number[]): number => ns.reduce((sum, n) => sum + n, 0);

/** The width a text prints at, in mm, in the font the paper is printed in: the writer's own ruler, a plain one in a test. */
export type TextWidth = (text: string, bold: boolean, pt: number) => number;
/** What a printed column takes: `need` its widest figure (or word) with the padding round it, `slot` the room its % has in that. */
export type ColumnRoom = { need: number; slot: number };

/** What each printed column of a table takes so that no figure in it breaks over lines. */
export function columnRooms(t: SheetTable, fmt: (sen: number) => string, pt: number, width: TextWidth): ColumnRoom[] {
  const p = printedTable(t, fmt);
  const bold = t.rows.map((r) => printedStyle(r.kind).bold);
  const word = (text: string, isBold: boolean): number => Math.min(WORD_MAX, Math.max(0, ...text.split(/\s+/).map((w) => width(w, isBold, pt))));
  const rooms = p.printed.map((pc, i): ColumnRoom => ({
    need: word(pc.label, true) + PAD * 2,
    slot: pc.cols.length < 2 ? 0 : p.beside.reduce((w, row, ri) => (row[i + 1] ? Math.max(w, width(row[i + 1]!, bold[ri]!, pt - 1.5) + 1) : w), pt * 1.05),
  }));
  p.body.forEach((cells, ri) => {
    let at = 0;
    for (const cell of cells.slice(1)) {
      const { content, n } = typeof cell === 'string' ? { content: cell, n: 1 } : { content: cell.content, n: cell.colSpan ?? 1 };
      const across = rooms.slice(at, at + n);
      const text = t.columns[p.printed[at]!.cols[0]!]!.kind === 'text' ? word(content, bold[ri]!) : width(content, bold[ri]!, pt);
      const short = text + PAD * 2 + across[0]!.slot - (n > 1 ? total(across.map((c) => c.need)) : across[0]!.need);
      if (short > 0) for (const c of across) c.need += short / n;
      at += n;
    }
  });
  return rooms;
}

/** The widths columns print at in a room: equal while each has what it needs, else each its own need and
    the same share of what is left; null when they need more than the room. */
export const shareRoom = (needs: number[], room: number): number[] | null => {
  const each = room / needs.length;
  if (needs.every((n) => n <= each)) return needs.map(() => each);
  const spare = room - total(needs);
  return spare < 0 ? null : needs.map((n) => n + spare / needs.length);
};

type Span = { from: number; to: number };
/** The columns that print side by side on one sheet of paper: a month's under its heading, and those a
    figure runs across; a heading wider than the whole sheet gives way, a figure running across never. */
function blocksOf(t: SheetTable, printed: PrintedColumn[], needs: number[], room: number): Span[] {
  const run = printed.map((p) => t.rows.some((r) => Object.entries(r.spans ?? {}).some(([at, n]) => p.cols[0]! > Number(at) && p.cols[0]! < Number(at) + (n ?? 1))));
  const kept = printed.map((p, i) => {
    const mine = p.keep ?? p.group;
    const before = printed[i - 1];
    return mine !== undefined && before !== undefined && (before.keep ?? before.group) === mine;
  });
  const cut = ({ from, to }: Span, joined: (i: number) => boolean): Span[] => {
    const out: Span[] = [];
    for (let i = from; i < to; i += 1) {
      const last = out[out.length - 1];
      if (last && joined(i)) last.to = i + 1; else out.push({ from: i, to: i + 1 });
    }
    return out;
  };
  return cut({ from: 0, to: printed.length }, (i) => kept[i]! || run[i]!)
    .flatMap((b) => (total(needs.slice(b.from, b.to)) <= room ? [b] : cut(b, (i) => run[i]!)));
}

/** The parts a table's columns print in, as few as the room allows and as even as they can be. */
export function columnParts(t: SheetTable, needs: number[], room: number): Span[] {
  const blocks = blocksOf(t, printedColumns(t), needs, room);
  const pack = (cap: number): Span[] => {
    const out: Span[] = [];
    let used = 0;
    for (const b of blocks) {
      const need = total(needs.slice(b.from, b.to));
      const last = out[out.length - 1];
      if (last && used + need <= cap) { last.to = b.to; used += need; } else { out.push({ ...b }); used = need; }
    }
    return out;
  };
  const count = pack(room).length;
  let [low, cap] = [0, room];
  for (let i = 0; i < 20; i += 1) {
    const mid = (low + cap) / 2;
    if (pack(mid).length <= count) cap = mid; else low = mid;
  }
  return pack(cap);
}

const partOf = (t: SheetTable, { from, to }: Span): SheetTable => {
  const printed = printedColumns(t);
  const [a, b] = [printed[from]!.cols[0]!, printed[to - 1]!.cols[printed[to - 1]!.cols.length - 1]! + 1];
  return {
    ...t,
    ...(t.title && from > 0 ? { title: `${t.title} (continued)` } : {}),
    columns: t.columns.slice(a, b),
    rows: t.rows.map((r) => ({
      ...r, cells: r.cells.slice(a, b),
      ...(r.spans ? { spans: Object.fromEntries(Object.entries(r.spans).filter(([at]) => Number(at) >= a && Number(at) < b).map(([at, n]) => [Number(at) - a, n])) } : {}),
    })),
  };
};

/** A table as it sits on the paper: its columns' rooms and widths; `continued` on a part after the first. */
export type PaperTable = { table: SheetTable; rooms: ColumnRoom[]; widths: number[]; continued: boolean };

/** The page a sheet prints on and its tables on it: `pageFor`'s page while every figure fits it, else the next
    paper up, and on the largest the columns in parts. */
export function layOnPaper(sheet: ReportSheet, width: TextWidth): { page: PrintedPage; tables: PaperTable[] } {
  const fmt = sheet.fmt ?? fmtSenPlain;
  const first = pageFor(sheet);
  let page = first;
  for (const next of [first, ...[A4_WIDE, A3_WIDE].filter((p) => roomOn(p) > roomOn(first))]) {
    page = next;
    const tables = sheet.tables.map((table) => {
      const rooms = columnRooms(table, fmt, next.fontSize, width);
      return { table, rooms, widths: shareRoom(rooms.map((r) => r.need), roomOn(next)), continued: false };
    });
    if (tables.every((t): t is PaperTable => t.widths !== null)) return { page, tables };
  }
  const room = roomOn(page);
  return {
    page,
    tables: sheet.tables.flatMap((table) => {
      const rooms = columnRooms(table, fmt, page.fontSize, width);
      const needs = rooms.map((r) => r.need);
      return columnParts(table, needs, room).map((part): PaperTable => {
        const own = needs.slice(part.from, part.to);
        return { table: partOf(table, part), rooms: rooms.slice(part.from, part.to), widths: shareRoom(own, room) ?? own.map((n) => (n * room) / total(own)), continued: part.from > 0 };
      });
    }),
  };
}

function rulerOf(doc: jsPDF): TextWidth {
  const atTen = new Map<string, number>();
  return (text, bold, pt) => {
    const key = `${bold ? 'b' : 'n'}:${text}`;
    let w = atTen.get(key);
    if (w === undefined) {
      doc.setFont('helvetica', bold ? 'bold' : 'normal');
      doc.setFontSize(10);
      w = doc.getTextWidth(text);
      atTen.set(key, w);
    }
    return (w * pt) / 10;
  };
}

type Lines = { top: number; right: number; bottom: number; left: number };
const lines = (over: Partial<Lines>): Lines => ({ top: 0, right: 0, bottom: 0, left: 0, ...over });

const K = 72 / 25.4;
const BASELINE = 2 - 1.15;

export async function generateReportPdf(given: ReportSheet, opts: { fileName: string; action?: PdfAction }): Promise<void> {
  const sheet = sheetWithTotalsBelow(given);
  const words = { title: sheet.title, subtitle: sheet.subtitle, meta: sheet.meta, tables: sheet.tables, notes: sheet.notes ?? [] };
  const measured = new jsPDF({ unit: 'mm' });
  await ensurePdfCjkFont(measured, words);
  const { page, tables } = layOnPaper(sheet, rulerOf(measured));
  const doc = new jsPDF({ ...PDF_COMPRESS, unit: 'mm', format: page.format, orientation: page.orientation });
  await ensurePdfCjkFont(doc, words);
  const fmt = sheet.fmt ?? fmtSenPlain;
  const pageW = doc.internal.pageSize.getWidth();
  const margin = MARGIN;
  const avail = pageW - margin * 2;
  const pctFont = page.fontSize - 1.5;
  let y = drawHeader(doc, {
    docTitle: sheet.title.toUpperCase(),
    docNo: null,
    rightMeta: [...sheet.meta, { label: 'Printed', value: fmtDocStamp() }],
  });
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(90);
  doc.text(sheet.subtitle, margin, y + 2, { maxWidth: avail });
  doc.setTextColor(0);
  y += 7;

  for (const { table: t, rooms, widths, continued } of tables) {
    const p = printedTable(t, fmt);
    autoTable(doc, {
      startY: y,
      pageBreak: continued ? 'avoid' : 'auto',
      head: p.headRows,
      body: p.body,
      theme: 'plain',
      rowPageBreak: 'avoid',
      styles: { ...DOC_TABLE_STYLES, fontSize: page.fontSize, cellPadding: { top: 1.2, bottom: 1.2, left: 1.5, right: 1.5 } },
      headStyles: { ...DOC_TABLE_HEAD_STYLES, halign: 'right' },
      columnStyles: {
        0: { cellWidth: page.labelW, halign: 'left' },
        ...Object.fromEntries(p.printed.map((pc, i) => [i + 1, { halign: alignOf(pc), ...(page.orientation === 'landscape' ? { cellWidth: widths[i]! } : { minCellWidth: rooms[i]!.need }) }])),
      },
      margin: { left: margin, right: margin },
      didParseCell: (data) => {
        const pc = data.column.index > 0 ? p.printed[data.column.index - 1] : null;
        if (data.section === 'head') {
          if (data.column.index === 0) data.cell.styles.halign = 'left';
          else if (pc) data.cell.styles.halign = alignOf(pc);
          if (t.title && data.row.index === 0) {
            data.cell.styles.fontSize = page.fontSize + 1.5;
            data.cell.styles.lineWidth = 0;
            data.cell.styles.cellPadding = { top: 3, bottom: 1.2, left: 1.5, right: 1.5 };
          }
          return;
        }
        const row = t.rows.at(data.row.index);
        if (!row) return;
        const s = printedStyle(row.kind);
        if (s.bold) data.cell.styles.fontStyle = 'bold';
        if (s.italic) data.cell.styles.fontStyle = 'italic';
        if (s.soft) data.cell.styles.textColor = 120;
        if (s.fill) data.cell.styles.fillColor = s.fill;
        const lastPc = pc && data.cell.colSpan > 1 ? p.printed[data.column.index - 2 + data.cell.colSpan] : pc;
        const edge = lastPc?.edge ? { right: 0.4 } : {};
        if (s.rule > 0 || lastPc?.edge) data.cell.styles.lineWidth = lines({ top: s.rule, ...edge });
        if (data.column.index === 0) {
          data.cell.styles.cellPadding = { top: row.kind === 'block' ? 3.5 : 1.2, bottom: 1.2, left: 1.5 + 3 * row.depth, right: 1.5 };
        } else if (pc && pc.cols.length > 1) {
          data.cell.styles.cellPadding = { top: 1.2, bottom: 1.2, left: PAD, right: PAD + rooms[data.column.index - 1]!.slot };
        }
      },
      didDrawCell: (data) => {
        if (data.section !== 'body' || data.column.index === 0) return;
        const text = p.beside.at(data.row.index)?.[data.column.index];
        const row = t.rows.at(data.row.index);
        if (!text || !row) return;
        const s = printedStyle(row.kind);
        const baseline = data.cell.y + data.cell.padding('top') + (page.fontSize / K) * BASELINE;
        doc.setFont('helvetica', s.bold ? 'bold' : 'normal');
        doc.setFontSize(pctFont);
        doc.setTextColor(s.soft ? 150 : 110);
        doc.text(text, data.cell.x + data.cell.width - 1.5, baseline, { align: 'right' });
        doc.setTextColor(0);
        doc.setFontSize(page.fontSize);
      },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 6;
  }

  if (sheet.notes && sheet.notes.length > 0) {
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(90);
    for (const note of sheet.notes) {
      const wrapped = doc.splitTextToSize(`• ${note}`, avail) as string[];
      if (y + wrapped.length * 4 > doc.internal.pageSize.getHeight() - margin) { doc.addPage(); y = margin; }
      doc.text(wrapped, margin, y);
      y += wrapped.length * 4 + 1.5;
    }
    doc.setTextColor(0);
  }
  deliverPdf(doc, opts.fileName, opts.action ?? 'preview');
}
