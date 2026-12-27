// ----------------------------------------------------------------------------
// pos2990CommissionExport — what 2990's Commission page exports (owner 2026-12-15:
// 「导出功能，for pdf 和excel，要整齐的」, 「导出要明细和summary的」):
//   · the summary: a line per salesperson in the page's columns, each showroom
//     under its name with a subtotal (none when there is one showroom: the total
//     says the same), the total;
//   · the details: each salesperson's orders and a manager's override, closing on
//     their summary line, and their KPI items rule by rule with the orders behind
//     them; the delivery fees not collected and the changes to closed periods'
//     orders paid here, when there are any.
// Excel: a sheet each. PDF: the summary, each salesperson from a new page with
// the period on it, then the fees and the changes. The file can be the summary alone. A closed
// period exports its stored figures, as the page shows them. Pure: the page hands
// it what it shows; eventCommissionXlsx / eventCommissionPdf lay it out, as for
// Event Commission.
// ----------------------------------------------------------------------------

import type { ExportCell } from '../../components/dataTableLineExport';
import { fmtDate, fmtDateTime } from '../../../../shared/src/vendor/shared/format';
import type { CommissionTabView } from '../../vendor/pos2990/components/opex/CommissionTab';
import type { CommissionKpiDetail, CommissionReport, CommissionReportRow, CommissionReportShowroom } from '../../vendor/pos2990/lib/commission-engine';
import { fmtBps } from '../../vendor/pos2990/lib/commission-format';
import type { CommissionOrderRow } from '../../vendor/pos2990/lib/commission-order-rows';
import type { RevenueSplit } from '../../vendor/pos2990/lib/commission-revenue';
import type { CarriedChange } from '../../vendor/pos2990/shared/hr-commission-carry';
import type { EcBlock, EcColumn, EcPart, EcRow, EcSection, EcSheet } from './eventCommissionExport';
import { countText, fmtRm } from './eventCommissionModel';

export type Pos2990ExportInput = { view: CommissionTabView; part: EcPart; exportedAt: Date };

/** The PDF's title on the letterhead, which names the company. */
export const POS2990_PDF_TITLE = 'COMMISSION';

const text = (label: string, align: 'left' | 'right' = 'left'): EcColumn => ({ label, format: 'text', align, sums: false });
const money = (label: string): EcColumn => ({ label, format: 'money', align: 'right', sums: true });
const count = (label: string): EcColumn => ({ label, format: 'number', align: 'right', sums: true });
const day = (label: string): EcColumn => ({ label, format: 'date', align: 'left', sums: false });

const rm = (centi: number): number => centi / 100;
const rmUnlessUnknown = (centi: number | null): number | null => (centi === null ? null : centi / 100);
const rmOrDash = (centi: number): number | null => (centi === 0 ? null : centi / 100);
const countOrDash = (n: number): number | null => (n === 0 ? null : n);

const peopleText = (n: number): string => (n === 1 ? '1 salesperson' : `${n.toLocaleString('en-MY')} salespeople`);
const nameOf = (r: CommissionReportRow): string => r.staffName || r.staffId;
const levelOf = (r: CommissionReportRow): string => (r.tier === 'manager' ? 'Manager' : 'Sales');
const changeWords = (kind: CarriedChange['kind']): string => {
  switch (kind) {
    case 'added': return 'Added';
    case 'removed': return 'Taken back';
    case 'changed': return 'Changed';
  }
};

type Figures = {
  products: number; service: number | null; kpiItem: number | null; total: number | null;
  commission: number; override: number; kpiEarned: number; pay: number;
};
const figuresOf = (r: CommissionReportRow, split: RevenueSplit | undefined): Figures => ({
  products: r.personalGoodsCenti,
  service: split?.serviceCenti ?? null,
  kpiItem: split?.kpiCenti ?? null,
  total: split?.totalCenti ?? null,
  commission: r.personalCommissionCenti,
  override: r.overrideCommissionCenti,
  kpiEarned: r.itemKpiCenti,
  pay: r.totalCenti,
});
const sumUnlessAnyUnknown = (xs: ReadonlyArray<number | null>): number | null =>
  xs.some((x) => x === null) ? null : xs.reduce<number>((s, x) => s + (x ?? 0), 0);
