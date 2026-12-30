/* The PDF a Finance report exports prints the sheet the screen shows (owner
   2026-09-19: pdf 不好看，就应该和原本的一样) — pure here: the printed columns
   (a % beside its amount merges into one cell — the amount as the cell's
   text, the % drawn beside it, never under it: owner 2026-09-20 百分比应该在
   数字旁边而不是下面), the head and body as text, each row kind's dress, the
   page a sheet prints on, its columns' widths and parts; then the PDF itself,
   where no figure breaks over lines (owner 2026-12-21). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { ReportSheet, SheetColumn, SheetTable } from './report-sheet';
import { columnRooms, generateReportPdf, isLandscape, layOnPaper, pageFor, printedColumns, printedStyle, printedTable, shareRoom, type TextWidth } from './report-sheet-pdf';

type PrintedRow = { cells: Record<number, { text: string[]; colSpan: number; styles: { halign: string } }> };
type Printed = { internal: { pages: Array<string[] | null>; pageSize: { getWidth: () => number } }; lastAutoTable: { head: PrintedRow[]; body: PrintedRow[] } };
const paper = vi.hoisted(() => ({ pages: [] as string[][], width: 0, broken: [] as string[][], heads: [] as Array<Array<[string, number, string]>> }));
vi.mock('./pdf-common', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./pdf-common')>()),
  deliverPdf: (doc: Printed) => {
    paper.width = Math.round(doc.internal.pageSize.getWidth());
    paper.heads = doc.lastAutoTable.head.map((r) => Object.values(r.cells).map((c) => [c.text.join(' '), c.colSpan, c.styles.halign]));
    paper.broken = doc.lastAutoTable.body.flatMap((r) => Object.values(r.cells).slice(1).map((c) => c.text).filter((lines) => lines.length > 1));
    paper.pages = doc.internal.pages.slice(1).map((ops) => (ops ?? [])
      .flatMap((op) => [...op.matchAll(/\(((?:\\.|[^)\\])*)\) Tj/g)].map((m) => m[1]!.replace(/\\([()\\])/g, '$1'))));
  },
}));

const monthly: SheetTable = {
  columns: [
    { label: 'Cumulative 08/2026 – 09/2026', kind: 'amount' }, { label: '%', kind: 'pct', beside: true, edge: true },
    { label: '09/2026', kind: 'amount' }, { label: '%', kind: 'pct', beside: true },
  ],
  rows: [
    { kind: 'block', depth: 0, label: 'Expenses', cells: [] },
    { kind: 'row', depth: 1, label: 'RENT', cells: [200_000, 20, null, null] },
    { kind: 'net', depth: 0, label: 'NET PROFIT', cells: [-41_500, -6.9, 100, 0.1] },
  ],
};

describe('the printed table', () => {
  it('merges a % beside its amount into one printed column — the amount as the text, the % beside it — keeps the 累计 edge, and blanks a block', () => {
    expect(printedColumns(monthly)).toEqual([
      { label: 'Cumulative 08/2026 – 09/2026', cols: [0, 1], edge: true },
      { label: '09/2026', cols: [2, 3], edge: false },
    ]);
    const p = printedTable(monthly);
    expect(p.head).toEqual(['', 'Cumulative 08/2026 – 09/2026', '09/2026']);
    expect(p.body).toEqual([
      ['Expenses', '', ''],
      ['RENT', '2,000.00', '-'],
      ['NET PROFIT', '(415.00)', '1.00'],
    ]);
    expect(p.beside).toEqual([
      [null, null, null],
      [null, '20.0%', '-'],
      [null, '-6.9%', '0.1%'],
    ]);
  });

  it('prints a statement\'s two columns as they are, nothing beside, in the report\'s own money dress', () => {
    const t: SheetTable = { columns: [{ label: 'Amount', kind: 'amount' }, { label: '% of sales', kind: 'pct' }], rows: [{ kind: 'total', depth: 0, label: 'Total', cells: [5, 50] }] };
    const p = printedTable(t, (sen) => `RM ${sen}`);
    expect(p.body).toEqual([['Total', 'RM 5', '50.0%']]);
    expect(p.beside).toEqual([[null, null, null]]);
    expect(p.head).toEqual(['', 'Amount', '% of sales']);
  });

  it('dresses each row kind as the screen does — bold, the two shades, a rule above a total and a heavier one above a net line', () => {
    expect(printedStyle('block')).toMatchObject({ bold: true, fill: null, rule: 0 });
    expect(printedStyle('category')).toMatchObject({ bold: true, fill: null });
    expect(printedStyle('row')).toMatchObject({ bold: false, italic: false, fill: null, rule: 0 });
    expect(printedStyle('unassigned')).toMatchObject({ italic: true, soft: true });
    expect(printedStyle('total')).toEqual({ bold: true, italic: false, soft: false, fill: [236, 238, 234], rule: 0.2 });
    expect(printedStyle('net')).toEqual({ bold: true, italic: false, soft: false, fill: [227, 230, 224], rule: 0.4 });
  });

  it('picks the paper by the columns printed: portrait A4 up to four, landscape A4 to eight, landscape A3 beyond — the type stays readable', () => {
    const base: ReportSheet = { title: 'P&L', subtitle: '', meta: [], tables: [] };
    const cols = (n: number): SheetTable => ({ columns: Array.from({ length: n }, (_, i) => ({ label: `c${i}`, kind: 'amount' as const })), rows: [] });
    expect(pageFor({ ...base, tables: [cols(2)] })).toEqual({ format: 'a4', orientation: 'portrait', fontSize: 8.5, labelW: 110 });
    expect(pageFor({ ...base, tables: [cols(4)] })).toEqual({ format: 'a4', orientation: 'portrait', fontSize: 8.5, labelW: 62 });
    expect(pageFor({ ...base, tables: [cols(5)] })).toEqual({ format: 'a4', orientation: 'landscape', fontSize: 7, labelW: 80 });
    expect(pageFor({ ...base, tables: [cols(7)] })).toEqual({ format: 'a4', orientation: 'landscape', fontSize: 7, labelW: 80 });
    /* 累计 and twelve months: thirteen printed columns, each an amount with its % beside. */
    expect(pageFor({ ...base, tables: [cols(13)] })).toEqual({ format: 'a3', orientation: 'landscape', fontSize: 6.5, labelW: 70 });
    expect(isLandscape({ ...base, tables: [cols(4)] })).toBe(false);
    expect(isLandscape({ ...base, tables: [cols(5)] })).toBe(true);
    expect(isLandscape({ ...base, tables: [monthly] })).toBe(false);
  });

  it('columns under a heading print the heading over them on a row of its own; a cell runs across where the line is not split (owner 2026-11-09)', () => {
    const t: SheetTable = {
      columns: [
        { label: 'Total', kind: 'amount' }, { label: '%', kind: 'pct', beside: true, edge: true },
        { label: 'Settlement', kind: 'amount', group: 'Oct 2026' }, { label: 'Deposit', kind: 'amount', group: 'Oct 2026' },
        { label: 'Settlement', kind: 'amount', group: 'Sep 2026' }, { label: 'Deposit', kind: 'amount', group: 'Sep 2026' },
      ],
      rows: [
        { kind: 'row', depth: 1, label: '300-0000', cells: [90_000, 100, 50_000, 40_000, null, null] },
        { kind: 'row', depth: 1, label: 'TAXATION', cells: [5_000, 2.5, 5_000, null, null, null], spans: { 2: 2, 4: 2 } },
      ],
    };
    expect(printedColumns(t).map((p) => [p.label, p.group])).toEqual([['Total', undefined], ['Settlement', 'Oct 2026'], ['Deposit', 'Oct 2026'], ['Settlement', 'Sep 2026'], ['Deposit', 'Sep 2026']]);
    const p = printedTable(t);
    expect(p.headRows).toEqual([
      [{ content: '', rowSpan: 2 }, { content: 'Total', rowSpan: 2 }, { content: 'Oct 2026', colSpan: 2, styles: { halign: 'center' } }, { content: 'Sep 2026', colSpan: 2, styles: { halign: 'center' } }],
      ['Settlement', 'Deposit', 'Settlement', 'Deposit'],
    ]);
    expect(p.body[0]).toEqual(['300-0000', '900.00', '500.00', '400.00', '-', '-']);
    expect(p.body[1]).toEqual(['TAXATION', '50.00', { content: '50.00', colSpan: 2, styles: { halign: 'center' } }, { content: '-', colSpan: 2, styles: { halign: 'center' } }]);
    expect(p.beside[1]).toEqual([null, '2.5%', null, null, null, null]);
    expect(printedTable(monthly).headRows).toEqual([['', 'Cumulative 08/2026 – 09/2026', '09/2026']]);
  });
});

