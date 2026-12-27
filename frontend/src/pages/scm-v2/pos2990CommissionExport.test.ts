import { describe, expect, test, vi } from 'vitest';
import type { CommissionTabView } from '../../vendor/pos2990/components/opex/CommissionTab';
import type { CommissionReportRow } from '../../vendor/pos2990/lib/commission-engine';
import type { CommissionOrderRow } from '../../vendor/pos2990/lib/commission-order-rows';
import type { PayoutPeriod } from '../../vendor/pos2990/lib/commission-api';
import type { RevenueSplit } from '../../vendor/pos2990/lib/commission-revenue';
import type { EcBlock, EcRow, EcSheet } from './eventCommissionExport';
import { POS2990_HOW_PAID, pos2990FileBase, pos2990Meta, pos2990Sections, pos2990Sheets, type Pos2990ExportInput } from './pos2990CommissionExport';
import { downloadEcXlsx, ecColumnWidths, ecSheetNames } from './eventCommissionXlsx';
import { generateEcPdf } from './eventCommissionPdf';

const handed = vi.hoisted(() => ({ xlsx: vi.fn((..._a: unknown[]) => undefined), saved: vi.fn(async (_name: string) => undefined), pdfs: [] as Array<{ pages: number; wide: boolean; name: string }> }));
vi.mock('write-excel-file/browser', () => ({ default: (...a: unknown[]) => { handed.xlsx(...a); return { toFile: handed.saved }; } }));
vi.mock('../../vendor/scm/lib/pdf-common', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../vendor/scm/lib/pdf-common')>()),
  deliverPdf: (doc: { getNumberOfPages: () => number; internal: { pageSize: { getWidth: () => number; getHeight: () => number } } }, name: string) => {
    handed.pdfs.push({ pages: doc.getNumberOfPages(), wide: doc.internal.pageSize.getWidth() > doc.internal.pageSize.getHeight(), name });
  },
}));

const order = (docNo: string, productsCenti: number, commissionCenti: number, extra: Partial<CommissionOrderRow> = {}): CommissionOrderRow => ({
  docNo, soDate: '2026-11-20', productsCenti, serviceCenti: 0, kpiItemCenti: 0, totalCenti: productsCenti,
  kpiUnits: 0, kpiEarnedCenti: 0, commissionCenti, carried: null, ...extra,
});
const person = (staffId: string, staffName: string, extra: Partial<CommissionReportRow>): CommissionReportRow => ({
  staffId, staffName, tier: 'sales', personalGoodsCenti: 0, personalRateBps: 300, personalCommissionCenti: 0,
  overrideRateBps: null, overrideCommissionCenti: 0, itemKpiCenti: 0, totalCenti: 0,
  kpiDetail: [], countsTowardGroup: true, carried: null, orders: [], ...extra,
});

const fabricSeller = person('a', 'Staff A', {
  personalGoodsCenti: 3_000_00, personalCommissionCenti: 90_00, itemKpiCenti: 660_00, totalCenti: 750_00,
  orders: [
    order('SO-001', 1_000_00, 30_00, { serviceCenti: 50_00, totalCenti: 1_050_00, kpiUnits: 1, kpiEarnedCenti: 300_00 }),
    order('SO-002', 2_000_00, 60_00, { kpiItemCenti: 125_00, totalCenti: 2_125_00, kpiUnits: 2, kpiEarnedCenti: 360_00 }),
  ],
  kpiDetail: [
    { label: 'Fabric D', qty: 2, bonusCenti: 300_00, lineCenti: 600_00, tier: { aboveQty: 1, baseBonusCenti: 50_00 }, orders: [{ docNo: 'SO-002', qty: 1, lineCenti: 300_00 }, { docNo: 'SO-001', qty: 1, lineCenti: 300_00 }] },
    { label: 'Latex Seat', qty: 1, bonusCenti: 60_00, lineCenti: 60_00, tier: null, orders: [{ docNo: 'SO-002', qty: 1, lineCenti: 60_00 }] },
  ],
});
const manager = person('b', 'Staff B', {
  tier: 'manager', personalGoodsCenti: 500_00, personalCommissionCenti: 15_00, overrideRateBps: 100, overrideCommissionCenti: 30_00, totalCenti: 45_00,
  orders: [order('SO-003', 500_00, 15_00)],
});
const outsideGroupWithUnknownSplit = person('c', 'Staff C', {
  personalGoodsCenti: 1_000_00, personalCommissionCenti: 30_00, totalCenti: 30_00, countsTowardGroup: false,
  carried: { goodsCenti: 200_00, excludedCenti: 0, kpiUnits: {}, changes: [] },
  orders: [
    order('SO-004', 800_00, 24_00, { serviceCenti: null }),
    order('SO-0099', 200_00, 6_00, { serviceCenti: null, totalCenti: null, carried: 'changed', soDate: '2026-10-30' }),
  ],
});
const soldNothing = person('d', 'Staff D', {});

