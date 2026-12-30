// ----------------------------------------------------------------------------
// reports-catalog — the Finance report list (the owner's Claude Design,
// batch 6 §4.1): every report, the group it sits under, its address and who
// sees it, in the design's order. ONE home: the report list (reports/ReportRail)
// reads it, and so does the sidebar's one Reports entry (batch 6 §1.1,
// REPORT_NAV_MEMBERS) — a second copy of these names would be a second
// decision. How the list draws a report (its icon, its one-line description)
// is reports/reportListLook, kept out of here because the sidebar — and so this
// file — is in the app's first download.
//
// A report's name is the Accounting tab's own title where it is a tab
// (accounting-tabs ACCOUNTING_TAB_TITLES), so the list, the header and the
// workspace tab can never name it three ways.
//
// WHO SEES WHICH REPORT is the gate its sidebar entry had, unchanged, kept here
// per report (`gate`): the sidebar's Reports entry is built from this list, its
// members hidden, and it shows when any member passes. The report list shows a
// report where the sidebar would show its entry (`navTo`, through makeNavFilter,
// so the Finance group's own gate still applies). Journal entries, the General
// ledger and the Trial balance keep their Books entries' gates.
//
// THE P&L IS ONE ENTRY (owner 2026-12-04: 「overall我想要把它移除掉，forecast 也要移过去
// department 那边」): the Department P&L, and across its top its views (PNL_VIEWS,
// PNL_CHOICES): Actual (by sales invoice: the books) | Performance (by sales order) |
// Forecast. Its All departments is the company's P&L, the Total only — in Actual the
// company P&L page with its months and chart; the Forecast turns on beside Actual, or
// beside Performance (owner 2026-12-04: performance vs forecast performance), into one
// table (PNL_SIDE_BY_SIDE). The Overall P&L's old links land on Actual.
// Each view stays a report of its own here — its address, its gate, its method
// and data — so a reader is offered only the views they may open. Logistics cost (by
// DO) and the Product changes P&L are entries of their own (「现有的logistics by DO的放side bar 先」).
// ----------------------------------------------------------------------------

import type { LucideIcon } from 'lucide-react';
import { BarChart3 } from 'lucide-react';
import { ACCOUNTING_TAB_TITLES, type AccountingTab } from './accounting-tabs';

export type ReportGroupId = 'statements' | 'owes' | 'sales' | 'events' | 'plan' | 'books' | 'audit';

export type ReportId =
  | 'departments' | 'forecast' | 'pnlviews' | 'bs' | 'rp' | 'tb'
  | 'ar' | 'ap'
  | 'collection' | 'fair' | 'products' | 'ordercosts' | 'changes' | 'changesum' | 'sotodo'
  | 'events' | 'commission' | 'logistics'
  | 'dashboard' | 'board'
  | 'je' | 'gl'
  | 'corrections';

export type ReportItem = {
  id: ReportId;
  label: string;
  title?: string;
  group: ReportGroupId;
  path: string;
  tab?: AccountingTab;
  inReports?: boolean;
  everyDate?: boolean;
  navTo: string;
  gate?: ReportGate;
};

/** A sidebar entry's gate fields (components/Sidebar NavTab), as the reports keep them. */
export type ReportGate = {
  anyPerm: string[];
  anyAccess: string[];
  requireFairReport?: boolean;
};

const REPORTS_GATE: ReportGate = { anyPerm: ['*', 'scm.access'], anyAccess: ['scm.finance.reports'] };
const FORECAST_GATE: ReportGate = { anyPerm: ['*', 'scm.access', 'scm.payment_voucher.post'], anyAccess: ['scm.finance.forecast'] };
const SALES_REPORT_GATE: ReportGate = {
  requireFairReport: true,
  anyPerm: ['*', 'scm.access'],
  anyAccess: ['scm.finance', 'scm.finance.reports', 'scm.finance.outstanding', 'projects.finances'],
};

