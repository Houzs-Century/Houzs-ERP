// ----------------------------------------------------------------------------
// report-laying — a Finance report's figures laid on its layout's tree: the P&L's and
// the Balance Sheet's blocks, a department's own, and the Cash Flow. The server lays
// each report it works out; the page lays one it has read again when a line is dragged
// on it (owner 2026-12-28: 「我希望houzs的报表特别是cash flow， pnl都要能拖」), so no figure
// is read again and the row stands where the server will stand it. Pure, and the same
// file on both sides. What a layout may be is the server's acc/report-layout.ts.
// ----------------------------------------------------------------------------

import { isRebateKey } from './forecast-rebates';

/** Cash Flow: which way a line reads — money in, money out, or in − out. */
export type Flow = 'in' | 'out' | 'net';
/** Cash Flow: a top category's side — it feeds Total Cash In or Total Cash Out. */
export type Side = 'in' | 'out';

/** Cash Flow only (owner 2026-11-09, his Receipt & Payment workbook): how a category's
    money splits between the Settlement and the Deposit columns, in whole parts —
    1 : 0 all Settlement, 0 : 1 all Deposit, 1 : 2 a third and two thirds. A category
    without one follows the category above it; with none anywhere above, its lines are
    not split and print one figure a month. An account line may carry its own (owner
    2026-11-25: 我希望每个都可以自由调), which wins over its category's. */
export type CashSplit = { settlement: number; deposit: number };
export const SPLIT_MAX_PART = 99;
/** Where a line's money goes when the line itself says (a customer's order payment by its kind). */
export type SplitTo = 'settlement' | 'deposit';
/** A node's figure in the two columns; absent when anything under it is not split. */
export type SettleDeposit = { settlementSen: number; depositSen: number };

export type LayoutAccount = {
  kind: 'account';
  code: string;
  flow?: Flow;
  split?: CashSplit;
};
export type LayoutCategory = {
  kind: 'category';
  id: string;
  label: string;
  code?: string;
  hiddenFor?: number[];
  flow?: Side;
  totalLabel?: string;
  split?: CashSplit;
  children: LayoutItem[];
};
/** Cash Flow only: a running-sum line at the top level — everything above it, In less Out. */
export type LayoutSubtotal = { kind: 'subtotal'; id: string; label: string };
export type LayoutItem = LayoutAccount | LayoutCategory | LayoutSubtotal;
export type Layout = { version: 1; blocks: Record<string, LayoutItem[]> };

export type LaidLine = {
  code: string;
  name: string;
  amountSen: number;
  key?: string;
  label?: string;
  cells?: Record<string, number>;
  group?: { id: string; label: string };
  splitTo?: SplitTo;
  category?: string;
};
export type LaidNode = {
  kind: 'category' | 'account' | 'unassigned' | 'subtotal';
  id: string;
  label: string;
  code?: string;
  key?: string;
  amountSen: number;
  pct: number | null;
  cells?: Record<string, number>;
  flow?: Flow;
  totalLabel?: string;
  sd?: SettleDeposit;
  children: LaidNode[];
};

/** % of a base, one decimal, null when the base is nothing — the one
    rounding every line, subtotal and total share. */
export const pctOf = (sen: number, baseSen: number | null): number | null =>
  baseSen === null || baseSen === 0 ? null : Math.round((sen / baseSen) * 1000) / 10;

const keyOf = (l: LaidLine): string => l.key ?? l.code;

/** One line as a leaf of the tree — named "code · name", the Cash Flow's own
    spelling, on every report alike (owner 2026-09-19: P&L 那边的 account 显示要和
    cash flow 一样). */
export const laidLineNode = (l: LaidLine, baseSen: number | null): LaidNode => {
  const key = keyOf(l);
  const node: LaidNode = {
    kind: 'account', id: `acc:${key}`, label: l.label ?? `${l.code} · ${l.name}`, code: l.code, key,
    amountSen: l.amountSen, pct: pctOf(l.amountSen, baseSen), children: [],
  };
  if (l.cells) node.cells = { ...l.cells };
  return node;
};

const sumCells = (nodes: LaidNode[]): Record<string, number> | undefined => {
  let any = false;
  const out: Record<string, number> = {};
  for (const n of nodes) {
    if (!n.cells) continue;
    any = true;
    for (const [k, v] of Object.entries(n.cells)) out[k] = (out[k] ?? 0) + v;
  }
  return any ? out : undefined;
};

