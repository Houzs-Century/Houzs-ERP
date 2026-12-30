// ----------------------------------------------------------------------------
// department-showrooms — the Department P&L of a company that sells in its
// showrooms, showroom by showroom (owner 2026-12-16: 「showroom PNL 我要可以单看一个
// showroom，或多个showroom」, 「penang fair 算exhibition吧？」; Actual too 2026-12-29).
//
// Such a company has one selling department, Showroom, holding its showrooms and
// its fairs alike. Here they are told apart, into places: Exhibition, each Showroom
// project, and Others (a showroom's money naming no showroom).
//
//   AN ORDER is at the Showroom project it counts under (showroom-project.ts: its own
//     link, else its venue); linked to any other project, or sold unlinked at the venue
//     of one of the company's own fairs on that fair's days, it is Exhibition's; else Others.
//   A LEDGER LINE, in this order:
//     1. the project written on it: that showroom, any other project Exhibition — from a
//        G&A account too. An estimate's line goes as the line it copies;
//     2. the showroom Finance keeps its account to;
//     3. G&A's, or no department's, stays there;
//     4. a sale, a purchase or stock goes with its order (Actual, department-booked.ts), a card
//        fee with its orders when all are at one place;
//     5. else Others. Nothing is spread (owner 2026-12-09: 「如果没有挂到这个 showroom
//        的费用，先不分摊吧」).
//     Exhibition has no estimate in a month none of the company's fairs is on: the line
//     goes by the other rules.
//     The commission release goes by 3 and 5 alone: the bills that take its place on
//     orders are the company's, and stand in Others.
//   Each place pays the charges between departments, and on orders its operating and
//   logistics (department-opex.ts), on its own sales, adding up to what the company
//   pays. Exhibition, the showrooms, Others and G&A add up to the company as before.
//   The stored plan and a company selling at fairs are as they were. Pure.
// ----------------------------------------------------------------------------

import { eachPnlBlock, layOutPnl, type LaidLine, type LaidNode, type LayoutBlocks, type PnlLaid } from '../../acc/report-layout';
import { isRelease } from '../../acc/commission-bills';
import { copiedLineOf } from '../../acc/expense-estimates';
import { chargesOf, type MonthCharges } from './department-charges';
import { PNL_BLOCKS, viewMonths, type DeptLines, type DeptMonthSplit, type DeptViewMonth, type Estimated, type Place, type Placer, type SplitPnlLine } from './department-pnl';
import type { DepartmentPlan } from './department-rows';
import { projectOfOrder, type ShowroomProject } from './showroom-project';
import { venueKey } from './venue-renames';

/** The Showroom's money that names no showroom. */
export const OTHERS = 'others';
export const OTHERS_LABEL = 'Others';
/** A column of the Showroom: a Showroom project (its id) or Others. */
export type ShowroomUnit = { key: string; label: string };

const EXHIBITION: Place = { dept: 'exhibition', unit: null };
const IN_OTHERS: Place = { dept: 'showroom', unit: OTHERS };

/** A place's key: a showroom's or Others', else its department's. */
export const placeKey = (p: Place): string => p.unit ?? p.dept;
/** The part of a ledger line one place takes (department-booked.ts), by the place's key. */
export const bookedLineId = (lineId: string, key: string): string => `${lineId}@${key}`;
/** The ledger line such a part was cut from and the place it was cut for, null for a whole line. */
export function bookedPartOf(lineId: string): { line: string; place: Place } | null {
  const at = lineId.lastIndexOf('@');
  if (at < 0) return null;
  const key = lineId.slice(at + 1);
  return { line: lineId.slice(0, at), place: key === EXHIBITION.dept ? EXHIBITION : { dept: 'showroom', unit: key } };
}

/** A company whose showrooms and fairs are one department: it sells in its showrooms and its plan
    has no Exhibition. */
export const sellsInShowrooms = (plan: DepartmentPlan): boolean => plan.selling === 'showroom' && !plan.departments.includes('exhibition');

