// ----------------------------------------------------------------------------
// report-layout — a Finance report's LAYOUT: the tree of categories the owner
// arranges over his chart of accounts (owner 2026-09-14: 我想要有 level，父子
// account 分层 … 我要能自己调动排版，然后能自己加大 categories; docs/bugs/0911).
//
// ONE tree per report, SHARED by every company (做公用然后选要不要，类似 chart of
// account): a category carries the ids of the companies that UNTICKED it, and
// an account a company's chart does not carry, or that booked nothing in the
// period, simply never prints there. The tree is presentation only: it groups,
// orders and names, and no line's own figure depends on it. On the P&L it also
// says which block a line stands in (owner 2026-12-28: 「P&L 也要能随便拖， total
// sub total会自动算」): the blocks' totals, gross profit and profit before tax add
// up what stands in them, the net profit never changes (layOutPnl). On the other
// reports the chart's SECTION decides the block, and an account in another
// block's tree is as good as not placed.
//
// The default tree is the chart's own: a header account (one with children)
// becomes a category named after it, its sub-accounts beneath, the leaves as
// lines; a block that spans more than one section (trading income = SALES +
// SALES ADJUSTMENTS) gets one category per section first. Whatever a stored
// tree does not place — a code created after it was saved, one moved to
// another section on the chart page, one under a category this company
// unticked — prints under "Unassigned" at the block's foot, never vanishes.
//
// Four reports draw on it (docs/bugs/0912 added the last three): the P&L
// (% of sales), the Balance Sheet (% of total assets, both sides), the
// Performance P&L's account part — its other income and its expenses, the
// computed operating expense standing where the account it replaces sits —
// and the Cash Flow (Receipts & Payments until 2026-09-18), whose one block
// is ONE tree over the whole chart with a DIRECTION on every line (owner
// 2026-09-18, his two cash-flow workbooks): a top category is In or Out, an
// account line under it is In, Out or Net — so one account may print twice
// (Customer / (-) Refund to Customer), an Out line under an In category
// prints negative (Repayment under Loan From/(Repayment)), a Net line is
// in − out (Loan - MBB) — a subtotal line anywhere at the top level is the
// running sum of everything above it (Net operation surplus), and a
// category's subtotal prints under its own name (Total Cash In). Every
// account's money in and money out is placed at most once; whatever is not
// placed prints under Unassigned receipts / payments so the surplus always
// equals closing − opening. The default tree, and a tree saved before
// directions existed, is RECEIPTS (In, every account In) over PAYMENTS
// (Out, every account Out) — the report as it always read.
// ----------------------------------------------------------------------------

import { ACCOUNT_SECTIONS, defaultSectionFor } from '../scm/lib/account-sections';
import { SPLIT_MAX_PART, type CashSplit, type Flow, type Layout, type LayoutAccount, type LayoutCategory, type LayoutItem, type Side } from '../scm/shared/report-laying';

export {
  PNL_BLOCK_KEYS, SPLIT_MAX_PART, cashFlowLines, eachPnlBlock, laidDepth, laidLineNode, laidSum, layOutBlock, layOutCashFlow, layOutCashRows, layOutPnl, pctOf, pnlTotals,
  senIn, splitOf,
  type CashFlowLaid, type CashFlowRow, type CashSplit, type Flow, type LaidLine, type LaidNode, type Layout, type LayoutAccount, type LayoutBlocks, type LayoutCategory,
  type LayoutItem, type LayoutSubtotal, type PnlBlock, type PnlLaid, type PnlTotals, type SettleDeposit, type Side, type SplitTo,
} from '../scm/shared/report-laying';

export type ReportKey = 'pnl' | 'balance_sheet' | 'performance' | 'rp';

export type BlockDef = { key: string; title: string; sections: string[] };

const sectionsOfType = (type: string): string[] => ACCOUNT_SECTIONS.filter((s) => s.type === type).map((s) => s.section);
const ALL_SECTIONS: string[] = ACCOUNT_SECTIONS.map((s) => s.section);

