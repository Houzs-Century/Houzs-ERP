// ----------------------------------------------------------------------------
// forecast-pnl — the Forecast P&L's own rules (owner 2026-09-21: 照 P&L 现在那
// 棵树一行一个户口填; 按采购户口填 %; 填 % 反推 amount, 填 amount 反推 %).
//
// A planning grid, months × the P&L's own accounts. A SALES line takes an
// AMOUNT — the month's forecast sales are the sum of the sales lines, and
// they are what a percentage is of. Every other line takes EITHER a share in
// basis points (15% = 1500) OR an amount in sen, never both: a % line's amount
// is basis × bp / 10000, an amount line's share is amount / basis. The BASIS is
// the month's whole forecast sales — except for a line whose account is bound
// to an item group's sales (a PURCHASE account, scm.acc_item_group_accounts):
// its basis is those sales lines alone (owner 2026-09-29: purchase of bedding
// 应该是根据回他的 sales 的 amount 算，而不是 total sales, sofa 同理), which the
// route stamps on the account as `basis`. Totals follow the P&L's five blocks — trading income, cost
// of sales, other income, expenses, taxation — to gross profit, profit before
// tax and net profit, the statement's own arithmetic, so the forecast and the
// actual read alike on the Dashboard. A new month inherits the previous
// month's percentages and starts its amounts blank. Nothing here touches the
// books.
//
// A PURCHASE account's month is split by supplier (owner 2026-11-24, the
// Hookka port's first step, docs/forecast-port-spec.md; filled in by itself
// since his 2026-12-21 「要，自动填」): the account's own figure is shared out by
// what was bought on it from each supplier over the last 3 whole months, and
// they add up to it. A figure typed for a supplier, or for Other — an amount or
// a share of the account's own basis — stands in place of its part, the others
// keep theirs, and the account IS their sum that month: its own cell is
// superseded, kept, and counted again once no supplier is typed. Supplier
// figures under an account that is not a purchase account count nowhere.
//
// The Performance view (owner 2026-12-03) lays the fairs' own forecasts over
// the grid, every other line at its 3-month average unless keyed, and splits
// it by department (owner 2026-12-11): performanceMonthFigures and
// departmentMonthFigures, below. Actual by department (owner 2026-12-21) is
// forecast-departments.ts, over the same departments' book; the Performance view
// of a company that sells in its showrooms (owner 2026-12-28) forecast-places.ts.
//
// Byte-identical on both sides — backend/src/scm/shared and the frontend's
// vendor/shared copy; the route test pins FORECAST_BLOCKS to the statement's
// own REPORT_BLOCKS, so the two can never file a section apart.
// ----------------------------------------------------------------------------

import { ofBp, workRebates, type RebateKind, type RebateTerms, type WorkedRebates } from './forecast-rebates';
import type { OpexRate } from './opex-rate';

export type ForecastCell = { bp: number } | { amtSen: number };
/** One month's keyed lines: account code → the cell. A line not keyed is not a line. */
export type ForecastLines = Record<string, ForecastCell>;
/** 'YYYY-MM' → the month's lines. A month exists once it was added, even empty. */
export type ForecastGrid = Record<string, ForecastLines>;
/** An account the grid may name: an active leaf of one of the P&L's sections,
    sectioned as the statement sections it. `basis` — the sales accounts a
    percentage on this line is OF (a purchase account's own group's sales, from
    the item-group bindings); absent or empty = the month's whole sales.
    `purchase` — a purchase account (isPurchaseOfChart), whose month may be
    split by supplier. */
export type ForecastAccount = { code: string; name: string; section: string; type: string; basis?: string[]; purchase?: boolean };

/** A month's supplier figures: purchase account code → supplier id (or
    OTHER_SUPPLIER) → the cell, an amount in sen or a share in basis points of
    the account's own basis. A supplier not keyed is not there. */
export type SupplierLines = Record<string, Record<string, ForecastCell>>;
/** 'YYYY-MM' → the month's supplier figures; a month with none may be absent. */
export type SupplierGrid = Record<string, SupplierLines>;
/** The supplier row for suppliers not in the list yet. */
export const OTHER_SUPPLIER = 'other';
/** What was bought on each purchase account over the last 3 whole months (`months`), from each supplier the company still
    buys from: account code → supplier id → 'YYYY-MM' → sen, each supplier's more than nothing over them all. */
export type SupplierPurchases = { months: string[]; lines: Record<string, Record<string, Record<string, number>>> };
export const NO_PURCHASES: SupplierPurchases = { months: [], lines: {} };

export const FORECAST_MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** The P&L's blocks and the chart sections that fill them — the statement's own list. */
export const FORECAST_BLOCKS = [
  { key: 'tradingIncome', title: 'Trading income', sections: ['SALES', 'SALES ADJUSTMENTS'] },
  { key: 'costOfSales', title: 'Cost of sales', sections: ['COST OF GOODS SOLD'] },
  { key: 'otherIncome', title: 'Other income', sections: ['OTHER INCOMES', 'EXTRA-ORDINARY INCOME'] },
  { key: 'expenses', title: 'Expenses', sections: ['EXPENSES'] },
  { key: 'taxation', title: 'Taxation', sections: ['TAXATION'] },
] as const;
export type ForecastBlockKey = (typeof FORECAST_BLOCKS)[number]['key'];

export const blockOfSection = (section: string): ForecastBlockKey | null =>
  FORECAST_BLOCKS.find((b) => (b.sections as readonly string[]).includes(section))?.key ?? null;
export const isSalesAccount = (a: ForecastAccount): boolean => blockOfSection(a.section) === 'tradingIncome';
/** A purchase account: its month may be split by supplier. */
export const isPurchaseAccount = (a: ForecastAccount): boolean => a.purchase === true;

/** Which cost-of-sales lines are purchase accounts (step 1 of the forecast
    port, 2026-11-24: the purchases under Cost of Goods Sold): a line an item
    group's purchase invoices post to (`boundToGroup`, the item-group bindings
    of the company), or one the chart names a purchase ("PURCHASE …" /
    "PURCHASES …"), a purchases return left out. The other cost-of-sales
    lines — opening and closing stock, discount received, purchases return,
    carriage inwards, the deposit-based cost — stay one figure. */
export function isPurchaseOfChart(a: { section: string; name: string }, boundToGroup: boolean): boolean {
  if (blockOfSection(a.section) !== 'costOfSales') return false;
  if (boundToGroup) return true;
  const name = a.name.trim();
  return /^PURCHASES?\b/i.test(name) && !/\bRETURNS?\b/i.test(name);
}