/** That company's departments with its fairs' own in front. */
export const withExhibition = (plan: DepartmentPlan): DepartmentPlan => ({ ...plan, departments: ['exhibition', ...plan.departments] });

/** The company's showrooms as the page names them, then Others; a project neither archived nor cancelled. */
export function unitsOf(showrooms: ReadonlyArray<ShowroomProject & { live: boolean }>): { units: ShowroomUnit[]; unitOf: Map<number, string> } {
  const live = showrooms.filter((s) => s.live);
  return {
    units: [...live.map((s) => ({ key: String(s.id), label: s.venue ?? `Project ${s.id}` })), { key: OTHERS, label: OTHERS_LABEL }],
    unitOf: new Map(showrooms.map((s) => [s.id, s.live ? String(s.id) : OTHERS] as const)),
  };
}

/** Where money written to a project counts: that showroom, any other project Exhibition. */
export const placeOfProject = (projectId: number, unitOf: ReadonlyMap<number, string>): Place => {
  const unit = unitOf.get(projectId);
  return unit === undefined ? EXHIBITION : { dept: 'showroom', unit };
};

export type FairAt = { venue: string | null; startDate: string | null; endDate: string | null };
export type OrderAt = { project_id: unknown; venue: unknown; so_date: unknown; company_id: unknown };
const dayOf = (v: unknown): string => String(v ?? '').slice(0, 10);

/** Whether one of the fairs is on in a month (YYYY-MM). */
export const fairOnIn = (fairs: ReadonlyArray<Pick<FairAt, 'startDate' | 'endDate'>>) => (month: string): boolean =>
  fairs.some((f) => f.startDate !== null && f.startDate.slice(0, 7) <= month && month <= (f.endDate ?? f.startDate).slice(0, 7));

/** Where an order was sold. `showrooms`: those still open to new orders; `fairs`: the company's own. */
export function placeOfOrder(o: OrderAt, at: {
  showrooms: readonly ShowroomProject[]; unitOf: ReadonlyMap<number, string>; fairs: readonly FairAt[];
}): Place {
  const id = projectOfOrder(o, at.showrooms);
  if (id !== null) return placeOfProject(id, at.unitOf);
  const venue = typeof o.venue === 'string' ? venueKey(o.venue) : '';
  const day = dayOf(o.so_date);
  const atFair = venue !== '' && day !== '' && at.fairs.some((f) => f.venue !== null && venueKey(f.venue) === venue
    && f.startDate !== null && day >= dayOf(f.startDate) && day <= dayOf(f.endDate ?? f.startDate));
  return atFair ? EXHIBITION : IN_OTHERS;
}

/** What a card fee's journal names: the card report's line (SETTLE-<id>) or the payment whose money another
    company holds (SETTLEAT-<id>, its charges SETTLEAT-<id>-FEE); null for any other journal. */
export function feeOf(sourceDocNo: string | null | undefined): { of: 'report' | 'heldElsewhere'; id: number } | null {
  const m = /^(SETTLE|SETTLEAT)-(\d+)(-FEE)?$/.exec(sourceDocNo ?? '');
  if (!m || (m[1] === 'SETTLE' && m[3])) return null;
  return { of: m[1] === 'SETTLE' ? 'report' : 'heldElsewhere', id: Number(m[2]) };
}

/** One place for a fee whose orders are all at it; Others when they are at several. */
export const placeOfAll = (places: readonly Place[]): Place =>
  (places.length > 0 && places.every((p) => p.dept === places[0]!.dept && p.unit === places[0]!.unit) ? places[0]! : IN_OTHERS);

/** What a ledger line is placed by. */
export type PlacedLeg = { lineId: string; day: string; sourceType?: string | null; sourceDocNo?: string | null };

/** Rules 1 to 5 above over one company's books. `projectOfLine`: the project written on a ledger line;
    `unitOfAccount`: the showroom an account is kept to; `placeOfFee`: a fee's place by its journal's source;
    `fairOn`: whether one of the company's fairs is on in a month. */