const addUp = (all: readonly Figures[]): Figures => ({
  products: all.reduce((s, f) => s + f.products, 0),
  service: sumUnlessAnyUnknown(all.map((f) => f.service)),
  kpiItem: sumUnlessAnyUnknown(all.map((f) => f.kpiItem)),
  total: sumUnlessAnyUnknown(all.map((f) => f.total)),
  commission: all.reduce((s, f) => s + f.commission, 0),
  override: all.reduce((s, f) => s + f.override, 0),
  kpiEarned: all.reduce((s, f) => s + f.kpiEarned, 0),
  pay: all.reduce((s, f) => s + f.pay, 0),
});

type Person = { row: CommissionReportRow; showroom: CommissionReportShowroom; name: string; figures: Figures };
const peopleOf = (view: CommissionTabView): Person[] =>
  view.report.showrooms.flatMap((showroom) => showroom.rows.map((row) => ({
    row, showroom, name: nameOf(row), figures: figuresOf(row, view.splits.get(row.staffId)),
  })));
const hasDetails = (p: Person): boolean => p.row.orders.length > 0 || p.row.kpiDetail.length > 0 || p.figures.pay !== 0 || p.figures.products !== 0;
const headingOf = (p: Person): string => `${p.name} · ${p.showroom.showroomName} · ${levelOf(p.row)}`;
const kpiCountOf = (r: CommissionReportRow): number => r.orders.reduce((n, o) => n + o.kpiUnits, 0);
const closedWithoutOrderList = (p: Person, closed: boolean): boolean => closed && p.row.orders.length === 0 && p.figures.products !== 0;

const SUMMARY_COLUMNS: EcColumn[] = [
  text('Salesperson'), text('Level'), money('Products'), money('Service'), money('KPI item'), money('Total'),
  text('Rate', 'right'), money('Revenue comm.'), text('Override rate', 'right'), money('Override'), money('KPI earned'), money('Total pay'),
];
const showroomOverrideRate = (r: CommissionReportRow): string | null =>
  (r.tier === 'manager' && r.overrideRateBps !== null ? fmtBps(r.overrideRateBps) : null);
const summaryCells = (label: string, r: CommissionReportRow | null, f: Figures): ExportCell[] => [
  label, r && levelOf(r), rm(f.products), rmUnlessUnknown(f.service), rmUnlessUnknown(f.kpiItem), rmUnlessUnknown(f.total),
  r && fmtBps(r.personalRateBps), rm(f.commission), r && showroomOverrideRate(r), r?.tier === 'manager' ? rm(f.override) : rmOrDash(f.override),
  rmOrDash(f.kpiEarned), rm(f.pay),
];

const showroomLine = (sr: CommissionReportShowroom): string =>
  `${sr.showroomName} — group sales RM ${fmtRm(sr.showroomGoodsCenti)} of target RM ${fmtRm(sr.targetCenti)}, ${sr.showroomKpiHit ? 'reached' : 'not reached'}`;

function bySalespersonBlock(view: CommissionTabView, people: readonly Person[]): EcBlock {
  const rows: EcRow[] = [];
  const staffed = view.report.showrooms.filter((sr) => sr.rows.length > 0);
  for (const sr of staffed) {
    const mine = people.filter((p) => p.showroom === sr);
    rows.push({ kind: 'group', cells: [showroomLine(sr)] });
    for (const p of mine) rows.push({ kind: 'row', cells: summaryCells(p.row.countsTowardGroup ? p.name : `${p.name} (not in group sales)`, p.row, p.figures) });
    if (staffed.length > 1) rows.push({ kind: 'subtotal', cells: summaryCells(`Subtotal · ${sr.showroomName}`, null, addUp(mine.map((p) => p.figures))) });
  }
  rows.push({ kind: 'total', cells: summaryCells(`Total · ${peopleText(people.length)}`, null, addUp(people.map((p) => p.figures))) });
  return { title: 'By salesperson', note: null, columns: SUMMARY_COLUMNS, rows };
}