export const isAmountCell = (c: ForecastCell): c is { amtSen: number } => 'amtSen' in c;
/** The name a refusal gives a cell: "2026-10 900-T003 amount". */
export const cellLabel = (month: string, code: string, field: 'amount' | 'percent'): string => `${month} ${code} ${field}`;
/** The name a refusal gives a cell under a line, a supplier's or a department's: "2026-10 601-0003 <supplier id> amount" —
    the page's box carries the same. */
export const underLineLabel = (month: string, code: string, id: string, field: 'amount' | 'percent'): string => `${month} ${code} ${id} ${field}`;

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isPlainObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const cellOf = (lines: ForecastLines, code: string): ForecastCell | undefined => (Object.prototype.hasOwnProperty.call(lines, code) ? lines[code] : undefined);

type CellCheck = { ok: true; cell: ForecastCell } | { ok: false; field: 'amount' | 'percent' | null; reason: string };
function checkCell(raw: unknown, sales: boolean): CellCheck {
  if (!isPlainObject(raw)) return { ok: false, field: null, reason: 'a cell is { bp } or { amtSen }' };
  const hasBp = raw.bp !== undefined && raw.bp !== null;
  const hasAmt = raw.amtSen !== undefined && raw.amtSen !== null;
  if (hasBp && hasAmt) return { ok: false, field: null, reason: 'a cell is an amount OR a percent, never both' };
  if (!hasBp && !hasAmt) return { ok: false, field: null, reason: 'an empty cell is left out, not sent' };
  if (hasAmt) {
    if (!isInt(raw.amtSen)) return { ok: false, field: 'amount', reason: 'amount must be a whole number of sen' };
    return { ok: true, cell: { amtSen: raw.amtSen } };
  }
  if (sales) return { ok: false, field: 'percent', reason: 'a sales line takes an amount — it is what the percentages are of' };
  if (!isInt(raw.bp) || raw.bp < 0) return { ok: false, field: 'percent', reason: 'percent must be a whole number of basis points, zero or more' };
  return { ok: true, cell: { bp: raw.bp } };
}

export type ValidatedGrid = { ok: true; grid: ForecastGrid } | { ok: false; cell: string; reason: string };

/** The grid as the page sends it, checked cell by cell: a month key, an account
    the P&L carries, exactly one of bp / amtSen, whole numbers, a sales line an
    amount. The first bad cell is named and nothing is kept. */
export function validateGrid(raw: unknown, accounts: ForecastAccount[]): ValidatedGrid {
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  const months = isPlainObject(raw) ? raw : null;
  if (!months) return { ok: false, cell: 'months', reason: 'months must be an object keyed YYYY-MM' };
  const grid: ForecastGrid = {};
  for (const month of Object.keys(months).sort()) {
    if (!FORECAST_MONTH_RE.test(month)) return { ok: false, cell: month, reason: 'not a month (YYYY-MM)' };
    const lines = months[month];
    if (!isPlainObject(lines)) return { ok: false, cell: month, reason: 'a month holds an object of lines' };
    const clean: ForecastLines = {};
    for (const [code, cell] of Object.entries(lines)) {
      const acc = byCode.get(code);
      if (!acc) return { ok: false, cell: `${month} ${code}`, reason: 'not an account on the P&L' };
      const c = checkCell(cell, isSalesAccount(acc));
      if (!c.ok) return { ok: false, cell: c.field ? cellLabel(month, code, c.field) : `${month} ${code}`, reason: c.reason };
      clean[code] = c.cell;
    }
    grid[month] = clean;
  }
  return { ok: true, grid };
}

type UnderLines = Record<string, Record<string, Record<string, ForecastCell>>>;
type UnderLinesRule = {
  field: string; figures: string; accounts: string; keys: string; stranger: string;
  known: ReadonlySet<string>;
  refuses: (a: ForecastAccount) => string | null;
  amountOnly: (a: ForecastAccount) => boolean;
};
function validateUnderLines(raw: unknown, grid: ForecastGrid, accounts: ForecastAccount[], rule: UnderLinesRule): { ok: true; clean: UnderLines } | { ok: false; cell: string; reason: string } {
  const byCode = new Map(accounts.map((a) => [a.code, a]));
  if (!isPlainObject(raw)) return { ok: false, cell: rule.field, reason: `${rule.field} must be an object keyed YYYY-MM` };
  const out: UnderLines = {};
  for (const month of Object.keys(raw).sort()) {
    if (!FORECAST_MONTH_RE.test(month)) return { ok: false, cell: month, reason: 'not a month (YYYY-MM)' };
    if (!Object.prototype.hasOwnProperty.call(grid, month)) return { ok: false, cell: month, reason: `${rule.figures} for a month that is not on the grid` };
    const byAccount = raw[month];
    if (!isPlainObject(byAccount)) return { ok: false, cell: month, reason: `a month holds an object of ${rule.accounts}` };
    const clean: UnderLines[string] = {};
    for (const code of Object.keys(byAccount).sort()) {
      const acc = byCode.get(code);
      if (!acc) return { ok: false, cell: `${month} ${code}`, reason: 'not an account on the P&L' };
      const refused = rule.refuses(acc);
      if (refused !== null) return { ok: false, cell: `${month} ${code}`, reason: refused };
      const cells = byAccount[code];
      if (!isPlainObject(cells)) return { ok: false, cell: `${month} ${code}`, reason: `an account holds an object of ${rule.keys}` };
      const kept: Record<string, ForecastCell> = {};
      for (const id of Object.keys(cells).sort()) {
        if (!rule.known.has(id)) return { ok: false, cell: `${month} ${code} ${id}`, reason: rule.stranger };
        const c = checkCell(cells[id], rule.amountOnly(acc));
        if (!c.ok) return { ok: false, cell: c.field ? underLineLabel(month, code, id, c.field) : `${month} ${code} ${id}`, reason: c.reason };
        kept[id] = c.cell;
      }
      if (Object.keys(kept).length > 0) clean[code] = kept;
    }
    if (Object.keys(clean).length > 0) out[month] = clean;
  }
  return { ok: true, clean: out };
}

export type ValidatedSuppliers = { ok: true; suppliers: SupplierGrid } | { ok: false; cell: string; reason: string };

/** The supplier figures as the page sends them, checked cell by cell: a month
    the grid carries, a purchase account on the P&L, a supplier of the company
    (`supplierIds`, read under the company predicate) or Other, and the cell
    rules of a line. The first bad cell is named and nothing is kept; an
    account or a month with no supplier left is dropped. */
export function validateSuppliers(raw: unknown, grid: ForecastGrid, accounts: ForecastAccount[], supplierIds: ReadonlySet<string>): ValidatedSuppliers {
  const got = validateUnderLines(raw, grid, accounts, {
    field: 'suppliers', figures: 'supplier figures', accounts: 'purchase accounts', keys: 'suppliers', stranger: 'not a supplier of this company',
    known: new Set([OTHER_SUPPLIER, ...supplierIds]),
    refuses: (a) => (isPurchaseAccount(a) ? null : 'only a purchase account is split by supplier'),
    amountOnly: () => false,
  });
  return got.ok ? { ok: true, suppliers: got.clean } : got;
}