export const REPORT_BLOCKS: Record<ReportKey, BlockDef[]> = {
  pnl: [
    { key: 'tradingIncome', title: 'Trading income', sections: ['SALES', 'SALES ADJUSTMENTS'] },
    { key: 'costOfSales', title: 'Cost of sales', sections: ['COST OF GOODS SOLD'] },
    { key: 'otherIncome', title: 'Other income', sections: ['OTHER INCOMES', 'EXTRA-ORDINARY INCOME'] },
    { key: 'expenses', title: 'Expenses', sections: ['EXPENSES'] },
    { key: 'taxation', title: 'Taxation', sections: ['TAXATION'] },
  ],
  balance_sheet: [
    { key: 'assets', title: 'Assets', sections: sectionsOfType('ASSET') },
    { key: 'liabilities', title: 'Liabilities', sections: sectionsOfType('LIABILITY') },
    { key: 'equity', title: 'Equity', sections: sectionsOfType('EQUITY') },
  ],
  performance: [
    { key: 'otherIncome', title: 'Other income', sections: ['OTHER INCOMES', 'EXTRA-ORDINARY INCOME'] },
    { key: 'expenses', title: 'Expenses', sections: ['EXPENSES'] },
  ],
  rp: [
    { key: 'accounts', title: 'Accounts — receipts and payments', sections: ALL_SECTIONS },
  ],
};

export const isReportKey = (s: unknown): s is ReportKey =>
  typeof s === 'string' && Object.prototype.hasOwnProperty.call(REPORT_BLOCKS, s);

export const FLOWS: readonly Flow[] = ['in', 'out', 'net'];
export const SIDES: readonly Side[] = ['in', 'out'];

/** One chart definition, as the union across companies hands it over. */
export type ChartAccount = { code: string; name: string; type: string; parentCode: string | null; section: string | null };

export const LAYOUT_MAX_DEPTH = 8;
export const LAYOUT_MAX_ITEMS = 5000;
export const LAYOUT_MAX_LABEL = 80;

const sectionOf = (a: ChartAccount): string => a.section ?? defaultSectionFor(a.type, a.code);
const SECTION_ORDER = new Map(ACCOUNT_SECTIONS.map((s, i) => [s.section, i]));
const bySectionThenCode = (sections: string[]) => (a: ChartAccount, b: ChartAccount): number =>
  ((SECTION_ORDER.get(sectionOf(a)) ?? sections.indexOf(sectionOf(a))) - (SECTION_ORDER.get(sectionOf(b)) ?? sections.indexOf(sectionOf(b))))
  || a.code.localeCompare(b.code);

export function defaultLayout(report: ReportKey, accounts: ChartAccount[]): Layout {
  const blocks: Record<string, LayoutItem[]> = {};
  for (const block of REPORT_BLOCKS[report]) {
    const mine = accounts.filter((a) => block.sections.includes(sectionOf(a)));
    const codes = new Set(mine.map((a) => a.code));
    const under = new Map<string | null, ChartAccount[]>();
    for (const a of mine) {
      const parent = a.parentCode && codes.has(a.parentCode) && a.parentCode !== a.code ? a.parentCode : null;
      const list = under.get(parent) ?? [];
      list.push(a);
      under.set(parent, list);
    }
    for (const list of under.values()) list.sort(bySectionThenCode(block.sections));
    const seen = new Set<string>();
    const build = (a: ChartAccount, depth: number): LayoutItem => {
      seen.add(a.code);
      const kids = (under.get(a.code) ?? []).filter((k) => !seen.has(k.code));
      if (kids.length === 0 || depth >= LAYOUT_MAX_DEPTH - 1) return { kind: 'account', code: a.code };
      return { kind: 'category', id: `acc:${a.code}`, label: a.name, code: a.code, children: kids.map((k) => build(k, depth + 1)) };
    };
    const roots = under.get(null) ?? [];
    if (block.sections.length > 1) {
      blocks[block.key] = block.sections
        .map((s) => ({ kind: 'category' as const, id: `sec:${s}`, label: s, children: roots.filter((a) => sectionOf(a) === s).map((a) => build(a, 1)) }))
        .filter((c) => c.children.length > 0);
    } else {
      blocks[block.key] = roots.map((a) => build(a, 0));
    }
  }
  if (report === 'rp') blocks.accounts = wrapCashFlowSides(blocks.accounts ?? []);
  return { version: 1, blocks };
}

export type LayoutCheck = { ok: true; layout: Layout } | { ok: false; reason: string };

const ID_RE = /^[A-Za-z0-9:_./ -]{1,64}$/;