export function placerOf(at: {
  unitOf: ReadonlyMap<number, string>; projectOfLine: ReadonlyMap<string, number>;
  unitOfAccount: ReadonlyMap<string, string>; placeOfFee: ReadonlyMap<string, Place>; fairOn: (month: string) => boolean;
}): Placer<PlacedLeg> {
  return (code, leg, natural) => {
    const own = !isRelease(leg?.sourceType);
    const copied = leg ? copiedLineOf(leg.lineId) : null;
    const booked = leg ? bookedPartOf(leg.lineId) : null;
    const stands = (p: Place | null | undefined): p is Place => p != null && (p.dept !== 'exhibition' || leg === null || copied === null || at.fairOn(leg.day.slice(0, 7)));
    const project = own && leg ? at.projectOfLine.get(copied ?? booked?.line ?? leg.lineId) : undefined;
    const written = project === undefined ? null : placeOfProject(project, at.unitOf);
    if (stands(written)) return written;
    const unit = own ? at.unitOfAccount.get(code) : undefined;
    if (unit !== undefined) return { dept: 'showroom', unit };
    if (natural !== 'showroom') return { dept: natural, unit: null };
    if (booked) return booked.place;
    const fee = at.placeOfFee.get(leg?.sourceDocNo ?? '');
    return stands(fee) ? fee : IN_OTHERS;
  };
}

/** The showroom each account is kept to (acc_department_settings.showroom_accounts: account code to
    Showroom project id), checked; anything else is none. */
export function parseShowroomAccounts(raw: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [code, id] of Object.entries(raw as Record<string, unknown>)) {
    const n = Number(id);
    if (code.trim() !== '' && Number.isInteger(n) && n > 0) out.set(code.trim().toUpperCase(), n);
  }
  return out;
}

const CHARGES = ['baseSen', 'ga', 'operation', 'logistics', 'setupDismantle', 'merchandise', 'opex'] as const;
const mapCharges = (a: MonthCharges, b: MonthCharges, f: (x: number, y: number) => number): MonthCharges => {
  const out = { ...a };
  for (const k of CHARGES) out[k] = f(a[k], b[k]);
  return out;
};

/** Each place's part of the month's charges, on its own sales excluding service: rounded so that together
    they are the company's charges to the sen. `places` in the page's order, each with its base by month. */
export function shareCharges(
  input: Omit<Parameters<typeof chargesOf>[0], 'base'> & { places: ReadonlyArray<{ key: string; base: ReadonlyMap<string, number> }> },
): Map<string, MonthCharges[]> {
  const out = new Map<string, MonthCharges[]>();
  const base = new Map<string, number>();
  let before = chargesOf({ ...input, base });
  for (const p of input.places) {
    for (const [m, v] of p.base) base.set(m, (base.get(m) ?? 0) + v);
    const upTo = chargesOf({ ...input, base });
    const last = before;
    out.set(p.key, upTo.map((u, i) => mapCharges(u, last[i]!, (x, y) => x - y)));
    before = upTo;
  }
  return out;
}

/** Charges of several places added up, month by month. */
export const addCharges = (xs: ReadonlyArray<readonly MonthCharges[]>): MonthCharges[] =>
  (xs[0] ?? []).map((first, i) => xs.slice(1).reduce((sum, x) => mapCharges(sum, x[i]!, (a, b) => a + b), first));

/** The split as one showroom's own books: of every line, that showroom's part. */
export function splitOfUnit(split: readonly DeptMonthSplit[], unit: string): DeptMonthSplit[] {
  const own = (l: SplitPnlLine): SplitPnlLine => ({
    code: l.code, name: l.name, cells: { showroom: l.units?.[unit] ?? 0 },
    ...(l.estUnits ? { est: { showroom: l.estUnits[unit] ?? 0 } } : {}),
  });
  return split.map((m) => {
    const blocks = {} as DeptMonthSplit['blocks'];
    for (const { block } of PNL_BLOCKS) blocks[block] = m.blocks[block].map(own);
    return { month: m.month, blocks };
  });
}