const CHAIN_OVERRIDE_COLUMNS: EcColumn[] = [text('Level'), { ...money('Goods'), sums: false }, text('Rate', 'right'), money('Override')];
const chainLevelRows = (r: CommissionReportRow): EcRow[] => (r.overrideDetail ?? []).map((d) => ({
  kind: 'row', cells: [`Level ${d.level}`, rm(d.goodsCenti), fmtBps(d.rateBps), rm(d.commissionCenti)],
}));
function chainOverrideBlock(people: readonly Person[]): EcBlock | null {
  const managers = people.filter((p) => (p.row.overrideDetail?.length ?? 0) > 0);
  if (managers.length === 0) return null;
  return {
    title: 'Manager override by level', note: null, narrow: true, columns: CHAIN_OVERRIDE_COLUMNS,
    rows: managers.flatMap((p): EcRow[] => [
      { kind: 'group', cells: [p.name] },
      ...chainLevelRows(p.row),
      { kind: 'subtotal', cells: [`Total · ${p.name}`, null, null, rm(p.row.overrideCommissionCenti)] },
    ]),
  };
}

const carryTitle = (closed: boolean): string => (closed ? 'Changes paid from earlier closed periods' : 'Changes since the last close');
const carryTab = (closed: boolean): string => (closed ? 'Changes paid from earlier' : carryTitle(closed));

/** How the figures work: Excel's first note, the PDF's line above the summary. */
export const POS2990_HOW_PAID = 'The percentage is paid on Products: goods less delivery, service lines and the add-on of anything that earned a KPI item, '
  + 'which earns a fixed amount instead.';

const FEE_TITLE = 'Delivery fee deductions';
type FeeOrder = { person: Person; order: CommissionOrderRow; centi: number; reason: string };
const feeOrdersOf = (view: CommissionTabView): FeeOrder[] =>
  peopleOf(view).flatMap((person) => person.row.orders.flatMap((order) =>
    (order.deliveryFee ? [{ person, order, centi: order.deliveryFee.centi, reason: order.deliveryFee.reason }] : [])))
    .sort((a, b) => a.order.docNo.localeCompare(b.order.docNo));

/** The orders whose delivery fee was not collected (owner 2026-12-23): product sales before it, the fee taken off, after it. */
function feeBlock(view: CommissionTabView): EcBlock | null {
  const fees = feeOrdersOf(view);
  if (fees.length === 0) return null;
  const taken = fees.reduce((s, f) => s + f.centi, 0);
  const after = fees.reduce((s, f) => s + f.order.productsCenti, 0);
  return {
    title: FEE_TITLE,
    note: 'The delivery fee was not collected on these orders, so it is taken off the salesperson\'s Products and counted as Service. The orders themselves are unchanged.',
    columns: [text('Order'), day('SO date'), text('Salesperson'), money('Products before'), money('Deduction'), money('Products after'), text('Why')],
    rows: [
      ...fees.map((f): EcRow => ({
        kind: 'row',
        cells: [f.order.docNo, f.order.soDate, f.person.name, rm(f.order.productsCenti + f.centi), rm(-f.centi), rm(f.order.productsCenti), f.reason],
      })),
      { kind: 'total', cells: [`Total · ${countText(fees.length, 'order')}`, null, null, rm(after + taken), rm(-taken), rm(after), null] },
    ],
  };
}

function whatToKnow(view: CommissionTabView, part: EcPart): string[] {
  const t = view.totals;
  const notes: string[] = [];
  const fees = feeOrdersOf(view);
  if (fees.length > 0) {
    notes.push(`Products is RM ${fmtRm(fees.reduce((s, f) => s + f.centi, 0))} lower for the delivery fee not collected on ${countText(fees.length, 'order')}, counted as Service instead`
      + `${part === 'full' ? ` (listed under ${FEE_TITLE})` : ''}.`);
  }
  if (t.carriedCenti !== 0) {
    const amount = `RM ${fmtRm(Math.abs(t.carriedCenti))}`;
    const listed = part === 'full' && view.report.carry ? ` (listed under ${carryTitle(view.closed !== null)})` : '';
    notes.push(t.carriedCenti > 0
      ? `Products includes ${amount} of changes to orders of closed periods: paid on here, not sold this period${listed}.`
      : `Products is ${amount} lower for changes to orders of closed periods: taken back here, not from this period's sales${listed}.`);
  }
  if (t.mismatches > 0) {
    notes.push(`The revenue split is unavailable for ${t.mismatches} of ${peopleText(t.people)}, so their Service, KPI item and Total are blank. `
      + 'Commission, override and KPI amounts are unaffected.');
  }
  return [...notes, ...view.report.warnings];
}