export const REPORT_GROUPS: ReadonlyArray<{ id: ReportGroupId; label: string }> = [
  { id: 'statements', label: 'Statements' },
  { id: 'owes', label: 'Who owes whom' },
  { id: 'sales', label: 'Sales & collection' },
  { id: 'events', label: 'Events & logistics' },
  { id: 'plan', label: 'Plan' },
  { id: 'books', label: 'Books' },
  { id: 'audit', label: 'Audit' },
];

const ACCOUNTING = '/scm/accounting';
const tabItem = (tab: AccountingTab & ReportId, group: ReportGroupId, books = false): ReportItem => ({
  id: tab,
  label: ACCOUNTING_TAB_TITLES[tab],
  group,
  path: ACCOUNTING,
  tab,
  ...(books ? { inReports: true } : { gate: REPORTS_GATE }),
  navTo: `${ACCOUNTING}?tab=${tab}`,
});

/** Every report, in the design's order (the list draws them group by group). */
export const REPORT_CATALOG: readonly ReportItem[] = [
  // The Department P&L: All departments (the company) and each department by its own P&L, Actual on the invoices
  // or Performance on the orders (`dbasis`, Actual when absent; owner 2026-11-19, 2026-11-25, 2026-12-04). Each view
  // with its own method and data (owner 2026-11-25: 我会有很多个不同的p&L, 每个的算法和提取的资料不一样).
  tabItem('departments', 'statements'),
  // Its Forecast: the Forecast P&L (owner 2026-09-21: the Hookka Forecast P&L, trading edition — a target per account
  // on the P&L's own tree; the Dashboard reads them beside the actuals).
  { id: 'forecast', label: 'Forecast P&L', group: 'statements', path: '/scm/forecast', navTo: '/scm/forecast', gate: FORECAST_GATE },
  // Actual and Forecast side by side on the P&L's own rows, the company's (owner 2026-11-25: 一张表并排).
  tabItem('pnlviews', 'statements'),
  tabItem('bs', 'statements'),
  tabItem('rp', 'statements'),
  { id: 'board', label: 'Board report', group: 'statements', path: '/scm/board-report', navTo: '/scm/board-report', gate: REPORTS_GATE },
  tabItem('tb', 'statements', true),
  tabItem('ar', 'owes'),
  tabItem('ap', 'owes'),
  // The money in by method, as the Cash Flow's Deposit and Settlement, with what the card money cost; Merchant
  // charges moved in as its By bank view (owner 2026-12-07: collection 改成 collection & merchant).
  tabItem('collection', 'sales'),
  {
    id: 'fair', label: 'Sales report · fairs', title: 'Sales report', group: 'sales',
    path: '/reports/fair-report', navTo: '/reports/fair-report', gate: SALES_REPORT_GATE,
  },
  // Every product the month sold, ranked by gross profit after its share of the gifts (owner 2026-10-05).
  tabItem('products', 'sales'),
  // The orders of a product that costs a %: Finance types the real cost, line by line (owner 2026-12-16). A list to
  // work through, so it opens on every order whatever dates another report was left on.
  { ...tabItem('ordercosts', 'sales'), everyDate: true },
  // Every product change on a sales order: did the selling change cover the cost change? By month (owner 2026-11-23).
  tabItem('changes', 'sales'),
  // The same changes added up P&L-style, by month and by salesperson (owner 2026-11-23: 类似 p&L).
  tabItem('changesum', 'sales'),
  // The month's shipped DOs: how much came from this month's orders, the rest from earlier ones (owner 2026-11-24).
  tabItem('sotodo', 'sales'),
  // What each event cost, from the ledger — voucher and AP invoice lines tagged with it (owner 2026-09-30, 5a).
  tabItem('events', 'events'),
  // Each fair's commission and each order's under it — goods × brand rate once 30% is paid (owner 2026-10-20).
  tabItem('commission', 'events'),
  // What delivery cost by DO — by region, per trip (our lorries overall: the month's lorry cost ÷ its trips; 3PL
  // bill lines), setup & dismantle, repairs by lorry (owner 2026-10-29).
  tabItem('logistics', 'events'),
  // The Dashboard (owner 2026-09-21: the Hookka Dashboard, trading edition — the statements' actuals beside the
  // Forecast P&L).
  { id: 'dashboard', label: 'Dashboard', group: 'plan', path: '/scm/finance-dashboard', navTo: '/scm/finance-dashboard', gate: FORECAST_GATE },
  tabItem('je', 'books', true),
  tabItem('gl', 'books', true),
  // Finance's corrections to recorded payments (docs/bugs/0785) — a report (owner: 包括那个 finance 改
  // sales order 的报告).
  tabItem('corrections', 'audit'),
];

