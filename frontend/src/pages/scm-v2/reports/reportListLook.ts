
import type { LucideIcon } from 'lucide-react';
import {
  ArrowLeftRight, Banknote, BookOpen, CalendarDays, Columns3, CreditCard, FileText, Flag, HandCoins, History,
  LayoutDashboard, ListChecks, Network, Package, PenLine, PieChart, Presentation, Replace, Scale, TrendingUp, Truck, Users, Wallet,
} from 'lucide-react';
import type { PnlFamily, ReportId } from '../reports-catalog';

/** The list's entry for the P&L, its views folded into it (owner 2026-11-25, 2026-12-04). */
export const PNL_LOOK: Readonly<Record<PnlFamily, { label: string; icon: LucideIcon; desc: string }>> = {
  department: { label: 'Department P&L', icon: Network, desc: 'The company and each department by its own P&L: Actual by sales invoice, Performance by sales order, and Forecast' },
};

export const REPORT_LOOK: Readonly<Record<ReportId, { icon: LucideIcon; desc: string }>> = {
  pnlviews: { icon: Columns3, desc: 'Actual and Forecast side by side on the same rows, with their difference' },
  departments: { icon: Network, desc: 'Each department by its own P&L: the Exhibition on its orders, Operation by its sheet, G&A against its share, Logistics with its whole cost report' },
  bs: { icon: Scale, desc: 'What the company owns and owes as at a day, with each line’s % of total assets' },
  rp: { icon: Banknote, desc: 'Money in and out of every bank and cash account, by layout row' },
  tb: { icon: ListChecks, desc: 'Debits and credits of every account; the difference must be 0.00' },
  ar: { icon: HandCoins, desc: 'What each debtor owes as at a day, by invoice month or days, with unapplied money' },
  ap: { icon: Wallet, desc: 'What is owed to each creditor as at a day, by invoice month or days, with unapplied money' },
  collection: { icon: CreditCard, desc: 'Deposit and balance by salesman, method and bank, as the Cash Flow counts them, with what the card money cost; by method and by bank too' },
  fair: { icon: TrendingUp, desc: 'Sales orders, delivery orders and invoices anchored on the fair, and each fair’s P&L' },
  products: { icon: Package, desc: 'Every product the month sold, ranked by gross profit after its share of the gifts' },
  ordercosts: { icon: PenLine, desc: 'The orders of a product that costs a % of its selling price: type the real cost, with the PO price beside it' },
  changes: { icon: Replace, desc: 'Every product change on an order in a month: selling and cost before and after, and whether the price covered the cost' },
  changesum: { icon: ArrowLeftRight, desc: 'Product changes added up by month and by salesperson: selling, cost and margin change, and the shortfall' },
  sotodo: { icon: PieChart, desc: "The month's orders by Processing Date, this month's and the backlog's, and the backlog cover rates with their average" },
  events: { icon: CalendarDays, desc: 'What each event cost, from the voucher and bill lines tagged with it' },
  commission: { icon: Users, desc: 'Each fair’s commission and the orders under it' },
  logistics: { icon: Truck, desc: 'What delivery cost by DO: the P&L by region, per trip, setup & dismantle, and repairs by lorry' },
  forecast: { icon: Flag, desc: 'Months across, P&L accounts down on the layout tree, a target per account' },
  board: { icon: Presentation, desc: 'One finished month in eight A4 pages: results, balance sheet, cash, orders, who owes whom, purchasing, delivery and service' },
  dashboard: { icon: LayoutDashboard, desc: 'The statements’ actuals beside the forecast, per month or quarter' },
  je: { icon: BookOpen, desc: 'Every journal with its lines, search and filters' },
  gl: { icon: FileText, desc: 'One account’s lines with a running balance, any date range' },
  corrections: { icon: History, desc: 'Every Finance edit to a customer payment: before and after, by whom, when and why' },
};