/** A figure's key on the showrooms' one tree: whose, and in which month. */
export const unitMonth = (unit: string, month: string): string => `${unit}|${month}`;

/** Every showroom's own P&L on the P&L's one tree, each figure keyed `unitMonth`, so a page adds up the
    showrooms and the months it is asked for. */
export type ShowroomsView = {
  units: ShowroomUnit[];
  tree: PnlLaid;
  between: LaidNode[];
  perMonth: Array<DeptViewMonth & { unit: string }>;
  orders: Record<string, { counted: number; notDelivered: number }>;
  estimated: Estimated;
};

type Cells = Record<string, number>;
const sumOf = (cells: Cells): number => Object.values(cells).reduce((a, b) => a + b, 0);

function mergeNodes(of: ReadonlyArray<{ unit: string; nodes: readonly LaidNode[] }>, inOrder: readonly LaidNode[]): LaidNode[] {
  const by = new Map<string, { node: LaidNode; cells: Cells }>();
  for (const { unit, nodes } of of) {
    for (const n of nodes) {
      const cur = by.get(n.id) ?? { node: n, cells: {} };
      for (const [m, v] of Object.entries(n.cells ?? {})) if (v !== 0) cur.cells[unitMonth(unit, m)] = v;
      by.set(n.id, cur);
    }
  }
  const rank = new Map(inOrder.map((n, i) => [n.id, i] as const));
  return [...by.values()].sort((a, b) => (rank.get(a.node.id) ?? rank.size) - (rank.get(b.node.id) ?? rank.size))
    .map(({ node, cells }) => ({ ...node, cells, amountSen: sumOf(cells) }));
}

/** `lines`: each unit's own P&L (splitOfUnit, deptLines); `whole`: the Showroom's, for the figures' order. */
export function buildShowroomsView(input: {
  units: readonly ShowroomUnit[]; lines: ReadonlyMap<string, DeptLines>; whole: DeptLines;
  months: readonly string[]; bases: ReadonlyMap<string, ReadonlyMap<string, number>>;
  layout: LayoutBlocks; companyId: number;
}): ShowroomsView {
  const of = input.units.flatMap((u) => { const dl = input.lines.get(u.key); return dl ? [{ unit: u.key, dl }] : []; });
  const tree = layOutPnl(eachPnlBlock((block) => {
    const by = new Map<string, LaidLine & { cells: Cells }>();
    for (const { unit, dl } of of) {
      for (const l of dl.blocks[block].lines) {
        const key = l.key ?? l.code;
        const cur = by.get(key) ?? { ...l, cells: {}, amountSen: 0 };
        for (const [m, v] of Object.entries(l.cells ?? {})) cur.cells[unitMonth(unit, m)] = v;
        if (l.label && !cur.label) cur.label = l.label;
        by.set(key, cur);
      }
    }
    const lines = [...by.values()].map((l) => ({ ...l, amountSen: sumOf(l.cells) })).sort((a, b) => a.code.localeCompare(b.code));
    return { lines, figures: mergeNodes(of.map((x) => ({ unit: x.unit, nodes: x.dl.blocks[block].figures })), input.whole.blocks[block].figures) };
  }), input.layout, input.companyId, null);
  const between = mergeNodes(of.map((x) => ({ unit: x.unit, nodes: x.dl.between })), input.whole.between);
  const estimated: Estimated = {};
  for (const { unit, dl } of of) {
    for (const [key, byMonth] of Object.entries(dl.estimated)) {
      const row = estimated[key] ?? (estimated[key] = {});
      for (const [m, sen] of Object.entries(byMonth)) row[unitMonth(unit, m)] = sen;
    }
  }
  return {
    units: [...input.units],
    tree,
    between,
    perMonth: of.flatMap(({ unit }) => viewMonths({ tree, between, cell: (m) => unitMonth(unit, m) }, input.months, input.bases.get(unit) ?? null).map((m) => ({ unit, ...m }))),
    orders: Object.fromEntries(of.flatMap(({ unit, dl }) => (dl.orders ? [[unit, dl.orders] as const] : []))),
    estimated,
  };
}