export type ValidatedDepartments = { ok: true; departments: DepartmentGrid } | { ok: false; cell: string; reason: string };

/** What the page sends as typed for one department (owner 2026-12-21), checked as the supplier figures are: a month
    the grid carries, an account on the P&L, a department of the company (`departments`), a sales line an amount. */
export function validateDepartments(raw: unknown, grid: ForecastGrid, accounts: ForecastAccount[], departments: ReadonlySet<string>): ValidatedDepartments {
  const got = validateUnderLines(raw, grid, accounts, {
    field: 'departments', figures: 'department figures', accounts: 'accounts', keys: 'departments', stranger: 'not a department of this company',
    known: departments, refuses: () => null, amountOnly: isSalesAccount,
  });
  return got.ok ? { ok: true, departments: got.clean } : got;
}

/** The month's forecast sales: the sum of what is keyed on the sales lines, signed as the P&L prints them (a discount keyed negative reduces it). */
export function forecastSalesSen(lines: ForecastLines, accounts: ForecastAccount[]): number {
  let sum = 0;
  for (const a of accounts) {
    if (!isSalesAccount(a)) continue;
    const c = cellOf(lines, a.code);
    if (c && isAmountCell(c)) sum += c.amtSen;
  }
  return sum;
}

const round = (v: number): number => Math.sign(v) * Math.round(Math.abs(v));

/** One supplier's figure under a purchase line: typed, worked out as the line's own cell would be, or (`keyed` 'share') its
    part of the line's own figure. `shareSen`: that part, what the company's goes back to once it is not typed. */
export type SupplierFigure = {
  supplierId: string;
  amountSen: number;
  bp: number | null;
  keyed: 'amount' | 'percent' | 'share';
  shareSen: number;
};

/** A line of a forecast month; `keyed` 'average' = not keyed, its 3-month average (the Performance view only), 'suppliers' =
    a supplier is typed under it, so it is the sum of them all. */
export type ForecastLine = {
  code: string; name: string; section: string; block: ForecastBlockKey;
  amountSen: number;
  bp: number | null;
  basisSen: number;
  keyed: 'amount' | 'percent' | 'suppliers' | 'average';
  bySupplier: SupplierFigure[];
};
export type ForecastTotals = {
  tradingIncomeSen: number; costOfSalesSen: number; grossProfitSen: number; otherIncomeSen: number;
  expensesSen: number; profitBeforeTaxSen: number; taxationSen: number; netProfitSen: number;
};
export type ForecastFigures = { salesSen: number; lines: ForecastLine[]; totals: ForecastTotals };

/** What a line's percentage is OF: the keyed amounts on the sales lines its
    account is bound to (a purchase line's own group's sales — a line whose
    group sold nothing this month has a zero basis, so its % is of nothing),
    else the month's whole forecast sales. */
export function basisSalesSen(lines: ForecastLines, account: ForecastAccount, salesSen: number): number {
  if (!account.basis || account.basis.length === 0) return salesSen;
  let sum = 0;
  for (const code of account.basis) {
    const c = cellOf(lines, code);
    if (c && isAmountCell(c)) sum += c.amtSen;
  }
  return sum;
}

/** A cell against what its % is of: its amount and its share, whichever was typed. */
export const workOut = (c: ForecastCell, basisSen: number): { amountSen: number; bp: number | null; keyed: 'amount' | 'percent' } => (isAmountCell(c)
  ? { amountSen: c.amtSen, bp: basisSen !== 0 ? round((c.amtSen / basisSen) * 10000) : null, keyed: 'amount' }
  : { amountSen: round((basisSen * c.bp) / 10000), bp: c.bp, keyed: 'percent' });

/** The suppliers typed under a line this month: supplier id → the cell; none under a line that is not a purchase account
    (its supplier figures count nowhere). */
export const typedSuppliers = (suppliers: SupplierLines, account: ForecastAccount): Record<string, ForecastCell> =>
  (isPurchaseAccount(account) ? ownOf(suppliers, account.code) ?? {} : {});

/** What was bought on a purchase account from each supplier over the months the shares are of. */
export const boughtFrom = (purchases: SupplierPurchases, code: string): Record<string, number> =>
  Object.fromEntries(Object.entries(ownOf(purchases.lines, code) ?? {}).map(([id, by]) => [id, Object.values(by).reduce((s, v) => s + v, 0)]));

type LineFigure = Pick<ForecastLine, 'amountSen' | 'bp' | 'keyed' | 'bySupplier'>;
/** A line with its suppliers, by supplier id with Other last (owner 2026-12-21: 「要，自动填」): its own figure shared out by what
    was bought from each, adding up to it to the sen; one that is typed stands at what is typed, the others keep their part
    and the line is their sum. Null for a line with no figure and no supplier typed. */
export function withSuppliers(own: Omit<LineFigure, 'bySupplier'> | null, suppliers: SupplierLines, account: ForecastAccount, basisSen: number, purchases: SupplierPurchases): LineFigure | null {
  const typed = typedSuppliers(suppliers, account);
  const bought = own && isPurchaseAccount(account) ? boughtFrom(purchases, account.code) : {};
  const shares = own && Object.keys(bought).length > 0 ? splitByWeights(own.amountSen, bought, OTHER_SUPPLIER) : {};
  const bySupplier = [...new Set([...Object.keys(typed), ...Object.keys(shares)])]
    .sort((x, y) => (x === OTHER_SUPPLIER ? 1 : y === OTHER_SUPPLIER ? -1 : x < y ? -1 : x > y ? 1 : 0))
    .map((id): SupplierFigure => {
      const shareSen = ownOf(shares, id) ?? 0;
      const cell = ownOf(typed, id);
      return { supplierId: id, shareSen, ...(cell ? workOut(cell, basisSen) : { ...workOut({ amtSen: shareSen }, basisSen), keyed: 'share' }) };
    });
  if (Object.keys(typed).length === 0) return own && { ...own, bySupplier };
  const amountSen = bySupplier.reduce((s, x) => s + x.amountSen, 0);
  return { amountSen, bp: basisSen !== 0 ? round((amountSen / basisSen) * 10000) : null, keyed: 'suppliers', bySupplier };
}

/** One month's figures: every keyed line's amount and share, and the P&L's
    totals over them. A purchase line comes with its suppliers' parts; while
    one of them is typed it is their sum, its own cell superseded. Every
    reader — the page, the figures door, the Dashboard — passes the month's
    supplier figures and what was bought from each, so all of them read the
    same totals. */