const split = (serviceCenti: number | null, kpiCenti: number | null, totalCenti: number | null): RevenueSplit =>
  ({ productsCenti: 0, serviceCenti, kpiCenti, totalCenti, mismatch: serviceCenti === null });

const view = (over: Partial<CommissionTabView> = {}): CommissionTabView => ({
  report: {
    from: '2026-11-16', to: '2026-12-15',
    config: { baseBps: 300, personalKpiThresholdCenti: 0, personalKpiBonusBps: 0, showroomKpiThresholdCenti: 0, showroomKpiBonusBps: 0, overrideBaseBps: 100, overrideKpiBonusBps: 0, overrideMode: 'showroom' },
    showrooms: [
      { showroomId: 's1', showroomName: 'Showroom A', showroomGoodsCenti: 3_500_00, targetCenti: 3_000_00, showroomKpiHit: true, rows: [fabricSeller, manager] },
      { showroomId: 's2', showroomName: 'Showroom B', showroomGoodsCenti: 0, targetCenti: 3_000_00, showroomKpiHit: false, rows: [outsideGroupWithUnknownSplit, soldNothing] },
      { showroomId: 's3', showroomName: 'Showroom C', showroomGoodsCenti: 0, targetCenti: 3_000_00, showroomKpiHit: false, rows: [] },
    ],
    warnings: ['One fabric add-on could not be priced.'],
    totalCenti: 825_00,
    carry: { landsOn: '2026-11-16', changes: [{ docNo: 'SO-0099', staffId: 'c', kind: 'changed', goodsCenti: 200_00, excludedCenti: 0, kpiUnits: {} }] },
    baselines: [],
  },
  closed: null,
  splits: new Map([['a', split(50_00, 125_00, 3_175_00)], ['b', split(0, 0, 500_00)], ['c', split(null, null, null)], ['d', split(0, 0, 0)]]),
  totals: {
    productsCenti: 4_300_00, carriedCenti: 200_00, serviceCenti: 50_00, kpiRevenueCenti: 125_00, totalRevenueCenti: 3_675_00,
    splitComplete: false, totalComplete: false,
    commissionCenti: 135_00, overrideCenti: 30_00, kpiEarnedCenti: 660_00, payoutCenti: 825_00, people: 4, mismatches: 1,
  },
  revenueLoading: false,
  ...over,
});
const input = (part: Pos2990ExportInput['part'], over: Partial<CommissionTabView> = {}): Pos2990ExportInput =>
  ({ view: view(over), part, exportedAt: new Date('2026-12-15T06:30:00Z') });

const CLOSED: PayoutPeriod = {
  id: 'p1', from: '2026-11-16', to: '2026-12-15', revision: 2, status: 'closed', engineVersion: 'v5', totalCenti: 825_00, rowCount: 4, rows: [],
  closedByName: 'HR', closedAt: '2026-12-16T02:00:00Z', reopenedByName: null, reopenedAt: null, reopenReason: null,
};

const sheet = (sheets: EcSheet[], name: string): EcSheet => sheets.find((s) => s.name === name)!;
const rowOf = (b: EcBlock, label: string): EcRow => b.rows.find((r) => r.cells[0] === label)!;
const figuresByColumn = (b: EcBlock, row: EcRow, labels: readonly string[]) =>
  Object.fromEntries(labels.map((l) => [l, row.cells[b.columns.findIndex((c) => c.label === l)] ?? null]));
const SAME_IN_BOTH = ['Products', 'Service', 'KPI item', 'Total', 'Revenue comm.', 'KPI earned', 'Total pay'];
const oneShowroom = (rows: CommissionReportRow[]) => ({ ...view().report, showrooms: [{ ...view().report.showrooms[0]!, rows }] });