const sumSd = (nodes: LaidNode[]): SettleDeposit | undefined => {
  if (nodes.length === 0 || nodes.some((n) => !n.sd)) return undefined;
  return nodes.reduce((a, n) => ({ settlementSen: a.settlementSen + n.sd!.settlementSen, depositSen: a.depositSen + n.sd!.depositSen }), { settlementSen: 0, depositSen: 0 });
};

const groupNode = (kind: 'category' | 'unassigned', id: string, label: string, kids: LaidNode[], baseSen: number | null): LaidNode => {
  const amountSen = kids.reduce((s, n) => s + n.amountSen, 0);
  const node: LaidNode = { kind, id, label, amountSen, pct: pctOf(amountSen, baseSen), children: kids };
  const cells = sumCells(kids);
  if (cells) node.cells = cells;
  const sd = sumSd(kids);
  if (sd) node.sd = sd;
  return node;
};

/** A line's figure in the two columns: where the line itself says, else by its category's
    parts — the Settlement share rounded to the sen, Deposit the rest, so the two always
    add up to the line; with neither, the line is not split. */
export const splitOf = (amountSen: number, to: SplitTo | undefined, split: CashSplit | undefined): SettleDeposit | undefined => {
  if (to === 'settlement') return { settlementSen: amountSen, depositSen: 0 };
  if (to === 'deposit') return { settlementSen: 0, depositSen: amountSen };
  if (!split) return undefined;
  const settlementSen = Math.round((amountSen * split.settlement) / (split.settlement + split.deposit));
  return { settlementSen, depositSen: amountSen - settlementSen };
};

type Leaf = { at: string; key: string; node: LaidNode };
const leafOf = (l: LaidLine, baseSen: number | null): Leaf => ({ at: l.code, key: keyOf(l), node: laidLineNode(l, baseSen) });

function layOutLeaves(items: LayoutItem[], leaves: readonly Leaf[], companyId: number, baseSen: number | null): LaidNode[] {
  const byCode = new Map<string, Leaf[]>();
  for (const l of leaves) byCode.set(l.at, [...(byCode.get(l.at) ?? []), l]);
  const placed = new Set<string>();
  const take = (code: string | undefined): LaidNode[] => {
    if (!code) return [];
    const ls = (byCode.get(code) ?? []).filter((l) => !placed.has(l.key));
    for (const l of ls) placed.add(l.key);
    return ls.map((l) => l.node);
  };
  const walk = (list: LayoutItem[]): LaidNode[] => {
    const out: LaidNode[] = [];
    for (const it of list) {
      if (it.kind === 'account') {
        out.push(...take(it.code));
        continue;
      }
      if (it.kind === 'subtotal') continue;
      if (it.hiddenFor?.includes(companyId)) continue;
      /* A header that booked something itself (older than 父户不记账) prints
         first inside its own category. */
      const kids: LaidNode[] = [...take(it.code), ...walk(it.children)];
      if (kids.length === 0) continue;
      const node = groupNode('category', it.id, it.label, kids, baseSen);
      if (it.code) node.code = it.code;
      if (it.totalLabel) node.totalLabel = it.totalLabel;
      out.push(node);
    }
    return out;
  };
  const nodes = walk(items);
  const rest = leaves.filter((l) => !placed.has(l.key)).map((l) => l.node);
  if (rest.length > 0) nodes.push(groupNode('unassigned', 'unassigned', 'Unassigned', rest, baseSen));
  return nodes;
}

/**
 * Lay one block's lines (the flat, sectioned figures the report computed)
 * onto that block's tree for ONE company. A category prints only when
 * something under it did (a category with no figures never appears, as on
 * AutoCount's statements); a category this company unticked is skipped
 * with its subtree; every line the tree did not place — new code, moved
 * section, unticked category — goes under "Unassigned" at the foot, so the
 * block's total is always the sum of what is printed. A code that carries
 * several rows (a control account by party, a transfer) prints them all
 * where the code sits.
 */
export const layOutBlock = (items: LayoutItem[], lines: LaidLine[], companyId: number, baseSen: number | null): LaidNode[] =>
  layOutLeaves(items, lines.map((l) => leafOf(l, baseSen)), companyId, baseSen);

/** The same with the block's figures that are no account's (a supplier's rebates, estimated): the tree places each by its id,
    as an account by its code (owner 2026-12-28), an unplaced one under Unassigned like an account. */
export const layOutWithFigures = (items: LayoutItem[], lines: LaidLine[], figures: readonly LaidNode[], companyId: number): LaidNode[] =>
  layOutLeaves(items, [...lines.map((l) => leafOf(l, null)), ...figures.map((f): Leaf => ({ at: f.id, key: f.id, node: f }))], companyId, null);