/** The P&L entry and its views (owner 2026-11-25, 2026-12-04): the Department P&L, Actual
 *  by sales invoice (the books), Performance by sales order, Forecast. A view opens a
 *  report of the list; the Department P&L takes its basis from `dbasis` (none reads as
 *  Actual). */
export type PnlFamily = 'department';
export type PnlView = 'actual' | 'performance' | 'forecast';
export type PnlChoice = { family: PnlFamily; view: PnlView; report: ReportId; dbasis: 'actual' | 'performance' | null };

export const PNL_FAMILY_NAMES: Readonly<Record<PnlFamily, string>> = { department: 'Department P&L' };
export const PNL_VIEWS: ReadonlyArray<{ id: PnlView; label: string }> = [
  { id: 'actual', label: 'Actual' },
  { id: 'performance', label: 'Performance' },
  { id: 'forecast', label: 'Forecast' },
];
/** The views that turn on together into one table, every one of them: the Forecast beside Actual or
 *  beside Performance, never Actual and Performance together (pnlViewsOf). */
export const SIDE_BY_SIDE_VIEWS: readonly PnlView[] = PNL_VIEWS.map((v) => v.id);
export type SideBySideView = PnlView;
export const PNL_CHOICES: readonly PnlChoice[] = [
  { family: 'department', view: 'actual', report: 'departments', dbasis: 'actual' },
  { family: 'department', view: 'performance', report: 'departments', dbasis: 'performance' },
  { family: 'department', view: 'forecast', report: 'forecast', dbasis: null },
];

/** The Forecast beside Actual (`?tab=pnlviews&views=actual,forecast`) or Performance (`views=performance,forecast`): one table, the company's. */
export const PNL_SIDE_BY_SIDE: { family: PnlFamily; report: ReportId; views: readonly SideBySideView[] } = {
  family: 'department', report: 'pnlviews', views: SIDE_BY_SIDE_VIEWS,
};
/** The side-by-side table read month by month (`&by=month`); it stays as the views turn on and off. */
export const PNL_BY_MONTH = { param: 'by', value: 'month' } as const;

/** The P&L a report is a view of: the list shows the P&L's views as one entry. */
export const pnlFamilyOf = (id: ReportId): PnlFamily | null =>
  PNL_CHOICES.find((c) => c.report === id)?.family ?? (id === PNL_SIDE_BY_SIDE.report ? PNL_SIDE_BY_SIDE.family : null);

const viewsNamed = (raw: string | null): Set<string> => new Set((raw ?? '').split(',').map((v) => v.trim()));
/** The side-by-side views an address names (`views=actual,forecast`), each once, in the picker's order;
 *  an old link naming Actual and Performance keeps Actual. */
export const pnlViewsOf = (raw: string | null): SideBySideView[] => {
  const named = viewsNamed(raw);
  if (named.has('actual')) named.delete('performance');
  return SIDE_BY_SIDE_VIEWS.filter((v) => named.has(v));
};

/** Where an old address of the Overall P&L lands now that it is gone (owner 2026-12-04): its page —
 *  and its Performance view's, gone since 2026-11-28 — on the Department P&L's Actual, whose All
 *  departments is the company's P&L; an old side-by-side link naming Performance with Actual, or
 *  alone, keeps its other views, and with one left it is Actual's page. Performance with the
 *  Forecast alone is today's table. Null when the address needs no move. */