/* The Settlement / Deposit split, a category's or an account line's alike (owner 2026-11-09). */
const splitPart = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= SPLIT_MAX_PART;
const readSplit = (raw: unknown): CashSplit | null => {
  const sp = raw as Record<string, unknown> | null;
  if (!sp || typeof sp !== 'object' || !splitPart(sp.settlement) || !splitPart(sp.deposit) || sp.settlement + sp.deposit === 0) return null;
  return { settlement: sp.settlement, deposit: sp.deposit };
};
const splitRefused = (who: string): string =>
  `${who}: the Settlement / Deposit split is two whole parts from 0 to ${SPLIT_MAX_PART}, not both 0.`;

export function validateLayout(report: ReportKey, rawIn: unknown): LayoutCheck {
  const raw = report === 'rp' ? upgradeCashFlowLayout(rawIn) : rawIn;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'The layout must be an object.' };
  const top = raw as { version?: unknown; blocks?: unknown };
  if (top.version !== 1) return { ok: false, reason: 'The layout version must be 1.' };
  if (!top.blocks || typeof top.blocks !== 'object' || Array.isArray(top.blocks)) return { ok: false, reason: 'The layout needs its blocks.' };
  const wanted = REPORT_BLOCKS[report].map((b) => b.key);
  const given = Object.keys(top.blocks as object);
  const extra = given.filter((k) => !wanted.includes(k));
  if (extra.length > 0) return { ok: false, reason: `Unknown block: ${extra.join(', ')}.` };
  const cashFlow = report === 'rp';
  const ids = new Set<string>();
  const codes = new Set<string>();
  const inPlaced = new Set<string>();
  const outPlaced = new Set<string>();
  let count = 0;
  const walk = (items: unknown, depth: number, where: string, side: Side | null): LayoutItem[] | string => {
    if (!Array.isArray(items)) return `${where}: children must be a list.`;
    if (depth > LAYOUT_MAX_DEPTH) return `${where}: deeper than ${LAYOUT_MAX_DEPTH} levels.`;
    const out: LayoutItem[] = [];
    for (const it of items) {
      count += 1;
      if (count > LAYOUT_MAX_ITEMS) return `More than ${LAYOUT_MAX_ITEMS} items.`;
      if (!it || typeof it !== 'object') return `${where}: an item is not an object.`;
      const o = it as Record<string, unknown>;
      if (o.kind === 'account') {
        const code = typeof o.code === 'string' ? o.code.trim() : '';
        if (!code || code.length > 32) return `${where}: an account needs its code.`;
        if (cashFlow) {
          if (side === null) return `Cash Flow: ${code} must sit inside an In or Out category.`;
          const flow = typeof o.flow === 'string' && (FLOWS as readonly string[]).includes(o.flow) ? (o.flow as Flow) : side;
          if (flow !== 'out' && inPlaced.has(code)) return `${code}'s money in is placed twice.`;
          if (flow !== 'in' && outPlaced.has(code)) return `${code}'s money out is placed twice.`;
          if (flow !== 'out') inPlaced.add(code);
          if (flow !== 'in') outPlaced.add(code);
          const line: LayoutAccount = { kind: 'account', code, flow };
          if (o.split !== undefined) {
            const split = readSplit(o.split);
            if (!split) return splitRefused(code);
            line.split = split;
          }
          out.push(line);
        } else {
          if (codes.has(code)) return `${code} is placed twice.`;
          codes.add(code);
          out.push({ kind: 'account', code });
        }
      } else if (o.kind === 'subtotal') {
        if (!cashFlow || depth !== 1) return `${where}: a subtotal line belongs to the Cash Flow layout, at the top level.`;
        const id = typeof o.id === 'string' ? o.id.trim() : '';
        if (!ID_RE.test(id)) return `${where}: a subtotal needs an id (letters, digits, spaces, : _ . / -).`;
        if (ids.has(id)) return `Category id ${id} is used twice.`;
        ids.add(id);
        const label = typeof o.label === 'string' ? o.label.trim() : '';
        if (!label) return `Subtotal ${id} has no name.`;
        if (label.length > LAYOUT_MAX_LABEL) return `Subtotal ${id}: the name is longer than ${LAYOUT_MAX_LABEL} characters.`;
        out.push({ kind: 'subtotal', id, label });
      } else if (o.kind === 'category') {
        const id = typeof o.id === 'string' ? o.id.trim() : '';
        if (!ID_RE.test(id)) return `${where}: a category needs an id (letters, digits, spaces, : _ . / -).`;
        if (ids.has(id)) return `Category id ${id} is used twice.`;
        ids.add(id);
        const label = typeof o.label === 'string' ? o.label.trim() : '';
        if (!label) return `Category ${id} has no name.`;
        if (label.length > LAYOUT_MAX_LABEL) return `Category ${id}: the name is longer than ${LAYOUT_MAX_LABEL} characters.`;
        const code = typeof o.code === 'string' && o.code.trim() ? o.code.trim() : undefined;
        let hiddenFor: number[] | undefined;
        if (o.hiddenFor !== undefined) {
          if (!Array.isArray(o.hiddenFor) || !o.hiddenFor.every((n) => Number.isInteger(n))) return `Category ${id}: hiddenFor must list company ids.`;
          hiddenFor = [...new Set(o.hiddenFor as number[])].sort((a, b) => a - b);
        }
        let catSide: Side | undefined;
        let totalLabel: string | undefined;
        if (cashFlow && depth === 1) {
          if (typeof o.flow !== 'string' || !(SIDES as readonly string[]).includes(o.flow)) return `Cash Flow: ${label} must be In or Out.`;
          catSide = o.flow as Side;
        }
        const tl = typeof o.totalLabel === 'string' ? o.totalLabel.trim() : '';
        if (tl.length > LAYOUT_MAX_LABEL) return `Category ${id}: the subtotal name is longer than ${LAYOUT_MAX_LABEL} characters.`;
        if (tl) totalLabel = tl;
        /* Cash Flow only, at any depth: the Settlement / Deposit split, in whole parts (owner 2026-11-09). */
        let split: CashSplit | undefined;
        if (cashFlow && o.split !== undefined) {
          const sp = readSplit(o.split);
          if (!sp) return splitRefused(label);
          split = sp;
        }
        const children = walk(o.children ?? [], depth + 1, `Category ${label}`, cashFlow ? (catSide ?? side) : null);
        if (typeof children === 'string') return children;
        const cat: LayoutCategory = { kind: 'category', id, label, children };
        if (code) cat.code = code;
        if (hiddenFor && hiddenFor.length > 0) cat.hiddenFor = hiddenFor;
        if (catSide) cat.flow = catSide;
        if (totalLabel) cat.totalLabel = totalLabel;
        if (split) cat.split = split;
        out.push(cat);
      } else {
        return `${where}: an item must be an account, a category or a subtotal.`;
      }
    }
    return out;
  };
  const blocks: Record<string, LayoutItem[]> = {};
  for (const key of wanted) {
    const items = walk((top.blocks as Record<string, unknown>)[key] ?? [], 1, `Block ${key}`, null);
    if (typeof items === 'string') return { ok: false, reason: items };
    blocks[key] = items;
  }
  return { ok: true, layout: { version: 1, blocks } };
}