/** What a layout places a laid line by: an account by its code, a supplier's rebate by its key; null for what no layout
    places (the orders' product groups). */
export const placedBy = (n: Pick<LaidNode, 'code' | 'id'>): string | null => n.code ?? (isRebateKey(n.id) ? n.id : null);

const linesUnder = (n: LaidNode): LaidNode[] => (n.kind === 'account' ? [n] : n.children.flatMap(linesUnder));
const byCode = (a: LaidNode, b: LaidNode): number =>
  Number(a.code === undefined) - Number(b.code === undefined) || (a.code ?? '').localeCompare(b.code ?? '');

/** A laid block on another tree: its own lines, each where that tree has it; the unplaced keep their order, one that leaves
    the tree goes among them by its code. What no layout places stays at the foot, as it stood. */
export function layOutAgain(nodes: readonly LaidNode[], items: LayoutItem[], companyId: number, baseSen: number | null): LaidNode[] {
  const own = nodes.filter((n) => n.kind === 'account' && placedBy(n) === null);
  const lines = nodes.flatMap((n) => (n.kind === 'unassigned' ? n.children : []));
  for (const line of nodes.filter((n) => n.kind !== 'unassigned' && !own.includes(n)).flatMap(linesUnder)) {
    const at = lines.findIndex((x) => byCode(line, x) < 0);
    lines.splice(at < 0 ? lines.length : at, 0, line);
  }
  return [...layOutLeaves(items, lines.map((n): Leaf => ({ at: placedBy(n) ?? n.id, key: n.key ?? n.id, node: n })), companyId, baseSen), ...own];
}

/** How deep a laid-out tree goes (1 = only top-level rows) — the L1..Ln buttons. */
export const laidDepth = (nodes: LaidNode[]): number =>
  nodes.reduce((d, n) => Math.max(d, 1 + (n.children.length > 0 ? laidDepth(n.children) : 0)), 0);

export type CashFlowLaid = {
  nodes: LaidNode[];
  inSen: number;
  outSen: number;
};

const scaled = (cells: Record<string, number> | undefined, by: 1 | -1): Record<string, number> | undefined =>
  cells ? Object.fromEntries(Object.entries(cells).map(([k, v]) => [k, by * v])) : undefined;
const addCells = (a: Record<string, number> | undefined, b: Record<string, number> | undefined): Record<string, number> | undefined => {
  if (!a && !b) return undefined;
  const out: Record<string, number> = { ...(a ?? {}) };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = (out[k] ?? 0) + v;
  return out;
};

/**
 * The period's receipts and payments on the Cash Flow tree. A line's figure
 * is oriented to its top category: under an In category an In line is
 * positive, an Out line negative, a Net line in − out; under an Out category
 * the other way round. A subtotal line is everything above it, In less Out.
 * A category a company unticked is skipped with its subtree; whatever the
 * tree does not place prints under Unassigned receipts / payments at the
 * foot, so inSen − outSen is always receipts − payments. % of the side's
 * total on every line.
 */