const orderColumns = (withChange: boolean): EcColumn[] => [
  text('Order'), day('SO date'), money('Products'), money('Service'), money('KPI item'), money('Total'),
  money('Revenue comm.'), count('KPI count'), money('KPI earned'), money('Total pay'),
  ...(withChange ? [text('Change')] : []),
];
const orderCells = (o: CommissionOrderRow, withChange: boolean): ExportCell[] => [
  o.docNo, o.soDate, rm(o.productsCenti), rmUnlessUnknown(o.serviceCenti), rm(o.kpiItemCenti), rmUnlessUnknown(o.totalCenti),
  rm(o.commissionCenti), countOrDash(o.kpiUnits), rmOrDash(o.kpiEarnedCenti), rm(o.commissionCenti + o.kpiEarnedCenti),
  ...(withChange ? [o.carried ? `${changeWords(o.carried)} after a close` : null] : []),
];
const overrideCells = (overrideCenti: number, withChange: boolean): ExportCell[] => [
  'Manager override', null, null, null, null, null, null, null, null, rm(overrideCenti), ...(withChange ? [null] : []),
];
const closingCells = (label: string, f: Figures, kpiCount: number, withChange: boolean): ExportCell[] => [
  label, null, rm(f.products), rmUnlessUnknown(f.service), rmUnlessUnknown(f.kpiItem), rmUnlessUnknown(f.total),
  rm(f.commission), countOrDash(kpiCount), rmOrDash(f.kpiEarned), rm(f.pay), ...(withChange ? [null] : []),
];
const orderLines = (p: Person, withChange: boolean): EcRow[] => [
  ...p.row.orders.map((o): EcRow => ({ kind: 'row', cells: orderCells(o, withChange) })),
  ...(p.figures.override === 0 ? [] : [{ kind: 'row' as const, cells: overrideCells(p.figures.override, withChange) }]),
];
const showsChange = (people: readonly Person[]): boolean => people.some((p) => p.row.orders.some((o) => o.carried !== null));

const kpiColumns = (tiered: boolean): EcColumn[] => [
  text('KPI item'), count('KPI count'), { ...money('Per order'), sums: false }, money('Earned'), ...(tiered ? [text('Tier')] : []), text('Orders'),
];
const tierWords = (tier: { aboveQty: number; baseBonusCenti: number }): string => `more than ${countText(tier.aboveQty, 'order')} · base RM ${fmtRm(tier.baseBonusCenti)}`;
const orderList = (orders: CommissionKpiDetail['orders']): string => orders.map((o) => (o.qty === 1 ? o.docNo : `${o.docNo} (${o.qty})`)).join(', ');
const kpiRows = (r: CommissionReportRow, tiered: boolean): EcRow[] => r.kpiDetail.map((d): EcRow => ({
  kind: 'row', cells: [d.label, d.qty, rm(d.bonusCenti), rm(d.lineCenti), ...(tiered ? [d.tier ? tierWords(d.tier) : null] : []), orderList(d.orders)],
}));
const kpiTotalCells = (label: string, qty: number, earnedCenti: number, tiered: boolean): ExportCell[] =>
  [label, qty, null, rm(earnedCenti), ...(tiered ? [null] : []), null];
const takenBackNote = (people: readonly Person[]): string | null =>
  (people.some((p) => p.row.kpiDetail.some((d) => d.orders.some((o) => o.qty !== 1)))
    ? 'An order counts once. A number in brackets after an order is a change after a close: (-1) is a KPI taken back.' : null);
const kpiQty = (r: CommissionReportRow): number => r.kpiDetail.reduce((n, d) => n + d.qty, 0);
const isTiered = (rows: readonly CommissionReportRow[]): boolean => rows.some((r) => r.kpiDetail.some((d) => d.tier != null));

function ordersSheetBlock(listed: readonly Person[], closed: boolean): EcBlock {
  const withChange = showsChange(listed);
  const rows = listed.flatMap((p): EcRow[] => [
    { kind: 'group', cells: [closedWithoutOrderList(p, closed) ? `${headingOf(p)} · no order list was stored with this close` : headingOf(p)] },
    ...orderLines(p, withChange),
    { kind: 'subtotal', cells: closingCells(`Total · ${p.name}`, p.figures, kpiCountOf(p.row), withChange) },
  ]);
  if (listed.length > 1) {
    const all = addUp(listed.map((p) => p.figures));
    rows.push({ kind: 'total', cells: closingCells(`Total · ${peopleText(listed.length)}`, all, listed.reduce((n, p) => n + kpiCountOf(p.row), 0), withChange) });
  }
  return { title: 'Orders by salesperson', note: null, columns: orderColumns(withChange), rows };
}