export function monthFigures(lines: ForecastLines, suppliers: SupplierLines, accounts: ForecastAccount[], purchases: SupplierPurchases): ForecastFigures {
  const salesSen = forecastSalesSen(lines, accounts);
  const out: ForecastLine[] = [];
  for (const a of accounts) {
    const block = blockOfSection(a.section);
    if (!block) continue;
    const basisSen = basisSalesSen(lines, a, salesSen);
    const c = cellOf(lines, a.code);
    const got = withSuppliers(c ? workOut(c, basisSen) : null, suppliers, a, basisSen, purchases);
    if (got) out.push({ code: a.code, name: a.name, section: a.section, block, ...got, basisSen });
  }
  return { salesSen, lines: out, totals: totalsOf((key) => out.filter((l) => l.block === key).reduce((s, l) => s + l.amountSen, 0)) };
}

function totalsOf(sum: (key: ForecastBlockKey) => number): ForecastTotals {
  const tradingIncomeSen = sum('tradingIncome');
  const costOfSalesSen = sum('costOfSales');
  const otherIncomeSen = sum('otherIncome');
  const expensesSen = sum('expenses');
  const taxationSen = sum('taxation');
  const grossProfitSen = tradingIncomeSen - costOfSalesSen;
  const profitBeforeTaxSen = grossProfitSen + otherIncomeSen - expensesSen;
  return { tradingIncomeSen, costOfSalesSen, grossProfitSen, otherIncomeSen, expensesSen, profitBeforeTaxSen, taxationSen, netProfitSen: profitBeforeTaxSen - taxationSen };
}

// ---------------------------------------------------------------------------
// The Performance view (owner 2026-12-03: 我的 forecast P&L 也可能需要分 actual 和
// performance， performance 就是根据 project 的). Actual is the grid above,
// Finance's figures. Performance takes the sales and the fair costs from the
// fairs' own forecasts — each fair's typed forecast, else the last same-
// organiser-venue-and-brand fair's actual, added up under the month the fair
// starts (services/fairForecastMonths.ts). Every other line is Finance's as
// keyed, else its 3-month average (owner 2026-12-11, his A, then 「做」): the
// Department P&L's Performance over the 3 whole months before this one, a
// month's share, each department's part (GET /accounting/forecast/departments).
// A fairs' line stands in for the accounts it covers (the sales lines, the
// goods purchase lines, the accounts the chart files under each event row, the
// merchandise accounts), so those accounts drop out of the view; a kept line
// keyed as a % is of the month's Performance sales. The fairs' transport fee —
// a rate of their sales for delivery — is no line: delivery is Operation's and
// Logistics' own cost, in their averages, which the 7% the selling department
// pays them covers. A supplier's rebates, no account's, follow the month's
// mattress and sofa cost (owner 2026-12-28, costRebates).
//
// By department (departmentMonthFigures), as the Department P&L splits
// Performance: the fairs' lines are the selling department's, their setup and
// dismantle transport Setup & dismantle's; an average line is each
// department's own average; a keyed line is split by that account's averages,
// else goes to the account's own department; the selling department pays the
// others their rates of the fairs' sales excluding service, Operation passes
// Logistics its rate, Setup & dismantle pays Logistics its trips' average. The
// departments add up to the company's view, line by line; the charges come
// out even.
// ---------------------------------------------------------------------------

/** What a fairs' line stands in for; the server names the accounts of each. */
export type FairStandIn = 'sales' | 'goods' | 'rental' | 'setup' | 'transport_setup_dismantle' | 'commission' | 'merchandise' | 'others';
export type FairLineKey =
  | 'sales' | 'service' | 'cogs_matt_sofa' | 'cogs_bedframe' | 'cogs_accessories' | 'cogs_other'
  | 'rental' | 'setup' | 'transport_setup_dismantle' | 'commission' | 'merchandise' | 'others';
export type FairLineDef = { key: FairLineKey; block: ForecastBlockKey; label: string; standsIn: FairStandIn };
/** The fairs' lines, in the event page's order. */
export const FAIR_LINES: readonly FairLineDef[] = [
  { key: 'sales', block: 'tradingIncome', label: 'Sales', standsIn: 'sales' },
  { key: 'service', block: 'tradingIncome', label: 'Service charges', standsIn: 'sales' },
  { key: 'cogs_matt_sofa', block: 'costOfSales', label: 'Cost of goods: mattress & sofa', standsIn: 'goods' },
  { key: 'cogs_bedframe', block: 'costOfSales', label: 'Cost of goods: bedframe', standsIn: 'goods' },
  { key: 'cogs_accessories', block: 'costOfSales', label: 'Cost of goods: accessories', standsIn: 'goods' },
  { key: 'cogs_other', block: 'costOfSales', label: 'Cost of goods: other', standsIn: 'goods' },
  { key: 'rental', block: 'expenses', label: 'Rental', standsIn: 'rental' },
  { key: 'setup', block: 'expenses', label: 'Booth setup', standsIn: 'setup' },
  { key: 'transport_setup_dismantle', block: 'expenses', label: 'Transport: setup & dismantle', standsIn: 'transport_setup_dismantle' },
  { key: 'commission', block: 'expenses', label: 'Commission', standsIn: 'commission' },
  { key: 'merchandise', block: 'expenses', label: 'Merchandise', standsIn: 'merchandise' },
  { key: 'others', block: 'expenses', label: 'Other fair costs', standsIn: 'others' },
];

/** The fairs' line a product group of the sales orders belongs to; null outside sales and cost. */
export function fairLineOfGroup(block: ForecastBlockKey, group: string): FairLineKey | null {
  if (block === 'tradingIncome') return group === 'service' ? 'service' : 'sales';
  if (block !== 'costOfSales') return null;
  if (group === 'mattress' || group === 'sofa') return 'cogs_matt_sofa';
  if (group === 'bedframe') return 'cogs_bedframe';
  if (group === 'accessory') return 'cogs_accessories';
  return 'cogs_other';
}

/** A month's fairs: how many start in it, how many of those carry an estimate (a typed
    forecast or the last fair's actual on some line), and each line in sen. */
export type FairMonth = { month: string; events: number; estimated: number; amounts: Partial<Record<FairLineKey, number>> };
/** One fair of a month, in the month it starts: each line it has in sen, and whose figure that is — the fair's own, its typed
    forecast, or the last same fair's. A month's fairs add up to its `amounts`. */
export type FairForecast = {
  id: number; name: string; start: string; month: string;
  lines: Partial<Record<FairLineKey, { sen: number; source: 'actual' | 'forecast' | 'last_event' }>>;
};
/** The accounts each kind of fairs' line stands in for. */
export type FairStandIns = Partial<Record<FairStandIn, string[]>>;
export type FairFigure = { key: FairLineKey; label: string; block: ForecastBlockKey; amountSen: number };
/** A figure that is no account's (a supplier's rebate, estimated): worked out for the month (costRebates), else at its
    3-month average. */