describe("2990's Commission export: the summary", () => {
  test('a line per salesperson under their showroom, a subtotal each, the total; an empty showroom left out', () => {
    const b = sheet(pos2990Sheets(input('full')), 'Summary').blocks[0]!;
    expect(b.columns.map((c) => c.label)).toEqual([
      'Salesperson', 'Level', 'Products', 'Service', 'KPI item', 'Total', 'Rate', 'Revenue comm.', 'Override rate', 'Override', 'KPI earned', 'Total pay',
    ]);
    expect(b.rows.map((r) => [r.kind, ...r.cells])).toEqual([
      ['group', 'Showroom A — group sales RM 3,500.00 of target RM 3,000.00, reached'],
      ['row', 'Staff A', 'Sales', 3_000, 50, 125, 3_175, '3.00%', 90, null, null, 660, 750],
      ['row', 'Staff B', 'Manager', 500, 0, 0, 500, '3.00%', 15, '1.00%', 30, null, 45],
      ['subtotal', 'Subtotal · Showroom A', null, 3_500, 50, 125, 3_675, null, 105, null, 30, 660, 795],
      ['group', 'Showroom B — group sales RM 0.00 of target RM 3,000.00, not reached'],
      ['row', 'Staff C (not in group sales)', 'Sales', 1_000, null, null, null, '3.00%', 30, null, null, null, 30],
      ['row', 'Staff D', 'Sales', 0, 0, 0, 0, '3.00%', 0, null, null, null, 0],
      ['subtotal', 'Subtotal · Showroom B', null, 1_000, null, null, null, null, 30, null, null, null, 30],
      ['total', 'Total · 4 salespeople', null, 4_500, null, null, null, null, 135, null, 30, 660, 825],
    ]);
  });

  test('one showroom has no subtotal, which the total would repeat; a manager with no override shows 0.00, as the page does', () => {
    const idleManager = { ...manager, overrideCommissionCenti: 0, totalCenti: 15_00 };
    const b = sheet(pos2990Sheets(input('full', { report: oneShowroom([fabricSeller, idleManager]) })), 'Summary').blocks[0]!;
    expect(b.rows.map((r) => [r.kind, r.cells[0], r.cells[9]])).toEqual([
      ['group', 'Showroom A — group sales RM 3,500.00 of target RM 3,000.00, reached', undefined],
      ['row', 'Staff A', null], ['row', 'Staff B', 0], ['total', 'Total · 2 salespeople', null],
    ]);
  });

  test("says how the figures work, what changed after a close, whose split is missing and the page's warnings", () => {
    const notes = sheet(pos2990Sheets(input('full')), 'Summary').notes;
    expect(notes).toEqual([
      POS2990_HOW_PAID,
      'Products includes RM 200.00 of changes to orders of closed periods: paid on here, not sold this period (listed under Changes since the last close).',
      expect.stringMatching(/^The revenue split is unavailable for 1 of 4 salespeople/),
      'One fabric add-on could not be priced.',
    ]);
    expect(sheet(pos2990Sheets(input('summary')), 'Summary').notes[1]).not.toMatch(/listed under/);
    const takenBack = input('full', { totals: { ...view().totals, carriedCenti: -50_00 } });
    expect(sheet(pos2990Sheets(takenBack), 'Summary').notes[1]).toMatch(/^Products is RM 50\.00 lower/);
  });
});