export function movedPnlSearch(params: URLSearchParams): URLSearchParams | null {
  const tab = params.get('tab');
  const q = new URLSearchParams(params);
  const onActual = (): URLSearchParams => {
    q.set('tab', 'departments');
    q.set('dbasis', 'actual');
    return q;
  };
  if (tab === 'pnl' || tab === 'performance') return onActual();
  const named = viewsNamed(params.get('views'));
  if (tab !== PNL_SIDE_BY_SIDE.report || !named.has('performance')) return null;
  if (named.has('forecast') && !named.has('actual')) return null;
  const left = pnlViewsOf(params.get('views')).filter((v) => v !== 'performance');
  if (left.length >= 2) {
    q.set('views', left.join(','));
    return q;
  }
  q.delete('views');
  q.delete(PNL_BY_MONTH.param);
  return onActual();
}

/** The Collection & merchant report's view, as the URL names it (CollectionReport). */
export const COLLECTION_VIEW_PARAM = 'cview';

/** Where an old Merchant charges address lands now that it is the Collection & merchant report's
 *  By bank view (owner 2026-12-07), the rest of the address kept. Null when the address needs no move. */
export function movedChargesSearch(params: URLSearchParams): URLSearchParams | null {
  if (params.get('tab') !== 'charges') return null;
  const q = new URLSearchParams(params);
  q.set('tab', 'collection');
  q.set(COLLECTION_VIEW_PARAM, 'bank');
  return q;
}

/** The view a page is: its report, and on the Department P&L its basis (none reads as Actual). */
export function pnlChoiceOf(id: ReportId, dbasis: string | null): PnlChoice | null {
  const basis = dbasis === 'performance' ? 'performance' : 'actual';
  return PNL_CHOICES.find((c) => c.report === id && (c.dbasis == null || c.dbasis === basis)) ?? null;
}

/** A member of the sidebar's one Reports entry: a sidebar entry (NavTab) in
 *  all but name — its address, name, icon and gate. */
export type ReportNavMember = { to: string; label: string; icon: LucideIcon } & ReportGate;

/** The sidebar's Reports entry's members (batch 6 §1.1): every report with a
 *  gate of its own, at the address its old sidebar entry had. Hidden from the
 *  sidebar — they decide whether the one entry shows, where it goes and when it
 *  is lit, so they carry the entry's own icon; the phone's menu reads them the
 *  same way. */
export const REPORT_NAV_MEMBERS: ReportNavMember[] = REPORT_CATALOG.flatMap((r) => (
  r.gate ? [{ to: r.navTo, label: r.label, icon: BarChart3, ...r.gate, ...navAreaOf(r.gate) }] : []
));

/** A report's sidebar entry follows the area its route is guarded by
 *  (App.tsx: /scm/accounting, /scm/forecast and /scm/finance-dashboard are all
 *  `scm.finance.accounting`), not the report's own reader key (HC-0305). */
function navAreaOf(gate: ReportGate): Partial<ReportGate> {
  return gate === REPORTS_GATE || gate === FORECAST_GATE ? { anyAccess: ['scm.finance.accounting'] } : {};
}

export const reportById = (id: ReportId): ReportItem => {
  const item = REPORT_CATALOG.find((r) => r.id === id);
  if (!item) throw new Error(`No report ${id}`);
  return item;
};

/** The report an Accounting tab is, when it is one. Journal entries, the
 *  General ledger and the Trial balance are reports only when opened from the
 *  report list (`in=reports`); from Books they are Books pages. */
export function reportOfAccountingTab(tab: AccountingTab, inReports: boolean): ReportItem | null {
  const item = REPORT_CATALOG.find((r) => r.tab === tab);
  if (!item) return null;
  return item.inReports && !inReports ? null : item;
}

/** A shared report range, ISO `YYYY-MM-DD`. */
export type ReportRange = { from: string; to: string };

/** Where a report opens: its page, its tab, `in=reports` for a Books page, and
 *  the range in use — so the dates follow the reader from report to report,
 *  but for one that opens on every date. */
export function reportHref(item: ReportItem, range?: ReportRange | null): string {
  const q = new URLSearchParams();
  if (item.tab) q.set('tab', item.tab);
  if (item.inReports) q.set('in', 'reports');
  if (range && range.from && range.to && !item.everyDate) {
    q.set('from', range.from);
    q.set('to', range.to);
  }
  const s = q.toString();
  return s ? `${item.path}?${s}` : item.path;
}