function kpiSheetBlock(listed: readonly Person[]): EcBlock | null {
  const earners = listed.filter((p) => p.row.kpiDetail.length > 0);
  if (earners.length === 0) return null;
  const tiered = isTiered(earners.map((p) => p.row));
  const rows = earners.flatMap((p): EcRow[] => [
    { kind: 'group', cells: [headingOf(p)] },
    ...kpiRows(p.row, tiered),
    { kind: 'subtotal', cells: kpiTotalCells(`Total · ${p.name}`, kpiQty(p.row), p.row.itemKpiCenti, tiered) },
  ]);
  if (earners.length > 1) {
    const qty = earners.reduce((n, p) => n + kpiQty(p.row), 0);
    rows.push({ kind: 'total', cells: kpiTotalCells(`Total · ${peopleText(earners.length)}`, qty, earners.reduce((s, p) => s + p.row.itemKpiCenti, 0), tiered) });
  }
  return { title: 'KPI items by salesperson', note: takenBackNote(earners), columns: kpiColumns(tiered), rows };
}

function carryBlock(view: CommissionTabView): EcBlock | null {
  const carry = view.report.carry;
  if (!carry || carry.changes.length === 0) return null;
  const closed = view.closed !== null;
  const names = new Map(view.report.showrooms.flatMap((sr) => sr.rows.map((r) => [r.staffId, nameOf(r)] as const)));
  const countIn = (c: CarriedChange): number => Object.values(c.kpiUnits).reduce((n, q) => n + q, 0);
  const sum = (pick: (c: CarriedChange) => number): number => carry.changes.reduce((s, c) => s + pick(c), 0);
  return {
    title: carryTitle(closed),
    note: closed
      ? 'Orders of earlier closed periods that changed after their close: the difference was paid, or taken back, in this period.'
      : 'Orders of closed periods that changed after the close: the difference is paid, or taken back, in this period.',
    columns: [text('Order'), text('Salesperson'), text('Change'), money('Product sales'), money('KPI upgrade amount'), count('KPI count')],
    rows: [
      ...carry.changes.map((c): EcRow => ({
        kind: 'row',
        cells: [c.docNo, names.get(c.staffId) ?? c.staffId, changeWords(c.kind), rmOrDash(c.goodsCenti), rmOrDash(c.excludedCenti), countOrDash(countIn(c))],
      })),
      { kind: 'total', cells: [`Total · ${countText(carry.changes.length, 'order')}`, null, null, rm(sum((c) => c.goodsCenti)), rmOrDash(sum((c) => c.excludedCenti)), countOrDash(sum(countIn))] },
    ],
  };
}

function personSection(p: Person, view: CommissionTabView): EcSection {
  const withChange = showsChange([p]);
  const blocks: EcBlock[] = [{
    title: 'Orders',
    note: [
      `${pos2990Period(view.report)} · ${pos2990Status(view)}`,
      ...(closedWithoutOrderList(p, view.closed !== null) ? ['No order list was stored with this close; the total is the figure it closed at.'] : []),
    ].join('\n'),
    columns: orderColumns(withChange),
    rows: [...orderLines(p, withChange), { kind: 'total', cells: closingCells(`Total · ${p.name}`, p.figures, kpiCountOf(p.row), withChange) }],
  }];
  if (p.row.kpiDetail.length > 0) {
    const tiered = isTiered([p.row]);
    blocks.push({
      title: 'KPI items', note: takenBackNote([p]), columns: kpiColumns(tiered),
      rows: [...kpiRows(p.row, tiered), { kind: 'total', cells: kpiTotalCells('Total KPI earned', kpiQty(p.row), p.row.itemKpiCenti, tiered) }],
    });
  }
  if ((p.row.overrideDetail?.length ?? 0) > 0) {
    blocks.push({
      title: 'Manager override by level', note: null, narrow: true, columns: CHAIN_OVERRIDE_COLUMNS,
      rows: [...chainLevelRows(p.row), { kind: 'total', cells: ['Total override', null, null, rm(p.row.overrideCommissionCenti)] }],
    });
  }
  return { heading: headingOf(p), newPage: true, blocks, notes: [] };
}