describe('sections — a title over the header, a headed name column, text read left to right (owner 2026-11-13)', () => {
  it('prints the title across the table on a row above the header and heads the name column; a left column stays left', () => {
    const t: SheetTable = {
      title: 'Closed months — adjustments', labelHeader: 'Order',
      columns: [{ label: 'Month', kind: 'text', align: 'left' }, { label: 'Adjustment', kind: 'amount' }],
      rows: [{ kind: 'row', depth: 0, label: 'HC-SO-2609-213', cells: ['2026/09', 557_44] }],
    };
    const p = printedTable(t);
    expect(p.headRows).toEqual([
      [{ content: 'Closed months — adjustments', colSpan: 3, styles: { halign: 'left' } }],
      ['Order', 'Month', 'Adjustment'],
    ]);
    expect(p.printed.map((c) => c.align ?? 'right')).toEqual(['left', 'right']);
    expect(p.body).toEqual([['HC-SO-2609-213', '2026/09', '557.44']]);
  });
});

describe('a figure never breaks over lines (owner 2026-12-21, the Cash Flow with its forecasts)', () => {
  const ruler: TextWidth = (text, _bold, pt) => (text.length * 0.5 * pt * 25.4) / 72;
  const NAMES = Array.from({ length: 30 }, (_, i) => `SAMPLE ACCOUNT ${i + 1}`);
  const amountOf = (row: number, col: number): number => (1_000_000_00 + row * 20_000_003 + col * 700_001) * (row % 3 === 0 ? -1 : 1);
  const tableOf = (columns: SheetColumn[], names = NAMES): SheetTable => ({
    columns,
    rows: names.map((label, r) => ({ kind: r % 10 === 9 ? 'total' as const : 'row' as const, depth: 1, label, cells: columns.map((c, i) => (c.kind === 'pct' ? 12.3 : amountOf(r, i))) })),
  });
  const sheetOf = (...tables: SheetTable[]): ReportSheet => ({ title: 'Cash Flow', subtitle: 'By month with the forecasts', meta: [], tables });
  const plain = (n: number): SheetColumn[] => Array.from({ length: n }, (_, i) => ({ label: `Column ${i + 1}`, kind: 'amount' as const }));
  const TOTAL: SheetColumn[] = [{ label: 'Total', kind: 'amount' }, { label: '%', kind: 'pct', beside: true, edge: true }];
  const month = (label: string, bases: string[]): SheetColumn[] => bases.map((b) => ({ label: b, kind: 'amount' as const, group: label }));
  const YEAR: SheetColumn[] = [
    ...TOTAL,
    ...[1, 2, 3].flatMap((m) => month(`Later month ${m}`, ['Orders & bills', 'P&L forecast'])),
    ...month('This month', ['Actual', 'Orders & bills', 'P&L forecast']),
    ...Array.from({ length: 11 }, (_, i) => month(`Month ${i + 1} back`, ['Actual', 'P&L forecast'])).flat(),
  ];
  const money = (sen: number): string => {
    const text = (Math.abs(sen) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return sen < 0 ? `(${text})` : text;
  };

  it('columns share the room equally while each figure fits, by their need when only some are too wide, and not at all past the room', () => {
    expect(shareRoom([10, 20, 15], 90)).toEqual([30, 30, 30]);
    expect(shareRoom([10, 40, 10], 90)).toEqual([20, 50, 20]);
    expect(shareRoom([40, 40, 40], 90)).toBeNull();
  });

  it('a column takes its widest figure with the % beside it; a figure running across counts for the columns under it', () => {
    const t: SheetTable = {
      columns: [{ label: 'Total', kind: 'amount' }, { label: '%', kind: 'pct', beside: true }, { label: 'S', kind: 'amount', group: 'Dec' }, { label: 'D', kind: 'amount', group: 'Dec' }, { label: 'Remark', kind: 'text' }],
      rows: [
        { kind: 'row', depth: 1, label: 'A', cells: [1_234_567, -1234.5, 100, null, 'words that may wrap'] },
        { kind: 'row', depth: 1, label: 'B', cells: [100, 1, 123_456_789, null, null], spans: { 2: 2 } },
      ],
    };
    const [total, s, d, remark] = columnRooms(t, (sen) => money(sen), 8, (text) => text.length);
    expect(total).toEqual({ need: '12,345.67'.length + 3 + '-1234.5%'.length + 1, slot: '-1234.5%'.length + 1 });
    expect(s!.need + d!.need).toBeGreaterThanOrEqual('1,234,567.89'.length + 3);
    expect(remark!.need).toBe('Remark'.length + 3);
  });

  it('the paper stays while every figure fits it, goes up a size where one does not, and past A3 the columns print in parts, a month on one part', () => {
    const at = (columns: SheetColumn[]) => {
      const laid = layOnPaper(sheetOf(tableOf(columns)), ruler);
      return `${laid.page.format} ${laid.page.orientation} ${laid.tables.length}`;
    };
    expect(at(plain(3))).toBe('a4 portrait 1');
    expect(at([...TOTAL, ...TOTAL, ...TOTAL, ...TOTAL])).toBe('a4 landscape 1');
    expect(at(plain(8))).toBe('a4 landscape 1');
    expect(at(Array.from({ length: 8 }, () => TOTAL).flat())).toBe('a3 landscape 1');
    expect(at(plain(15))).toBe('a3 landscape 1');
    const { page, tables } = layOnPaper(sheetOf(tableOf(YEAR)), ruler);
    expect(page.format).toBe('a3');
    expect(tables.length).toBe(2);
    expect(tables.map((t) => t.continued)).toEqual([false, true]);
    expect(tables.flatMap((t) => t.table.columns)).toEqual(YEAR);
    const months = tables.map((t) => new Set(t.table.columns.map((c) => c.group).filter(Boolean)));
    expect([...months[0]!].filter((m) => months[1]!.has(m))).toEqual([]);
    for (const t of tables) {
      expect(t.table.rows.map((r) => r.label)).toEqual(NAMES);
      t.widths.forEach((w, i) => expect(w).toBeGreaterThanOrEqual(t.rooms[i]!.need));
      expect(Math.round(t.widths.reduce((a, b) => a + b, 0))).toBe(322);
    }
  });

  const halves = (m: string, basis: string): SheetColumn[] => ['Settlement', 'Deposit'].map((label) => ({ label, kind: 'amount' as const, group: basis, over: m }));

  it('the columns under one month stay together, each under its own heading, and a figure running across keeps its place on a later part', () => {
    const columns = [...TOTAL, ...Array.from({ length: 8 }, (_, i) => [...halves(`Month ${i + 1}`, 'Actual'), ...halves(`Month ${i + 1}`, 'P&L forecast')]).flat()];
    const t = tableOf(columns);
    t.rows[3] = { ...t.rows[3]!, spans: Object.fromEntries(Array.from({ length: 16 }, (_, i) => [2 + i * 2, 2])) };
    const { tables } = layOnPaper(sheetOf(t), ruler);
    expect(tables.length).toBeGreaterThan(1);
    const kept = tables.map((p) => [...new Set(p.table.columns.map((c) => c.over).filter(Boolean))]);
    expect(kept.flat()).toEqual(Array.from({ length: 8 }, (_, i) => `Month ${i + 1}`));
    const later = tables[1]!.table;
    expect(later.rows[3]!.spans).toEqual(Object.fromEntries(Array.from({ length: later.columns.length / 2 }, (_, i) => [i * 2, 2])));
    expect(later.rows[0]!.spans).toBeUndefined();
  });

  it('the PDF: a year of months with their forecasts prints every figure whole, the names again beside each part', async () => {
    const t = tableOf(YEAR);
    await generateReportPdf(sheetOf(t), { fileName: 'cash-flow.pdf' });
    expect(paper.width).toBe(420);
    const words = paper.pages.flat();
    const figures = t.rows.flatMap((r) => r.cells.filter((_, i) => YEAR[i]!.kind === 'amount').map((v) => money(Number(v))));
    expect(figures.length).toBe(960);
    expect(figures.filter((f) => !words.includes(f))).toEqual([]);
    expect(words.filter((w) => w === NAMES[4]).length).toBe(2);
    for (const page of paper.pages) expect(page).toContain('P&L forecast');
  });

  it("the PDF: a month's name stands in the middle over its columns; over one column, and the columns' own names, over the figures", async () => {
    await generateReportPdf(sheetOf(tableOf([...TOTAL, ...month('Jan 2027', ['P&L forecast']), ...month('Dec 2026', ['Actual', 'Orders & bills', 'P&L forecast'])])), { fileName: 'heads.pdf' });
    expect(paper.heads).toEqual([
      [['', 1, 'left'], ['Total', 1, 'right'], ['Jan 2027', 1, 'right'], ['Dec 2026', 3, 'center']],
      [['P&L forecast', 1, 'right'], ['Actual', 1, 'right'], ['Orders & bills', 1, 'right'], ['P&L forecast', 1, 'right']],
    ]);
  });

  it("the PDF: a month over its Actual, Upcoming …, each over Settlement | Deposit, prints on the top row over all of them (owner 2026-12-28)", async () => {
    await generateReportPdf(sheetOf(tableOf([...TOTAL, ...halves('Jan 2027', 'P&L forecast'), ...halves('Dec 2026', 'Actual'), ...halves('Dec 2026', 'P&L forecast')])), { fileName: 'months.pdf' });
    expect(paper.heads).toEqual([
      [['', 1, 'left'], ['Total', 1, 'right'], ['Jan 2027', 2, 'center'], ['Dec 2026', 4, 'center']],
      [['P&L forecast', 2, 'center'], ['Actual', 2, 'center'], ['P&L forecast', 2, 'center']],
      Array.from({ length: 3 }, () => [['Settlement', 1, 'right'], ['Deposit', 1, 'right']]).flat(),
    ]);
  });

  it('the PDF: a month straight over its columns, a showroom each and their Total, prints over them (owner 2026-12-29)', async () => {
    const rooms = (m: string): SheetColumn[] => ['North', 'South', 'Total'].map((label) => ({ label, kind: 'amount' as const, over: m }));
    await generateReportPdf(sheetOf(tableOf([...rooms('Dec 2026'), ...rooms('Jan 2027')])), { fileName: 'rooms.pdf' });
    expect(paper.heads).toEqual([
      [['', 1, 'left'], ['Dec 2026', 3, 'center'], ['Jan 2027', 3, 'center']],
      Array.from({ length: 2 }, () => ['North', 'South', 'Total'].map((label) => [label, 1, 'right'])).flat(),
    ]);
  });

  it('the PDF: four columns with a % beside each outgrow the narrow page whole, not broken', async () => {
    const t = tableOf([...TOTAL, ...TOTAL, ...TOTAL, ...TOTAL]);
    await generateReportPdf(sheetOf(t), { fileName: 'four.pdf' });
    expect(paper.width).toBe(297);
    const words = paper.pages.flat();
    expect(t.rows.flatMap((r) => r.cells.filter((_, i) => i % 2 === 0).map((v) => money(Number(v)))).filter((f) => !words.includes(f))).toEqual([]);
  });

  it('the PDF: one Chinese character in a name puts the whole paper in a wider font, and every figure is still whole', async () => {
    vi.stubGlobal('fetch', vi.fn((url: string) => {
      const face = readFileSync(join(process.cwd(), 'public', 'fonts', String(url).split('/').pop() ?? ''));
      return Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(face.buffer.slice(face.byteOffset, face.byteOffset + face.byteLength)) } as Response);
    }));
    const broken: Record<number, string[][]> = {};
    for (const n of [9, 12, 14, 16, 18, 20]) {
      await generateReportPdf(sheetOf(tableOf(plain(n), ['Sample（One）', ...NAMES.slice(1)])), { fileName: 'names.pdf' });
      broken[n] = paper.broken;
    }
    vi.unstubAllGlobals();
    expect(broken).toEqual({ 9: [], 12: [], 14: [], 16: [], 18: [], 20: [] });
  });
});