export function layOutCashFlow(items: LayoutItem[], receipts: LaidLine[], payments: LaidLine[], companyId: number): CashFlowLaid {
  const byCode = (lines: LaidLine[]): Map<string, LaidLine[]> => {
    const m = new Map<string, LaidLine[]>();
    for (const l of lines) m.set(l.code, [...(m.get(l.code) ?? []), l]);
    return m;
  };
  const inBy = byCode(receipts);
  const outBy = byCode(payments);
  const byCategory = (lines: LaidLine[]): Map<string, LaidLine[]> => {
    const m = new Map<string, LaidLine[]>();
    for (const l of lines) if (l.category) m.set(l.category, [...(m.get(l.category) ?? []), l]);
    return m;
  };
  const inByCategory = byCategory(receipts);
  const outByCategory = byCategory(payments);
  const inPlaced = new Set<string>();
  const outPlaced = new Set<string>();
  const leaf = (l: LaidLine, by: 1 | -1, flow: Flow, split?: CashSplit): LaidNode => {
    const node = laidLineNode({ ...l, amountSen: by * l.amountSen, cells: scaled(l.cells, by) }, null);
    node.id = `${flow}:${node.id}`;
    node.flow = flow;
    if (l.category) delete node.code;
    const sd = splitOf(node.amountSen, l.splitTo, split);
    if (sd) node.sd = sd;
    return node;
  };
  const takeHere = (id: string, side: Side, split: CashSplit | undefined): LaidNode[] =>
    ([['in', inByCategory, inPlaced], ['out', outByCategory, outPlaced]] as const).flatMap(([flow, by, placed]) => {
      const ls = (by.get(id) ?? []).filter((l) => !placed.has(keyOf(l)));
      for (const l of ls) placed.add(keyOf(l));
      return ls.map((l) => leaf(l, flow === side ? 1 : -1, flow, split));
    });
  const grouped = (pairs: Array<{ line: LaidLine; node: LaidNode }>, flow: Flow, code: string): LaidNode[] => {
    const out: Array<LaidNode | { gid: string; label: string; kids: LaidNode[] }> = [];
    for (const { line, node } of pairs) {
      if (!line.group) { out.push(node); continue; }
      const gid = `${flow}:grp:${code}:${line.group.id}`;
      const at = out.find((o) => 'gid' in o && o.gid === gid) as { kids: LaidNode[] } | undefined;
      if (at) at.kids.push(node);
      else out.push({ gid, label: line.group.label, kids: [node] });
    }
    return out.map((o) => ('gid' in o ? groupNode('category', o.gid, o.label, o.kids, null) : o));
  };
  const take = (code: string, flow: Flow, side: Side, split: CashSplit | undefined): LaidNode[] => {
    if (flow === 'in' || flow === 'out') {
      const placed = flow === 'in' ? inPlaced : outPlaced;
      const ls = ((flow === 'in' ? inBy : outBy).get(code) ?? []).filter((l) => !placed.has(keyOf(l)));
      for (const l of ls) placed.add(keyOf(l));
      return grouped(ls.map((l) => ({ line: l, node: leaf(l, flow === side ? 1 : -1, flow, split) })), flow, code);
    }
    const ins = (inBy.get(code) ?? []).filter((l) => !inPlaced.has(keyOf(l)));
    const outs = (outBy.get(code) ?? []).filter((l) => !outPlaced.has(keyOf(l)));
    for (const l of ins) inPlaced.add(keyOf(l));
    for (const l of outs) outPlaced.add(keyOf(l));
    const keys = [...new Set([...ins, ...outs].map(keyOf))];
    return grouped(keys.map((key) => {
      const i = ins.find((l) => keyOf(l) === key);
      const o = outs.find((l) => keyOf(l) === key);
      const src = i ?? o!;
      const sign: 1 | -1 = side === 'in' ? 1 : -1;
      const amountSen = sign * ((i?.amountSen ?? 0) - (o?.amountSen ?? 0));
      const cells = addCells(scaled(i?.cells, sign), scaled(o?.cells, sign === 1 ? -1 : 1));
      const node = laidLineNode({ ...src, amountSen, cells }, null);
      node.id = `net:${node.id}`;
      node.flow = 'net';
      const sd = splitOf(amountSen, src.splitTo, split);
      if (sd) node.sd = sd;
      return { line: src, node };
    }), 'net', code);
  };
  /* `split`: the parts the category above passes down (owner 2026-11-09); an account
     line's own parts win over them (owner 2026-11-25). */
  const walk = (list: LayoutItem[], side: Side, split: CashSplit | undefined): LaidNode[] => {
    const out: LaidNode[] = [];
    for (const it of list) {
      if (it.kind === 'account') { out.push(...take(it.code, it.flow ?? side, side, it.split ?? split)); continue; }
      if (it.kind === 'subtotal') continue;
      if (it.hiddenFor?.includes(companyId)) continue;
      const mine = it.split ?? split;
      const kids: LaidNode[] = [...(it.code ? take(it.code, side, side, mine) : []), ...walk(it.children, side, mine), ...takeHere(it.id, side, mine)];
      if (kids.length === 0) continue;
      const node = groupNode('category', it.id, it.label, kids, null);
      if (it.code) node.code = it.code;
      if (it.totalLabel) node.totalLabel = it.totalLabel;
      out.push(node);
    }
    return out;
  };
  type Top = { node: LaidNode; side: Side | null };
  const tops: Top[] = [];
  for (const it of items) {
    if (it.kind === 'account') continue;
    if (it.kind === 'subtotal') { tops.push({ node: { kind: 'subtotal', id: it.id, label: it.label, amountSen: 0, pct: null, children: [] }, side: null }); continue; }
    const side = it.flow ?? 'in';
    if (it.hiddenFor?.includes(companyId)) continue;
    const kids = [...walk(it.children, side, it.split), ...takeHere(it.id, side, it.split)];
    if (kids.length === 0) continue;
    const node = groupNode('category', it.id, it.label, kids, null);
    node.flow = side;
    node.totalLabel = it.totalLabel ?? `Total ${it.label}`;
    if (it.code) node.code = it.code;
    tops.push({ node, side });
  }
  const restIn = receipts.filter((l) => !inPlaced.has(keyOf(l))).map((l) => leaf(l, 1, 'in'));
  const restOut = payments.filter((l) => !outPlaced.has(keyOf(l))).map((l) => leaf(l, 1, 'out'));
  if (restIn.length > 0) {
    const node = groupNode('unassigned', 'unassigned:in', 'Unassigned receipts', restIn, null);
    node.flow = 'in'; node.totalLabel = 'Total unassigned receipts';
    tops.push({ node, side: 'in' });
  }
  if (restOut.length > 0) {
    const node = groupNode('unassigned', 'unassigned:out', 'Unassigned payments', restOut, null);
    node.flow = 'out'; node.totalLabel = 'Total unassigned payments';
    tops.push({ node, side: 'out' });
  }
  const inSen = tops.filter((t) => t.side === 'in').reduce((s, t) => s + t.node.amountSen, 0);
  const outSen = tops.filter((t) => t.side === 'out').reduce((s, t) => s + t.node.amountSen, 0);
  /* Second pass: the %, and the running subtotals. In: % of the first In category,
     Total Cash In (owner 2026-11-05), so funding or other income never pushes a line
     past 100%; Out: % of the out side's total. */
  const inBase = tops.find((t) => t.side === 'in')?.node.amountSen || null;
  const withPct = (n: LaidNode, base: number | null): void => {
    n.pct = pctOf(n.amountSen, base);
    for (const k of n.children) withPct(k, base);
  };
  let running = 0;
  let runningCells: Record<string, number> | undefined;
  let runningSd: SettleDeposit | null = { settlementSen: 0, depositSen: 0 };
  for (const t of tops) {
    if (t.side === null) {
      t.node.amountSen = running;
      if (runningCells) t.node.cells = { ...runningCells };
      if (runningSd) t.node.sd = { ...runningSd };
      continue;
    }
    withPct(t.node, t.side === 'in' ? inBase : (outSen || null));
    const by: 1 | -1 = t.side === 'in' ? 1 : -1;
    running += by * t.node.amountSen;
    runningCells = addCells(runningCells, scaled(t.node.cells, by));
    runningSd = runningSd && t.node.sd
      ? { settlementSen: runningSd.settlementSen + by * t.node.sd.settlementSen, depositSen: runningSd.depositSen + by * t.node.sd.depositSen }
      : null;
  }
  return { nodes: tops.map((t) => t.node), inSen, outSen };
}