describe("2990's Commission export: the details", () => {
  test("each salesperson's orders close on their summary line, a manager's override a line of its own; someone with nothing has none", () => {
    const sheets = pos2990Sheets(input('full'));
    const summary = sheet(sheets, 'Summary').blocks[0]!;
    const orders = sheet(sheets, 'Orders').blocks[0]!;
    expect(orders.columns.map((c) => c.label)).toEqual([
      'Order', 'SO date', 'Products', 'Service', 'KPI item', 'Total', 'Revenue comm.', 'KPI count', 'KPI earned', 'Total pay', 'Change',
    ]);
    expect(orders.rows.filter((r) => r.kind === 'group').map((r) => r.cells[0])).toEqual([
      'Staff A · Showroom A · Sales', 'Staff B · Showroom A · Manager', 'Staff C · Showroom B · Sales',
    ]);
    for (const [name, label] of [['Staff A', 'Staff A'], ['Staff B', 'Staff B'], ['Staff C', 'Staff C (not in group sales)']] as const) {
      expect(figuresByColumn(orders, rowOf(orders, `Total · ${name}`), SAME_IN_BOTH)).toEqual(figuresByColumn(summary, rowOf(summary, label), SAME_IN_BOTH));
    }
    expect(figuresByColumn(orders, rowOf(orders, 'Total · 3 salespeople'), SAME_IN_BOTH)).toEqual(figuresByColumn(summary, rowOf(summary, 'Total · 4 salespeople'), SAME_IN_BOTH));
    expect(rowOf(orders, 'SO-002').cells).toEqual(['SO-002', '2026-11-20', 2_000, 0, 125, 2_125, 60, 2, 360, 420, null]);
    expect(orders.rows.filter((r) => r.cells[0] === 'Manager override').map((r) => r.cells)).toEqual([['Manager override', null, null, null, null, null, null, null, null, 30, null]]);
    expect(rowOf(orders, 'SO-0099').cells.at(-1)).toBe('Changed after a close');
  });

  test("every column of a salesperson's lines adds up to their total, so a sum in Excel agrees", () => {
    const orders = sheet(pos2990Sheets(input('full', { report: oneShowroom([fabricSeller, manager]) })), 'Orders').blocks[0]!;
    const sums = orders.columns.flatMap((c, i) => (c.sums ? [i] : []));
    let lines: EcRow[] = [];
    for (const r of orders.rows) {
      if (r.kind === 'group') lines = [];
      else if (r.kind === 'row') lines.push(r);
      else if (r.kind === 'subtotal') expect(sums.map((i) => lines.reduce((s, l) => s + Number(l.cells[i] ?? 0), 0))).toEqual(sums.map((i) => Number(r.cells[i] ?? 0)));
    }
    expect(sums).toHaveLength(8);
  });

  test('one salesperson: their own total closes the sheet, no second total under it', () => {
    const sheets = pos2990Sheets(input('full', { report: oneShowroom([fabricSeller]) }));
    for (const name of ['Orders', 'KPI items']) {
      expect(sheet(sheets, name).blocks[0]!.rows.filter((r) => r.kind === 'subtotal' || r.kind === 'total').map((r) => r.cells[0])).toEqual(['Total · Staff A']);
    }
  });

  test('a line per KPI item with the orders it came from, a quantity tier said in words; no Tier column when none', () => {
    const kpi = sheet(pos2990Sheets(input('full')), 'KPI items').blocks[0]!;
    expect(kpi.columns.map((c) => c.label)).toEqual(['KPI item', 'KPI count', 'Per order', 'Earned', 'Tier', 'Orders']);
    expect(kpi.rows.map((r) => [r.kind, ...r.cells])).toEqual([
      ['group', 'Staff A · Showroom A · Sales'],
      ['row', 'Fabric D', 2, 300, 600, 'more than 1 order · base RM 50.00', 'SO-002, SO-001'],
      ['row', 'Latex Seat', 1, 60, 60, null, 'SO-002'],
      ['subtotal', 'Total · Staff A', 3, null, 660, null, null],
    ]);
    const untiered = { ...fabricSeller, kpiDetail: [fabricSeller.kpiDetail[1]!] };
    const plain = sheet(pos2990Sheets(input('full', { report: oneShowroom([untiered]) })), 'KPI items');
    expect(plain.blocks[0]!.columns.map((c) => c.label)).toEqual(['KPI item', 'KPI count', 'Per order', 'Earned', 'Orders']);
    expect(plain.subtitle).not.toMatch(/brackets/);
  });

  test('a KPI taken back after a close shows (-1) beside its order, and the sheet says what that is', () => {
    const latex = fabricSeller.kpiDetail[1]!;
    const takenBack = { ...fabricSeller, kpiDetail: [{ ...latex, orders: [{ docNo: 'SO-002', qty: 1, lineCenti: 60_00 }, { docNo: 'SO-001', qty: 1, lineCenti: 60_00 }, { docNo: 'SO-0098', qty: -1, lineCenti: -60_00 }] }] };
    const kpi = sheet(pos2990Sheets(input('full', { report: oneShowroom([takenBack]) })), 'KPI items');
    expect(rowOf(kpi.blocks[0]!, 'Latex Seat').cells.at(-1)).toBe('SO-002, SO-001, SO-0098 (-1)');
    expect(kpi.subtitle).toMatch(/\(-1\) is a KPI taken back\.$/);
  });

  test("the KPI sheet's first column fits its total labels, which the count beside them would cut off", () => {
    const sheets = pos2990Sheets(input('full'));
    const kpi = sheet(sheets, 'KPI items');
    const label = kpi.blocks[0]!.rows.map((r) => r.cells[0]).filter((c): c is string => typeof c === 'string' && c.startsWith('Total')).reduce((a, b) => (b.length > a.length ? b : a));
    expect(ecColumnWidths(kpi)[0]!.width).toBeGreaterThanOrEqual(label.length);
    expect(ecColumnWidths(sheet(sheets, 'Orders'))[0]!.width).toBeLessThan('Total · 3 salespeople'.length);
  });

  test('the changes after a close, by order, with their salesperson', () => {
    const carry = sheet(pos2990Sheets(input('full')), 'Changes since the last close').blocks[0]!;
    expect(carry.rows.map((r) => r.cells)).toEqual([
      ['SO-0099', 'Staff C', 'Changed', 200, null, null],
      ['Total · 1 order', null, null, 200, null, null],
    ]);
  });

  test('Excel: Summary, Orders, KPI items, the changes; the summary alone is one sheet', () => {
    expect(pos2990Sheets(input('full')).map((s) => s.name)).toEqual(['Summary', 'Orders', 'KPI items', 'Changes since the last close']);
    expect(pos2990Sheets(input('summary')).map((s) => s.name)).toEqual(['Summary']);
    for (const s of pos2990Sheets(input('full'))) {
      expect(s.blocks[0]).toMatchObject({ title: '', note: null });
    }
    const quiet = pos2990Sheets(input('full', { report: { ...oneShowroom([fabricSeller, manager]), carry: null } }));
    expect(quiet.map((s) => s.name)).toEqual(['Summary', 'Orders', 'KPI items']);
  });

  test('PDF: the summary, each salesperson from a new page with the period on it, then the changes after a close', () => {
    const sections = pos2990Sections(input('full'));
    expect(sections.map((s) => [s.heading, s.newPage])).toEqual([
      [null, false], ['Staff A · Showroom A · Sales', true], ['Staff B · Showroom A · Manager', true], ['Staff C · Showroom B · Sales', true],
      ['Changes since the last close', true],
    ]);
    const summary = sections[0]!.blocks[0]!;
    const a = sections[1]!;
    expect(a.blocks.map((b) => b.title)).toEqual(['Orders', 'KPI items']);
    const orders = a.blocks[0]!;
    expect(orders.note).toBe('2026/11/16 – 2026/12/15 · Open · recalculates live');
    expect(orders.columns.map((c) => c.label)).not.toContain('Change');
    expect(orders.rows.at(-1)!.kind).toBe('total');
    expect(figuresByColumn(orders, orders.rows.at(-1)!, SAME_IN_BOTH)).toEqual(figuresByColumn(summary, rowOf(summary, 'Staff A'), SAME_IN_BOTH));
    expect(a.blocks[1]!.rows.at(-1)!.cells).toEqual(['Total KPI earned', 3, null, 660, null, null]);
    expect(sections[2]!.blocks[0]!.rows.map((r) => r.cells[0])).toEqual(['SO-003', 'Manager override', 'Total · Staff B']);
    expect(pos2990Sections(input('summary'))).toHaveLength(1);
  });

  test('PDF: what to know of the summary stands above its table, never alone on a page after it', () => {
    const summary = pos2990Sections(input('full'))[0]!;
    expect(summary.notes).toEqual([]);
    expect(summary.blocks[0]!.note!.split('\n')).toEqual(sheet(pos2990Sheets(input('full')), 'Summary').notes.slice(1));
    const quiet = input('full', { totals: { ...view().totals, carriedCenti: 0, mismatches: 0 }, report: { ...view().report, warnings: [], carry: null } });
    expect(pos2990Sections(quiet)[0]!.blocks[0]!.note).toBeNull();
  });
});