export const pos2990Period = (report: Pick<CommissionReport, 'from' | 'to'>): string => `${fmtDate(report.from)} – ${fmtDate(report.to)}`;
export const pos2990Status = (view: Pick<CommissionTabView, 'closed'>): string =>
  (view.closed ? `Closed · revision ${view.closed.revision}` : 'Open · recalculates live');
const contentsOf = (part: EcPart): string => (part === 'full' ? 'Summary + details' : 'Summary only');

const lineUnderSheetTitle = ({ view, part, exportedAt }: Pos2990ExportInput): string =>
  [pos2990Period(view.report), pos2990Status(view), contentsOf(part), `Exported ${fmtDateTime(exportedAt)}`].join(' · ');
/** The PDF letterhead's lines; it adds the time it was printed. */
export const pos2990Meta = (input: Pos2990ExportInput): Array<{ label: string; value: string }> => [
  { label: 'Period', value: pos2990Period(input.view.report) },
  { label: 'Status', value: pos2990Status(input.view) },
  { label: 'Contents', value: contentsOf(input.part) },
];
export const pos2990FileBase = (report: Pick<CommissionReport, 'from' | 'to'>, part: EcPart): string =>
  `2990-commission-${report.from}-to-${report.to}${part === 'summary' ? '-summary' : ''}`;

/** Excel: Summary; with the details, Orders, KPI items the delivery fees not collected and the changes after a close, a sheet each (a sheet with no line is left out).
    Each sheet's table starts at its header, so the header is the last of the rows that stay put. */
export function pos2990Sheets(input: Pos2990ExportInput): EcSheet[] {
  const { view, part } = input;
  const subtitle = lineUnderSheetTitle(input);
  const oneTable = (name: string, title: string, b: EcBlock): EcSheet => ({
    name, title: `Commission — ${title}`, subtitle: [subtitle, b.note].filter(Boolean).join(' · '), blocks: [{ ...b, title: '', note: null }], notes: [],
  });
  const people = peopleOf(view);
  const levels = chainOverrideBlock(people);
  const summary: EcSheet = { ...oneTable('Summary', 'summary by salesperson', bySalespersonBlock(view, people)), notes: [POS2990_HOW_PAID, ...whatToKnow(view, part)] };
  if (levels) summary.blocks.push(levels);
  if (part === 'summary') return [summary];
  const listed = people.filter(hasDetails);
  const closed = view.closed !== null;
  const kpi = kpiSheetBlock(listed);
  const fees = feeBlock(view);
  const carry = carryBlock(view);
  return [
    summary, oneTable('Orders', 'orders by salesperson', ordersSheetBlock(listed, closed)),
    ...(kpi ? [oneTable('KPI items', 'KPI items by salesperson', kpi)] : []),
    ...(fees ? [oneTable(FEE_TITLE, 'delivery fee deductions', fees)] : []),
    ...(carry ? [oneTable(carryTab(closed), carryTitle(closed).toLowerCase(), carry)] : []),
  ];
}

/** PDF: the summary, what to know of it above its table so a page never holds notes alone; then each salesperson
    from a new page, and last the delivery fees not collected and the changes after a close. */
export function pos2990Sections(input: Pos2990ExportInput): EcSection[] {
  const { view, part } = input;
  const people = peopleOf(view);
  const levels = chainOverrideBlock(people);
  const bySalesperson: EcBlock = { ...bySalespersonBlock(view, people), title: '', note: whatToKnow(view, part).join('\n') || null };
  const summary: EcSection = { heading: null, newPage: false, blocks: levels ? [bySalesperson, levels] : [bySalesperson], notes: [] };
  if (part === 'summary') return [summary];
  const fees = feeBlock(view);
  const carry = carryBlock(view);
  return [
    summary, ...people.filter(hasDetails).map((p) => personSection(p, view)),
    ...(fees ? [{ heading: fees.title, newPage: true, blocks: [{ ...fees, title: '' }], notes: [] }] : []),
    ...(carry ? [{ heading: carry.title, newPage: true, blocks: [{ ...carry, title: '' }], notes: [] }] : []),
  ];
}