export type AverageFigure = { id: string; label: string; block: ForecastBlockKey; amountSen: number };
export type PerformanceFigures = ForecastFigures & { fairs: FairFigure[]; figures: AverageFigure[]; events: number; estimated: number };

/** The column of the Department P&L for what no department claims yet. */
export const NO_DEPARTMENT = 'none';

/** The Performance view's departments and 3-month averages (GET /accounting/forecast/departments):
    the months averaged; the Department P&L's columns in its order (NO_DEPARTMENT among them), the
    selling one, and the one the fairs' setup & dismantle transport goes to (null: the selling one);
    per account a month's average in sen by column; per account the column a keyed line with no
    average goes to; the figures that are no account's, by column; the charges between departments,
    each a rate of the month's sales excluding service (`bp`) or, with no rate, its average;
    `salesShares`: the fairs' lines that move with the sales, each as a share in basis points of
    the selling department's sales excluding service over those months; `rebates`: the suppliers'
    rebates, the selling department's, in none of the averages; `places`: the company's own where it
    sells in its showrooms (forecast-places.ts), null for one that sells at fairs. */
export type ForecastDepartments = {
  months: string[];
  columns: Array<{ key: string; label: string }>;
  selling: string;
  setupDismantle: string | null;
  lines: Record<string, Record<string, number>>;
  homes: Record<string, string>;
  figures: Array<{ id: string; label: string; block: ForecastBlockKey; column: string; averageSen: number }>;
  between: Array<{ id: string; label: string; payer: string; payee: string; bp: number | null; averageSen: number }>;
  salesShares: Partial<Record<FairLineKey, number>>;
  rebates: CostRebate[];
  places: ForecastPlaces | null;
};
/** Where a company that sells in its showrooms sells (owner 2026-12-28: 「performance 要by each showroom + exhibition，
    每个地方的sales 不一样」), each place a column of its own: `sell`, those whose sales are typed, in the page's order, `fairs`
    the one among them that is no showroom; `others`, what names no place; `department`, the one department Actual knows them
    all by; `service`, the sales accounts the rates between departments leave out; `groups`, the accounts a product group of
    the orders sells and costs on; `opex`, the account its operating and logistics are on with the rates each place pays them at
    (opex-rate.ts) and the accounts those cover beside it (`covers`), null where they are as booked. */
export type ForecastPlaces = {
  sell: string[];
  fairs: string;
  others: string;
  department: string;
  service: string[];
  groups: Record<string, { sales: string; cost: string }>;
  opex: (OpexRate & { code: string; covers: string[] }) | null;
};
/** A supplier's rebates in the Performance view (owner 2026-12-28: by the month's own mattress cost), each kind on its line:
    its terms, the goods bought from it in basis points of the fairs' mattress & sofa cost, and its display discount in basis
    points of those goods, both as over the months averaged. */
export type CostRebate = RebateTerms & { costBp: number; displayBp: number; lines: Array<{ id: string; label: string; kind: RebateKind }> };
/** A month's rebates on its mattress & sofa cost; `sen`: what each kind comes to. */
export const costRebates = (rebates: readonly CostRebate[], costSen: number): Array<CostRebate & WorkedRebates & { sen: Record<RebateKind, number> }> =>
  rebates.map((r) => {
    const worked = workRebates(r, ofBp(costSen, r.costBp));
    return { ...r, ...worked, sen: { sponsor: worked.sponsorSen, sales: worked.salesSen, display: ofBp(worked.goodsSen, r.displayBp) } };
  });
/** An HQ team's part of a payroll account's 3-month average in G&A, under the key its row goes by on the Department P&L. */
export type ForecastTeam = { key: string; label: string; code: string; averageSen: number };
/** The averages the company's view takes. */
export type ForecastAverages = Pick<ForecastDepartments, 'lines' | 'figures'>;

/** The accounts the fairs' lines stand in for: they drop out of the Performance view. */
export const standInCodes = (standIns: FairStandIns): Set<string> =>
  new Set(Object.values(standIns).flat());