/** Every account code under the layout category `id` (its header account, its lines, its sub-categories'). */
export const codesUnder = (items: LayoutItem[], id: string, inside = false): string[] => {
  const out: string[] = [];
  for (const it of items) {
    if (it.kind === 'account') {
      if (inside) out.push(it.code);
      continue;
    }
    if (it.kind === 'subtotal') continue;
    const hit = inside || it.id === id;
    if (hit && it.code) out.push(it.code);
    out.push(...codesUnder(it.children, id, hit));
  }
  return out;
};

/** The P&L's layout once the Chart of Accounts has moved `codes` to `section`: a line the layout has in another block than that
    section's comes off it, to wait under Unassigned in its new block. Null when none does, or the section is not on the P&L. */
export function pnlLayoutOnChartMove(layout: Layout, codes: readonly string[], section: string): Layout | null {
  const to = REPORT_BLOCKS.pnl.find((b) => b.sections.includes(section))?.key;
  if (!to) return null;
  let taken = false;
  const isMoved = (code: string | undefined): boolean => {
    const moved = code !== undefined && codes.includes(code);
    taken ||= moved;
    return moved;
  };
  const without = (items: readonly LayoutItem[]): LayoutItem[] => items.flatMap((it): LayoutItem[] => {
    if (it.kind === 'subtotal') return [it];
    if (it.kind === 'account') return isMoved(it.code) ? [] : [it];
    const { code, ...rest } = it;
    return [{ ...rest, ...(code !== undefined && !isMoved(code) ? { code } : {}), children: without(it.children) }];
  });
  const blocks = Object.fromEntries(Object.entries(layout.blocks).map(([key, items]) => [key, key === to ? items : without(items)]));
  return taken ? { version: 1, blocks } : null;
}