describe("2990's Commission export: delivery fees not collected", () => {
  const charged = {
    ...fabricSeller,
    orders: [{ ...fabricSeller.orders[0]!, deliveryFee: { centi: 250_00, reason: 'Delivery fee not collected' } }, fabricSeller.orders[1]!],
  };
  const withFee = (part: Pos2990ExportInput['part']) => input(part, { report: { ...oneShowroom([charged, manager]), carry: null } });

  test('Excel lists each order: product sales before, the fee taken off, after, and why; the orders sheet shows the same after', () => {
    const sheets = pos2990Sheets(withFee('full'));
    expect(sheets.map((s) => s.name)).toEqual(['Summary', 'Orders', 'KPI items', 'Delivery fee deductions']);
    const fees = sheet(sheets, 'Delivery fee deductions').blocks[0]!;
    expect(fees.columns.map((c) => c.label)).toEqual(['Order', 'SO date', 'Salesperson', 'Products before', 'Deduction', 'Products after', 'Why']);
    expect(fees.rows.map((r) => r.cells)).toEqual([
      ['SO-001', '2026-11-20', 'Staff A', 1_250, -250, 1_000, 'Delivery fee not collected'],
      ['Total · 1 order', null, null, 1_250, -250, 1_000, null],
    ]);
    expect(rowOf(sheet(sheets, 'Orders').blocks[0]!, 'SO-001').cells[2]).toBe(1_000);
  });

  test('the summary says how much, also when it is the whole file; the PDF gives the list a page', () => {
    const said = 'Products is RM 250.00 lower for the delivery fee not collected on 1 order, counted as Service instead';
    expect(sheet(pos2990Sheets(withFee('full')), 'Summary').notes[1]).toBe(`${said} (listed under Delivery fee deductions).`);
    expect(sheet(pos2990Sheets(withFee('summary')), 'Summary').notes[1]).toBe(`${said}.`);
    expect(pos2990Sections(withFee('full')).at(-1)).toMatchObject({ heading: 'Delivery fee deductions', newPage: true });
  });
});