/** A row of the Cash Flow: the money in, or out, on one account, or on one party, transfer or kind of it. */
export type CashFlowRow = {
  key: string; code: string | null; name: string; cells: Record<string, number>; totalSen: number;
  group?: { id: string; label: string };
  /** The Settlement / Deposit column the row's money goes to whatever its category says
      (a customer's order payment by its kind, a refund to Deposit — owner 2026-11-09). */
  splitTo?: SplitTo;
  category?: string;
};

/** One side's rows as lines for the tree: a coded row sits where its code
    sits (a control account by party, or a transfer, as several rows under
    one code); a row with no account (supplier advances) is keyed by its own
    key, which no tree places, so it prints under Unassigned. */
export const cashFlowLines = (rows: readonly CashFlowRow[]): LaidLine[] =>
  rows.map((r) => ({
    code: r.code ?? r.key, key: r.key, name: r.name,
    label: r.key === r.code ? `${r.code} · ${r.name}` : r.name,
    amountSen: r.totalSen, cells: { ...r.cells },
    ...(r.group ? { group: r.group } : {}),
    ...(r.splitTo ? { splitTo: r.splitTo } : {}),
    ...(r.category ? { category: r.category } : {}),
  }));

/** A period's rows on the Cash Flow tree. A transfer between two of the report's own columns is neither cash in nor out
    (owner 2026-11-05: 完全不显示): off the tree, kept in the rows and the per-column balances. A transfer to an account left
    out of the columns still shows. */
export function layOutCashRows(
  items: LayoutItem[], r: { columns: ReadonlyArray<{ code: string }>; receipts: readonly CashFlowRow[]; payments: readonly CashFlowRow[] }, companyId: number,
): CashFlowLaid {
  const columns = new Set(r.columns.map((c) => c.code));
  const onTree = (rows: readonly CashFlowRow[]): LaidLine[] =>
    cashFlowLines(rows.filter((row) => !(row.key.startsWith('XFER:') && row.code !== null && columns.has(row.code))));
  return layOutCashFlow(items, onTree(r.receipts), onTree(r.payments), companyId);
}