/* ── The Cash Flow tree (owner 2026-09-18) ──────────────────────────────── */

const SIDE_ID = { in: 'side:in', out: 'side:out' } as const;

/** The chart's tree twice, as a Cash Flow tree: RECEIPTS (In, every account
    In) over PAYMENTS (Out, every account Out) — today's report. Category ids
    are prefixed by their side so the two copies never collide. */
export function wrapCashFlowSides(items: LayoutItem[]): LayoutItem[] {
  const retag = (list: LayoutItem[], side: Side): LayoutItem[] => list.flatMap((it): LayoutItem[] => {
    if (it.kind === 'account') return [{ kind: 'account', code: it.code, flow: side }];
    if (it.kind === 'subtotal') return [];
    const cat: LayoutCategory = { kind: 'category', id: `${side}:${it.id}`, label: it.label, children: retag(it.children, side) };
    if (it.code) cat.code = it.code;
    if (it.hiddenFor && it.hiddenFor.length > 0) cat.hiddenFor = [...it.hiddenFor];
    return [cat];
  });
  return [
    { kind: 'category', id: SIDE_ID.in, label: 'RECEIPTS', flow: 'in', totalLabel: 'Total receipts', children: retag(items, 'in') },
    { kind: 'category', id: SIDE_ID.out, label: 'PAYMENTS', flow: 'out', totalLabel: 'Total payments', children: retag(items, 'out') },
  ];
}

/** Whether a Cash Flow tree already carries directions: every top-level item
    is a subtotal or a category with a side. An empty tree counts as typed. */
export const isCashFlowTyped = (items: unknown): boolean =>
  Array.isArray(items) && items.every((it) => {
    if (!it || typeof it !== 'object') return false;
    const o = it as Record<string, unknown>;
    return o.kind === 'subtotal' || (o.kind === 'category' && (o.flow === 'in' || o.flow === 'out'));
  });

const hasDirections = (items: unknown): boolean =>
  Array.isArray(items) && items.some((it) => {
    if (!it || typeof it !== 'object') return false;
    const o = it as Record<string, unknown>;
    return o.kind === 'subtotal' || o.flow !== undefined || o.totalLabel !== undefined || hasDirections(o.children);
  });

/** A Cash Flow tree from before directions existed (one tree, laid out twice
    by the report) becomes the same two-sided report as a typed tree. A tree
    that carries any direction mark is the new editor's and is handed back
    untouched for the validator to check in full. */
export function upgradeCashFlowLayout(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const top = raw as { version?: unknown; blocks?: unknown };
  if (top.version !== 1 || !top.blocks || typeof top.blocks !== 'object' || Array.isArray(top.blocks)) return raw;
  const items = (top.blocks as Record<string, unknown>).accounts;
  if (!Array.isArray(items) || hasDirections(items)) return raw;
  return { version: 1, blocks: { accounts: wrapCashFlowSides(items as LayoutItem[]) } };
}

/** A Cash Flow category an account's money prints directly under. */
export type CashFlowHome = { id: string; label: string };

/** Cash Flow: the category each account's money in and money out prints directly under for
    this company, as layOutCashFlow places it — the first placing wins, a header account sits in
    its own category, an unticked category places nothing. An account the tree does not place
    (it prints under Unassigned) has no home. */
export function cashFlowHomes(items: LayoutItem[], companyId: number): { in: Map<string, CashFlowHome>; out: Map<string, CashFlowHome> } {
  const homes = { in: new Map<string, CashFlowHome>(), out: new Map<string, CashFlowHome>() };
  const put = (code: string, flow: Flow, home: CashFlowHome): void => {
    if (flow !== 'out' && !homes.in.has(code)) homes.in.set(code, home);
    if (flow !== 'in' && !homes.out.has(code)) homes.out.set(code, home);
  };
  const walk = (list: LayoutItem[], side: Side, home: CashFlowHome): void => {
    for (const it of list) {
      if (it.kind === 'account') { put(it.code, it.flow ?? side, home); continue; }
      if (it.kind === 'subtotal' || it.hiddenFor?.includes(companyId)) continue;
      const mine = { id: it.id, label: it.label };
      if (it.code) put(it.code, side, mine);
      walk(it.children, side, mine);
    }
  };
  for (const it of items) {
    if (it.kind !== 'category' || it.hiddenFor?.includes(companyId)) continue;
    walk(it.children, it.flow ?? 'in', { id: it.id, label: it.label });
  }
  return homes;
}