describe("2990's Commission export: a closed period", () => {
  test('says it is closed and its revision, calls the changes what it paid, and marks a close without its order list', () => {
    const lean = { ...fabricSeller, orders: [], kpiDetail: [] };
    const closed = input('full', { closed: CLOSED, report: oneShowroom([lean, manager]) });
    const sheets = pos2990Sheets(closed);
    expect(sheets[0]!.subtitle).toBe('2026/11/16 – 2026/12/15 · Closed · revision 2 · Summary + details · Exported 2026/12/15 14:30');
    expect(sheets.map((s) => s.title)).toEqual([
      'Commission — summary by salesperson', 'Commission — orders by salesperson', 'Commission — changes paid from earlier closed periods',
    ]);
    expect(sheets.map((s) => s.name)).toEqual(['Summary', 'Orders', 'Changes paid from earlier']);
    expect(sheet(sheets, 'Orders').blocks[0]!.rows[0]!.cells[0]).toBe('Staff A · Showroom A · Sales · no order list was stored with this close');
    const a = pos2990Sections(closed)[1]!;
    expect(a.blocks[0]!.note).toBe('2026/11/16 – 2026/12/15 · Closed · revision 2\nNo order list was stored with this close; the total is the figure it closed at.');
    expect(a.blocks[0]!.rows.map((r) => r.kind)).toEqual(['total']);
  });
});

describe("2990's Commission export: the file", () => {
  test('its name, the letterhead lines and the line under each sheet title', () => {
    expect(pos2990FileBase(view().report, 'full')).toBe('2990-commission-2026-11-16-to-2026-12-15');
    expect(pos2990FileBase(view().report, 'summary')).toBe('2990-commission-2026-11-16-to-2026-12-15-summary');
    expect(pos2990Meta(input('summary'))).toEqual([
      { label: 'Period', value: '2026/11/16 – 2026/12/15' }, { label: 'Status', value: 'Open · recalculates live' }, { label: 'Contents', value: 'Summary only' },
    ]);
    for (const name of ['Summary', 'Orders']) {
      expect(sheet(pos2990Sheets(input('full')), name).subtitle)
        .toBe('2026/11/16 – 2026/12/15 · Open · recalculates live · Summary + details · Exported 2026/12/15 14:30');
    }
  });

  test('Excel writes a sheet each; the PDF is landscape, the summary then a page per salesperson', async () => {
    const sheets = pos2990Sheets(input('full'));
    await downloadEcXlsx(sheets, '2990.xlsx');
    expect((handed.xlsx.mock.calls[0]![0] as Array<{ sheet: string }>).map((s) => s.sheet)).toEqual(ecSheetNames(sheets));
    expect(handed.saved).toHaveBeenCalledWith('2990.xlsx');
    await generateEcPdf(pos2990Sections(input('full')), { title: 'COMMISSION', meta: pos2990Meta(input('full')), subtitle: POS2990_HOW_PAID, fileName: '2990.pdf', action: 'preview' });
    expect(handed.pdfs.at(-1)).toMatchObject({ wide: true, name: '2990.pdf' });
    expect(handed.pdfs.at(-1)!.pages).toBe(5);
  });
});