/** A record's own value; undefined for a key it does not carry itself. */
export const ownOf = <T>(rec: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  (rec && Object.prototype.hasOwnProperty.call(rec, key) ? rec[key] : undefined);

/** An account's 3-month average: its departments' parts added up. */
export const averageOf = (averages: ForecastAverages | null, code: string): number =>
  Object.values(ownOf(averages?.lines, code) ?? {}).reduce((s, v) => s + v, 0);

/** One month of the Performance view: the fairs' lines; every other line as Finance keyed
    it (a % of the month's Performance sales), else at its 3-month average, a purchase line
    with its suppliers as on the grid; the figures that are no account's at theirs; and the
    P&L's totals over all of them. A month with no fair keeps the other lines, at zero sales.
    `averages` null: the keyed lines alone. */
export function performanceMonthFigures(
  lines: ForecastLines, suppliers: SupplierLines, accounts: ForecastAccount[], purchases: SupplierPurchases, fair: FairMonth | null, replaced: ReadonlySet<string>,
  averages: ForecastAverages | null,
): PerformanceFigures {
  const fairs: FairFigure[] = FAIR_LINES.map((l) => ({ key: l.key, label: l.label, block: l.block, amountSen: round(fair?.amounts[l.key] ?? 0) }));
  const kept = accounts.filter((a) => !replaced.has(a.code));
  const salesSen = fairs.filter((x) => x.block === 'tradingIncome').reduce((s, x) => s + x.amountSen, 0) + forecastSalesSen(lines, kept);
  const shareOf = (sen: number): number | null => (salesSen !== 0 ? round((sen / salesSen) * 10000) : null);
  const out: ForecastLine[] = [];
  for (const a of kept) {
    const block = blockOfSection(a.section);
    if (!block) continue;
    const c = cellOf(lines, a.code);
    const avg = averageOf(averages, a.code);
    const own = c ? workOut(c, salesSen) : avg !== 0 ? { amountSen: avg, bp: shareOf(avg), keyed: 'average' as const } : null;
    const got = withSuppliers(own, suppliers, a, salesSen, purchases);
    if (got) out.push({ code: a.code, name: a.name, section: a.section, block, ...got, basisSen: salesSen });
  }
  const byId = new Map<string, AverageFigure>();
  for (const f of averages?.figures ?? []) {
    const cur = byId.get(f.id) ?? { id: f.id, label: f.label, block: f.block, amountSen: 0 };
    cur.amountSen += f.averageSen;
    byId.set(f.id, cur);
  }
  const figures = [...byId.values()].filter((f) => f.amountSen !== 0);
  const totals = totalsOf((key) => out.filter((l) => l.block === key).reduce((s, l) => s + l.amountSen, 0)
    + fairs.filter((x) => x.block === key).reduce((s, x) => s + x.amountSen, 0)
    + figures.filter((x) => x.block === key).reduce((s, x) => s + x.amountSen, 0));
  return { salesSen, lines: out, totals, fairs, figures, events: fair?.events ?? 0, estimated: fair?.estimated ?? 0 };
}

/** A whole number of sen split by weights (by their size), the parts adding up to it exactly —
    the largest remainders take the sen left, the first of a tie first; with no weight it all
    goes to `home`. A part of nothing is left out. */
export function splitByWeights(amountSen: number, weights: Record<string, number> | undefined, home: string): Record<string, number> {
  if (amountSen === 0) return {};
  const keys = Object.keys(weights ?? {}).filter((k) => (ownOf(weights, k) ?? 0) !== 0);
  if (keys.length === 0) return { [home]: amountSen };
  const w = keys.map((k) => Math.abs(ownOf(weights, k)!));
  const sum = w.reduce((s, x) => s + x, 0);
  const abs = Math.abs(amountSen);
  const raw = w.map((x) => abs * (x / sum));
  const parts = raw.map((x) => Math.floor(x));
  const order = raw.map((x, i) => ({ i, frac: x - Math.floor(x) })).sort((a, b) => b.frac - a.frac || a.i - b.i);
  let left = abs - parts.reduce((s, x) => s + x, 0);
  for (let j = 0; left > 0; j = (j + 1) % order.length) { parts[order[j]!.i]! += 1; left -= 1; }
  for (let j = order.length - 1; left < 0; j = (j - 1 + order.length) % order.length) {
    if (parts[order[j]!.i]! > 0) { parts[order[j]!.i]! -= 1; left += 1; }
  }
  const sign = Math.sign(amountSen);
  return Object.fromEntries(keys.map((k, i) => [k, sign * parts[i]!] as const).filter(([, v]) => v !== 0));
}

// ---------------------------------------------------------------------------
// Typed over the Performance view (owner 2026-12-15: 「Forecast Performance 要可以手动
// 更改，by amount or percentage (for department side那边也是）」, then 「做第 2 点」).
// A typed figure is one department's, on one line, in one month: an amount, or a % of
// the month's Performance sales (an income line takes an amount). It stands in place of
// what the fairs, the grid or the average give that department. All departments stays
// the departments added up, so a figure typed there is given out to them by the line's
// usual shares (shareOut). A typed Sales moves the cost of goods, the commission and the
// merchandise with it at the share of sales they had, unless they are typed too; a month
// whose fairs have no sales takes the last 3 months' share. Stored apart from the grid
// (scm.acc_forecast_performance): Actual, the Dashboard and the Cash Flow never read it.
// ---------------------------------------------------------------------------

/** A line's typed figures: department → the cell. */
export type TypedLine = Record<string, ForecastCell>;
/** A month's: line id (LINE_ID) → the line's. */
export type TypedMonth = Record<string, TypedLine>;
/** 'YYYY-MM' → the month's; a month with none is absent. */
export type TypedGrid = Record<string, TypedMonth>;
/** What is typed on Actual for one department (owner 2026-12-21): account code → department → the cell. */
export type DepartmentLines = Record<string, TypedLine>;
/** 'YYYY-MM' → the month's; a month with none is absent. */
export type DepartmentGrid = Record<string, DepartmentLines>;
/** What is typed on a line in a month, by department; none is an empty line. */
export const typedOn = (grid: TypedGrid, month: string, line: string): TypedLine => ownOf(ownOf(grid, month), line) ?? {};

/** The name a typed figure's line goes by, the page's row id. */
export const LINE_ID = {
  fair: (key: FairLineKey): string => `fair:${key}`,
  account: (code: string): string => `acc:${code}`,
  figure: (id: string): string => `fig:${id}`,
} as const;
export type LineRef = { kind: 'fair'; line: FairLineDef } | { kind: 'account'; code: string } | { kind: 'figure'; id: string };
/** The line an id names; null for one that names none. */
export function lineOfId(id: string): LineRef | null {
  const at = id.indexOf(':');
  const rest = id.slice(at + 1);
  if (at < 0 || rest === '') return null;
  switch (id.slice(0, at)) {
    case 'fair': { const line = FAIR_LINES.find((l) => l.key === rest); return line ? { kind: 'fair', line } : null; }
    case 'acc': return { kind: 'account', code: rest };
    case 'fig': return { kind: 'figure', id: rest };
    default: return null;
  }
}

/** The department a fairs' line belongs to: the only one it is typed for. */
export const fairColumn = (d: Pick<ForecastDepartments, 'selling' | 'setupDismantle'>, key: FairLineKey): string =>
  (key === 'transport_setup_dismantle' && d.setupDismantle ? d.setupDismantle : d.selling);

const BP_PARTS = 10_000;
const cleanBp = (bp: number): number => Math.round(bp * BP_PARTS) / BP_PARTS;

/** A figure typed on All departments, given out by the line's usual shares: a fairs' line to its own
    department, an account by its 3-month averages (none: to its own department), a figure that is no
    account's by its own. Every department with a share is named, so the old figure is nowhere left.
    A % keeps 4 decimals of a basis point, so its parts add up to it. */
export function shareOut(d: ForecastDepartments, lineId: string, cell: ForecastCell): TypedLine {
  const ref = lineOfId(lineId);
  if (!ref) return {};
  let weights: Record<string, number> = {};
  let home = d.selling;
  if (ref.kind === 'fair') home = fairColumn(d, ref.line.key);
  else if (ref.kind === 'figure') weights = Object.fromEntries(d.figures.filter((f) => f.id === ref.id).map((f) => [f.column, f.averageSen]));
  else { weights = ownOf(d.lines, ref.code) ?? {}; home = ownOf(d.homes, ref.code) ?? NO_DEPARTMENT; }
  const shared = Object.keys(weights).filter((k) => weights[k] !== 0);
  const parts = splitByWeights(isAmountCell(cell) ? cell.amtSen : Math.round(cell.bp * BP_PARTS), weights, home);
  return Object.fromEntries((shared.length > 0 ? shared : [home]).map((k): [string, ForecastCell] => {
    const part = ownOf(parts, k) ?? 0;
    return [k, isAmountCell(cell) ? { amtSen: part } : { bp: part / BP_PARTS }];
  }));
}

export type TypedAs = 'amount' | 'percent' | 'mixed';
/** What was typed on a figure (null: nothing; 'mixed': some departments an amount, some a %), the
    figure it goes back to once cleared, and its % of the month's sales in basis points (as typed,
    where it was). */
export type TypedMark = { typed: TypedAs | null; systemSen: number; bp: number | null };
/** One department's part of a line. */
export type DepartmentPart = TypedMark & { sen: number };

/** A line by department: each one's own figure (`system`), what is typed for one in its place, its % of `salesSen`. The %
    typed for several come to the sales' share of them added up, the sen left over on the largest. */
export function partsOf(system: Record<string, number>, cells: TypedLine | undefined, salesSen: number): Map<string, DepartmentPart> {
  const out = new Map<string, DepartmentPart>();
  for (const [key, sen] of Object.entries(system)) {
    if (sen !== 0) out.set(key, { sen, bp: salesSen !== 0 ? round((sen / salesSen) * 10000) : null, typed: null, systemSen: sen });
  }
  const shares: DepartmentPart[] = [];
  for (const [key, c] of Object.entries(cells ?? {})) {
    const { amountSen, bp, keyed } = workOut(c, salesSen);
    const part: DepartmentPart = { sen: amountSen, bp, typed: keyed, systemSen: ownOf(system, key) ?? 0 };
    out.set(key, part);
    if (keyed === 'percent') shares.push(part);
  }
  if (shares.length > 1) {
    const whole = round((salesSen * cleanBp(shares.reduce((s, p) => s + (p.bp ?? 0), 0))) / 10000);
    const largest = shares.reduce((a, b) => (Math.abs(b.sen) > Math.abs(a.sen) ? b : a));
    largest.sen += whole - shares.reduce((s, p) => s + p.sen, 0);
  }
  return out;
}

/** Every department's part of a line added up, with how it was typed. */
export function wholeOf(parts: ReadonlyMap<string, DepartmentPart>, systemSen: number, salesSen: number): DepartmentPart {
  const all = [...parts.values()];
  const sen = all.reduce((s, p) => s + p.sen, 0);
  const kinds = new Set(all.flatMap((p) => (p.typed ? [p.typed] : [])));
  const typed: TypedAs | null = kinds.size === 0 ? null : kinds.size === 1 ? [...kinds][0]! : 'mixed';
  const bp = all.length > 0 && all.every((p) => p.typed === 'percent') ? cleanBp(all.reduce((s, p) => s + (p.bp ?? 0), 0))
    : salesSen !== 0 ? round((sen / salesSen) * 10000) : null;
  return { sen, bp, typed, systemSen };
}

const followsSales = (l: FairLineDef): boolean => l.block === 'costOfSales' || l.key === 'commission' || l.key === 'merchandise';
function fairsAsTyped(fair: FairMonth | null, d: ForecastDepartments, typed: TypedMonth): FairMonth {
  const amounts = { ...fair?.amounts };
  for (const l of FAIR_LINES) {
    if (l.block !== 'tradingIncome') continue;
    const c = ownOf(ownOf(typed, LINE_ID.fair(l.key)), fairColumn(d, l.key));
    if (!c || !isAmountCell(c)) continue;
    amounts[l.key] = c.amtSen;
    if (l.key !== 'sales') continue;
    const before = fair?.amounts.sales ?? 0;
    for (const { key } of FAIR_LINES.filter(followsSales)) {
      amounts[key] = before !== 0 ? (fair?.amounts[key] ?? 0) * (c.amtSen / before) : (c.amtSen * (ownOf(d.salesShares, key) ?? 0)) / 10000;
    }
  }
  return { month: fair?.month ?? '', events: fair?.events ?? 0, estimated: fair?.estimated ?? 0, amounts };
}

/** A charge between departments in one department's month: + paid to it, - paid by it;
    `averaged`: its 3-month average, not a rate. */
export type BetweenFigure = { id: string; label: string; amountSen: number; averaged: boolean };
/** A department's totals: its profit is after the charges between departments. */
export type DepartmentTotals = ForecastTotals & { betweenSen: number };
/** One department's month: its fairs' lines (every line, zero where not its own), its part of
    every other line, its figures, the charges between departments and its totals. */
export type DepartmentFigures = {
  key: string; label: string;
  fairs: Array<FairFigure & TypedMark>; lines: Array<ForecastLine & TypedMark>; figures: Array<AverageFigure & TypedMark>;
  between: BetweenFigure[]; totals: DepartmentTotals;
};
/** The company's month: the departments added up, line by line. */
export type CompanyMonth = Omit<PerformanceFigures, 'fairs' | 'lines' | 'figures'> & Pick<DepartmentFigures, 'fairs' | 'lines' | 'figures'>;
/** `baseSen`: the sales excluding service the rates between the departments are of; `ownSales`: the columns told apart by
    place (forecast-places.ts), what each one's % is of and what it pays those rates on instead; none where every column is
    on the company's, and no such field in a month kept before there were places: read it with ownOf. */
export type DepartmentMonth = { total: CompanyMonth; departments: DepartmentFigures[]; baseSen: number; ownSales: Record<string, { salesSen: number; baseSen: number }> };

/** The P&L's totals over a month's lines. */
export const addedUp = (x: Pick<DepartmentFigures, 'fairs' | 'lines' | 'figures'>): ForecastTotals =>
  totalsOf((key) => [...x.fairs, ...x.lines, ...x.figures].reduce((s, y) => (y.block === key ? s + y.amountSen : s), 0));

type OpenDepartment = Omit<DepartmentFigures, 'totals'>;
/** A department with its totals, its profit after the charges between departments. */
export function withTotals(x: OpenDepartment): DepartmentFigures {
  const t = addedUp(x);
  const betweenSen = x.between.reduce((s, b) => s + b.amountSen, 0);
  const profitBeforeTaxSen = t.profitBeforeTaxSen + betweenSen;
  return { ...x, totals: { ...t, betweenSen, profitBeforeTaxSen, netProfitSen: profitBeforeTaxSen - t.taxationSen } };
}
/** A month's departments being filled in, in the columns' order, any other a line goes to after them: `at` one of them,
    then `close` with the charges between them, each a rate of the sales its payer pays on (`baseOf`) or its average, and
    every one's totals. The charges come out even. */
export function departmentBook(columns: ForecastDepartments['columns'], fairs: readonly FairFigure[]): {
  at: (key: string) => OpenDepartment; close: (between: ForecastDepartments['between'], baseOf: (payer: string) => number) => DepartmentFigures[];
} {
  const labelOf = new Map(columns.map((c) => [c.key, c.label] as const));
  const by = new Map<string, OpenDepartment>();
  const at = (key: string): OpenDepartment => {
    const got = by.get(key);
    if (got) return got;
    const none = fairs.map((x) => ({ ...x, amountSen: 0, typed: null, systemSen: 0, bp: null }));
    const made = { key, label: labelOf.get(key) ?? key, fairs: none, lines: [], figures: [], between: [] };
    by.set(key, made);
    return made;
  };
  for (const c of columns) at(c.key);
  const close = (between: ForecastDepartments['between'], baseOf: (payer: string) => number): DepartmentFigures[] => {
    for (const b of between) {
      const sen = b.bp !== null ? Math.round((baseOf(b.payer) * b.bp) / 10_000) : b.averageSen;
      if (sen === 0 || b.payer === b.payee) continue;
      at(b.payee).between.push({ id: b.id, label: b.label, amountSen: sen, averaged: b.bp === null });
      at(b.payer).between.push({ id: b.id, label: b.label, amountSen: -sen, averaged: b.bp === null });
    }
    return [...by.values()].map(withTotals);
  };
  return { at, close };
}

/** One month of the Performance view with what was typed over it, the company's and each
    department's. The departments add up to the company's figure on every line; the charges
    between them come out even. `own`: what Actual has typed for one department, Finance's
    figure for that department here too, as a keyed line is the company's. */
export function departmentMonthFigures(
  lines: ForecastLines, suppliers: SupplierLines, own: DepartmentLines, accounts: ForecastAccount[], purchases: SupplierPurchases, fair: FairMonth | null, replaced: ReadonlySet<string>,
  d: ForecastDepartments, typed: TypedMonth,
): DepartmentMonth {
  const system = performanceMonthFigures(lines, suppliers, accounts, purchases, fairsAsTyped(fair, d, typed), replaced, d);
  const { salesSen } = system;
  const { at, close } = departmentBook(d.columns, system.fairs);

  const fairs = system.fairs.map((x, i) => {
    const key = fairColumn(d, x.key);
    const income = x.block === 'tradingIncome';
    const before = income ? round(fair?.amounts[x.key] ?? 0) : x.amountSen;
    const c = ownOf(ownOf(typed, LINE_ID.fair(x.key)), key);
    const part = partsOf({ [key]: before }, c && (isAmountCell(c) || !income) ? { [key]: c } : undefined, salesSen).get(key);
    const got = { ...x, amountSen: part?.sen ?? 0, typed: part?.typed ?? null, systemSen: before, bp: part?.bp ?? null };
    if (part) at(key).fairs[i] = got;
    return got;
  });

  const systemLine = new Map(system.lines.map((l) => [l.code, l] as const));
  const allLines = accounts.flatMap((a): Array<ForecastLine & TypedMark> => {
    const block = replaced.has(a.code) ? null : blockOfSection(a.section);
    const cells = ownOf(typed, LINE_ID.account(a.code));
    const l = systemLine.get(a.code);
    const keyed = l?.keyed === 'suppliers' ? undefined : ownOf(own, a.code);
    if (!block || (!l && !cells && !keyed)) return [];
    const line: ForecastLine = l ?? { code: a.code, name: a.name, section: a.section, block, amountSen: 0, bp: null, basisSen: salesSen, keyed: 'average', bySupplier: [] };
    const usual = ownOf(d.lines, a.code);
    const asKeyed = partsOf(line.keyed === 'average' ? usual ?? {} : splitByWeights(line.amountSen, usual, ownOf(d.homes, a.code) ?? NO_DEPARTMENT), keyed, salesSen);
    const parts = partsOf(Object.fromEntries([...asKeyed].map(([key, p]) => [key, p.sen])), cells, salesSen);
    for (const [key, p] of parts) {
      at(key).lines.push({ ...line, keyed: ownOf(keyed, key) ? 'amount' : line.keyed, amountSen: p.sen, bp: p.bp, bySupplier: [], typed: p.typed, systemSen: p.systemSen });
    }
    if (!cells && !keyed) return [{ ...line, typed: null, systemSen: line.amountSen }];
    const whole = wholeOf(parts, [...asKeyed.values()].reduce((s, p) => s + p.sen, 0), salesSen);
    return [{ ...line, keyed: keyed ? 'amount' : line.keyed, amountSen: whole.sen, bp: whole.bp, typed: whole.typed, systemSen: whole.systemSen }];
  });

  const usual = new Map<string, { label: string; block: ForecastBlockKey; by: Record<string, number> }>();
  for (const f of d.figures) {
    const cur = usual.get(f.id) ?? { label: f.label, block: f.block, by: {} };
    cur.by[f.column] = (cur.by[f.column] ?? 0) + f.averageSen;
    usual.set(f.id, cur);
  }
  for (const r of costRebates(d.rebates, fairs.find((x) => x.key === 'cogs_matt_sofa')?.amountSen ?? 0)) {
    for (const l of r.lines) usual.set(l.id, { label: l.label, block: 'otherIncome', by: { [d.selling]: r.sen[l.kind] } });
  }
  const figures = [...usual].flatMap(([id, f]): Array<AverageFigure & TypedMark> => {
    const parts = partsOf(f.by, ownOf(typed, LINE_ID.figure(id)), salesSen);
    const figure = (p: DepartmentPart) => ({ id, label: f.label, block: f.block, amountSen: p.sen, typed: p.typed, systemSen: p.systemSen, bp: p.bp });
    for (const [key, p] of parts) at(key).figures.push(figure(p));
    const whole = wholeOf(parts, Object.values(f.by).reduce((s, v) => s + v, 0), salesSen);
    return whole.sen !== 0 || whole.typed ? [figure(whole)] : [];
  });

  const baseSen = fairs.find((x) => x.key === 'sales')?.amountSen ?? 0;
  const departments = close(d.between, () => baseSen);
  const company = { fairs, lines: allLines, figures };
  return { total: { ...system, ...company, totals: addedUp(company) }, departments, baseSen, ownSales: {} };
}

/** A new month starts from the previous month's percentages; its amounts — the sales above all — start blank. */
export function inheritMonth(prev: ForecastLines | undefined): ForecastLines {
  const next: ForecastLines = {};
  for (const [code, c] of Object.entries(prev ?? {})) if (!isAmountCell(c)) next[code] = { bp: c.bp };
  return next;
}

/** The same for the figures under a line, a supplier's or a department's: each percentage carries over,
    each amount starts blank; an account left with none is not there. */
export function inheritUnderLines(prev: SupplierLines | DepartmentLines | undefined): Record<string, Record<string, ForecastCell>> {
  const next: Record<string, Record<string, ForecastCell>> = {};
  for (const [code, cells] of Object.entries(prev ?? {})) {
    const kept: Record<string, ForecastCell> = {};
    for (const [id, c] of Object.entries(cells)) if (!isAmountCell(c)) kept[id] = { bp: c.bp };
    if (Object.keys(kept).length > 0) next[code] = kept;
  }
  return next;
}

/** The grid's months in order. */
export const sortedMonths = (grid: ForecastGrid): string[] => Object.keys(grid).sort();

/** The month after a 'YYYY-MM'. */
export function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}`;
}
