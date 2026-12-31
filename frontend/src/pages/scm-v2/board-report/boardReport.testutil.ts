import type { AgingReportData } from '../../../vendor/scm/lib/aging-queries';
import type { DashboardPayload, DashboardPeriod } from '../../../vendor/scm/lib/dashboard-queries';
import type { CollectionNode, CollectionReport } from '../../../vendor/scm/lib/collection-report-queries';
import type { FairSoResponse, FairSoRow } from '../../../vendor/scm/lib/fair-report-queries';
import type { OnTimeData } from '../../../vendor/scm/lib/on-time-queries';
import type { LaidNode } from '../../../vendor/scm/lib/report-layout';
import { monthBefore, monthEnd, monthStartOf } from '../../../vendor/scm/lib/report-monthly';
import type { BoardBalance, BoardDelivery, BoardPnl, BoardPurchasing, BoardService } from './boardReportSources';

/** Made-up answers for the endpoints the board report reads: every name starts ZZTEST, every figure is worked out from the
 *  month, and the statements add up the way the server's do. */
export type FakeBooks = { booksFrom: string; crowded: boolean };
export const FAKE_BOOKS: FakeBooks = { booksFrom: '2025-01', crowded: false };

const index = (month: string): number => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
const wave = (month: string, base: number, swing: number, at: number): number => base + ((index(month) * 1_037_387 + at * 104729) % swing);
const pct = (sen: number, base: number): number | null => (base === 0 ? null : Math.round((sen / base) * 1000) / 10);
const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
const account = (id: string, label: string, amountSen: number, base: number): LaidNode => ({ kind: 'account', id: `acc:${id}`, label: `${id} · ${label}`, code: id, amountSen, pct: pct(amountSen, base), children: [] });
const group = (id: string, label: string, children: LaidNode[], base: number): LaidNode => {
  const amountSen = sum(children.map((c) => c.amountSen));
  return { kind: 'category', id, label, amountSen, pct: pct(amountSen, base), children };
};
const total = (nodes: LaidNode[]): number => sum(nodes.map((n) => n.amountSen));

const parts = (books: FakeBooks, id: string, label: string, sen: number, base: number): LaidNode[] => {
  const n = books.crowded ? 20 : 1;
  const each = Math.floor(sen / n);
  return Array.from({ length: n }, (_, i) => account(`${id}${i}`, n === 1 ? label : `${label} ${i + 1}`, i === 0 ? sen - each * (n - 1) : each, base));
};

const EXPENSES: Array<[string, string[]]> = [
  ['Salary & related', ['ZZTEST Basic salary', 'ZZTEST EPF and SOCSO', 'ZZTEST Overtime']],
  ['Rental', ['ZZTEST Showroom rental', 'ZZTEST Warehouse rental']],
  ['Marketing', ['ZZTEST Online ads', 'ZZTEST Exhibition booth']],
  ['Transport', ['ZZTEST Fuel and toll', 'ZZTEST Lorry repairs']],
  ['Office', ['ZZTEST Utilities', 'ZZTEST Software']],
];

export const fakePnl = (month: string, books: FakeBooks): BoardPnl => {
  const open = month >= books.booksFrom ? 1 : 0;
  const lots = books.crowded ? 9 : 1;
  const sofa = open * wave(month, 41_250_037, 9_400_000, 1);
  const bed = open * wave(month, 23_110_019, 6_200_000, 2);
  const base = sofa + bed;
  const tradingIncome = base === 0 ? [] : [group('sales', 'Sales', [account('500-0001', 'ZZTEST Sofa sales', sofa, base), account('500-0002', 'ZZTEST Mattress and bedframe sales', bed, base)], base)];
  const costOfSales = base === 0 ? [] : [group('cos', 'Goods sold', [account('610-0001', 'ZZTEST Goods sold', Math.round(base * 0.54), base), account('610-0002', 'ZZTEST Inward freight', wave(month, 810_011, 90_000, 3), base)], base)];
  const otherIncome = base === 0 ? [] : [group('oi', 'Other income', [account('530-0001', 'ZZTEST Interest received', wave(month, 31_007, 9_000, 4), base)], base)];
  const expenses = base === 0 ? [] : Array.from({ length: lots }, (_, k) => EXPENSES.map(([label, accounts], g) => group(`e${k}${g}`, k === 0 ? label : `${label} ${k + 1}`,
    accounts.map((name, i) => account(`9${k}${g}-000${i + 1}`, name, Math.round(wave(month, 1_350_013, 1_600_000, g * 9 + i + k) / lots), base)), base))).flat();
  const [income, cost, other, spent] = [total(tradingIncome), total(costOfSales), total(otherIncome), total(expenses)];
  return {
    from: monthStartOf(month), to: monthEnd(month),
    stock: { closingProvisional: false }, estimates: [],
    layout: { baseSen: base === 0 ? null : base, tradingIncome, costOfSales, otherIncome, expenses, taxation: [] },
    totals: { tradingIncomeSen: income, costOfSalesSen: cost, grossProfitSen: income - cost, otherIncomeSen: other, expensesSen: spent, netProfitSen: income - cost + other - spent },
  };
};

const cashOf = (month: string, books: FakeBooks) => {
  const open = month >= books.booksFrom ? 1 : 0;
  const receipts = open * wave(month, 63_120_041, 8_000_000, 5);
  const loan = open * 5_000_000;
  const suppliers = open * wave(month, 38_400_023, 5_000_000, 6);
  const running = open * wave(month, 19_800_007, 4_000_000, 7);
  const inSen = receipts + loan;
  const outSen = suppliers + running;
  const tree = open === 0 ? [] : [
    group('in', 'Money received', [group('in-c', 'Customers', [account('c1', 'ZZTEST Card and online', Math.round(receipts * 0.7), inSen), account('c2', 'ZZTEST Cash', receipts - Math.round(receipts * 0.7), inSen)], inSen), group('in-o', 'Others', [account('o1', 'ZZTEST Hire purchase', loan, inSen)], inSen)], inSen),
    group('out', 'Money paid', [group('out-s', 'Suppliers', parts(books, 's', 'ZZTEST Local suppliers', suppliers, outSen), outSen), group('out-r', 'Running costs', [account('r1', 'ZZTEST Salary', Math.round(running * 0.6), outSen), account('r2', 'ZZTEST Rental and others', running - Math.round(running * 0.6), outSen)], outSen)], outSen),
  ];
  return { inSen, outSen, netSen: inSen - outSen, tree };
};

export const fakePeriod = (month: string, books: FakeBooks): DashboardPeriod => {
  const pnl = fakePnl(month, books);
  const t = pnl.totals;
  const cash = cashOf(month, books);
  let openingSen = month >= books.booksFrom ? 48_200_063 : 0;
  for (let m = books.booksFrom; m < month; m = monthBefore(m, -1)) openingSen += cashOf(m, books).netSen;
  const closingSen = openingSen + cash.netSen;
  const bs = fakeBalance(month, books);
  const inventorySen = month >= books.booksFrom ? 91_300_029 : 0;
  const staffCostSen = pnl.layout.expenses[0]?.amountSen ?? 0;
  return {
    key: month, label: month, from: monthStartOf(month), to: monthEnd(month), months: [month], partial: false,
    actual: {
      baseSen: t.tradingIncomeSen, salesSen: t.tradingIncomeSen, costOfSalesSen: t.costOfSalesSen, grossProfitSen: t.grossProfitSen, otherIncomeSen: t.otherIncomeSen,
      expensesSen: t.expensesSen, staffCostSen, otherExpensesSen: t.expensesSen - staffCostSen, profitBeforeTaxSen: t.netProfitSen, taxationSen: 0, netProfitSen: t.netProfitSen,
    },
    forecast: null, performance: null, compare: null, costStructure: null,
    cashFlow: { ...cash, openingSen, closingSen },
    balanceSheet: {
      assetsSen: bs.totals.assetsSen, liabilitiesSen: bs.totals.liabilitiesSen, equitySen: bs.totals.equitySen, earningsSen: bs.totals.earningsSen,
      currentAssetsSen: bs.totals.assetsSen, currentLiabilitiesSen: bs.totals.liabilitiesSen, inventorySen, debtToAssetPct: pct(bs.totals.liabilitiesSen, bs.totals.assetsSen), checkSen: 0,
    },
    ratios: { grossMarginPct: null, netMarginPct: null, currentRatio: 1.62, quickRatio: 0.94, roePct: 4.1, roaPct: 2.2 },
    forecastBalanceSheet: null, forecastRatios: null, stock: { closingProvisional: false },
  };
};

export const fakeDashboard = (from: string, to: string, books: FakeBooks): DashboardPayload => {
  const periods: DashboardPeriod[] = [];
  for (let m = from; m <= to; m = monthBefore(m, -1)) periods.push(fakePeriod(m, books));
  return { granularity: 'month', today: monthEnd(to), window: { from: monthStartOf(from), to: monthEnd(to) }, forecastMonths: [], groups: { performance: [], compare: [], costStructure: [] }, periods };
};

export function fakeBalance(month: string, books: FakeBooks): BoardBalance {
  const open = month >= books.booksFrom ? 1 : 0;
  const bank = open * wave(month, 52_000_071, 7_000_000, 8);
  const [stock, plant] = [open * 91_300_029, open * 20_410_003];
  const assetsSen = bank + stock + plant;
  const payable = open * wave(month, 47_600_011, 6_000_000, 9);
  const deposits = open * 21_700_009;
  const capital = open * 50_000_000;
  const earningsSen = assetsSen - payable - deposits - capital;
  const n = (nodes: LaidNode[]): LaidNode[] => (open === 0 ? [] : nodes);
  return {
    asOf: monthEnd(month),
    layout: {
      baseSen: open === 0 ? null : assetsSen,
      assets: n([group('fa', 'Fixed assets', [account('200-0001', 'ZZTEST Lorries and fittings', plant, assetsSen)], assetsSen), group('ca', 'Current assets', [account('310-0001', 'ZZTEST Bank and cash', bank, assetsSen), account('330-0001', 'ZZTEST Stock', stock, assetsSen)], assetsSen)]),
      liabilities: n([group('cl', 'Current liabilities', [...parts(books, '400-', 'ZZTEST Trade creditors', payable, assetsSen), account('410-0001', 'ZZTEST Customer deposits', deposits, assetsSen)], assetsSen)]),
      equity: n([group('eq', 'Share capital', [account('100-0001', 'ZZTEST Paid-up capital', capital, assetsSen)], assetsSen)]),
    },
    totals: { assetsSen, liabilitiesSen: payable + deposits, equitySen: capital, earningsSen, checkSen: 0 },
  };
}

const SHOWROOMS = [...['North', 'Central', 'South', 'East', 'West', 'Island'].map((x) => `ZZTEST Showroom ${x}`), ...Array.from({ length: 8 }, (_, i) => `ZZTEST Fair Hall ${String.fromCharCode(65 + i)}`)];
const BRANDS = Array.from({ length: 9 }, (_, i) => `ZZTEST Brand ${i + 1}`);
const SELLERS = Array.from({ length: 15 }, (_, i) => `ZZTEST Seller ${String(i + 1).padStart(2, '0')}`);

const fakeOrder = (month: string, i: number): FairSoRow => {
  const amount = wave(month, 180_013, 760_000, i);
  return {
    venue: i % 11 === 5 ? null : (SHOWROOMS[((i * i) % 29) % SHOWROOMS.length] ?? null), venue_id: null, state: null, project_id: null, project: null, project_start_date: null, project_end_date: null,
    salesperson_id: null, salesperson: SELLERS[((i * i) % 31) % SELLERS.length] ?? null, branding: BRANDS[((i * i) % 17) % BRANDS.length] ?? null,
    so_date: `${month}-10`, so_no: `ZZTEST-SO-${month}-${i}`, order_form: null, amount_sen: amount, selling_sen: amount, service_rev_sen: 0,
    cost_by_category: { mattress_sofa_cost_sen: 0, bedframe_cost_sen: 0, accessories_cost_sen: 0, others_cost_sen: 0, service_cost_sen: 0 },
    total_so_cost_sen: 0, goods_cost_sen: 0, margin_pct: null, balance_sen: 0, paid_total_sen: 0, deposit_sen: 0, payment_methods: [],
    deposit_by_tender: { Cash: 0, Merchant: 0, Installment: 0, Online: 0, Voucher: 0 }, below_deposit: false,
  };
};

export const fakeSales = (month: string): FairSoResponse => {
  const rows = Array.from({ length: 118 + (index(month) % 23) }, (_, i) => fakeOrder(month, i));
  const amount = sum(rows.map((r) => r.amount_sen));
  return {
    stage: 'so', rows,
    summary: {
      orders: rows.length, total_amount_sen: amount, total_selling_sen: amount, total_service_rev_sen: 0, total_so_cost_sen: 0, total_goods_cost_sen: 0, total_margin_sen: 0,
      margin_pct: null, total_balance_sen: 0, below_deposit_count: 0, tender_totals: { Cash: 0, Merchant: 0, Installment: 0, Online: 0, Voucher: 0 },
    },
    filters: { stage: 'so', venue: null, state: null, project: null, branding: null, salesperson: null, month: null, date_from: monthStartOf(month), date_to: monthEnd(month) },
    meta: { access_tier: 'management' },
  };
};

export const fakeAging = (side: 'ar' | 'ap', month: string): AgingReportData => {
  const rows = Array.from({ length: side === 'ar' ? 31 : 22 }, (_, i) => {
    const cells = [0, 1, 2, 3, 4].map((k) => ((i + k) % 3 === 0 ? wave(month, 90_007, 910_000, i * 5 + k) : 0));
    const unappliedSen = i % 6 === 4 ? -45_003 : 0;
    return { key: `${side}-${i}`, code: null, name: `ZZTEST ${side === 'ar' ? 'Customer' : 'Supplier'} ${String(i + 1).padStart(2, '0')}`, balanceSen: sum(cells) + unappliedSen, cells, unappliedSen, items: [], unapplied: [] };
  });
  return {
    asOf: monthEnd(month), basis: 'invoice', buckets: 'month', control: 'all', rows,
    totals: { balanceSen: sum(rows.map((r) => r.balanceSen)), cells: [0, 1, 2, 3, 4].map((k) => sum(rows.map((r) => r.cells[k] ?? 0))), unappliedSen: sum(rows.map((r) => r.unappliedSen)) },
    controls: [], differenceSen: 0, outside: { count: 0, sen: 0 },
  };
};

const collected = (key: 'deposit' | 'balance', amountSen: number, payments: number): CollectionNode => ({
  key, label: key, outside: false, payments, depositSen: key === 'deposit' ? amountSen : 0, balanceSen: key === 'balance' ? amountSen : 0, amountSen,
  chargeSen: 0, chargePct: 0, notMatched: 0, notMatchedSen: 0, under: 0,
  depositSalesSen: 0, depositPct: null, balanceSalesSen: 0, balancePct: null, children: [], lines: [],
});

export const fakeCollection = (month: string): CollectionReport => {
  const view = (node: CollectionNode) => ({ groups: [], outside: [], total: node });
  const [deposit, balance] = [collected('deposit', wave(month, 27_100_003, 900_000, 11), 132), collected('balance', wave(month, 35_900_017, 900_000, 12), 96)];
  return { from: monthStartOf(month), to: monthEnd(month), thresholdPct: 50, salespeople: [], bySalesman: view(collected('deposit', 0, 0)), deposit: view(deposit), balance: view(balance) };
};

export const fakePurchasing = (month: string): BoardPurchasing => {
  const bySupplier = Array.from({ length: 10 }, (_, i) => ({
    key: `ZZTEST Supplier ${String(i + 1).padStart(2, '0')}`, raised: { pos: 3 + i, sen: wave(month, 900_011, 4_000_000, i) }, receivedSen: wave(month, 700_009, 3_600_000, i + 3),
    open: { sen: 210_000 * i, late: i % 3, lateSen: (i % 3) * 120_007 }, supplierLead: { receipts: 4, onTimePct: 80, avgDays: 21 },
  }));
  const add = (pick: (g: (typeof bySupplier)[number]) => number): number => sum(bySupplier.map(pick));
  return {
    from: monthStartOf(month), to: monthEnd(month), asOf: monthEnd(month), bySupplier,
    total: { key: 'total', raised: { pos: add((g) => g.raised.pos), sen: add((g) => g.raised.sen) }, receivedSen: add((g) => g.receivedSen), open: { sen: add((g) => g.open.sen), late: add((g) => g.open.late), lateSen: add((g) => g.open.lateSen) }, supplierLead: { receipts: 40, onTimePct: 82.5, avgDays: 21.4 } },
    billed: { totalSen: wave(month, 24_000_013, 900_000, 13), count: 64 },
  };
};

export const fakeDelivery = (month: string): BoardDelivery => {
  const byRegion = ['Klang Valley', 'North', 'South', 'East Coast', 'Perak', 'Melaka', 'Pahang', 'Sabah', 'Sarawak'].map((x, i) => ({ region: `ZZTEST ${x}`, orders: 64 - i * 6, amountSen: wave(month, 9_000_017, 5_000_000, i + 20), avgOrderSen: null }));
  return { period: { from: monthStartOf(month), to: monthEnd(month), doCount: sum(byRegion.map((r) => r.orders)), doAmountSen: sum(byRegion.map((r) => r.amountSen)), podClosed: 171, byRegion } };
};

export const fakeOnTime = (month: string): OnTimeData => ({
  today: monthEnd(month), from: monthStartOf(month), to: monthEnd(month), delivered: 168, onTime: 141, early: 12, late: 15, lateOpen: 4, ratePct: 91.1,
  byLorry: [], byDriver: [], byRegion: [], excluded: { offPeninsula: 0, noPromise: 0, noDeliveryTime: 0 }, orders: [],
});

export const fakeService = (month: string): BoardService => {
  const trend = Array.from({ length: 12 }, (_, i) => {
    const m = monthBefore(month, 11 - i);
    return { month: m, opened: wave(m, 18, 14, 30), closed: wave(m, 15, 15, 31), backlog: wave(m, 21, 12, 32), avgDaysToClose: 11 + (i % 5) };
  });
  const last = trend[trend.length - 1]!;
  return { from: monthStartOf(month), to: monthEnd(month), opened: last.opened, closed: last.closed, trend };
};

export const FAKE_COMPANY = { id: 7, name: 'ZZTEST Furniture Sdn Bhd' };

/** The answer to one of the report's addresses, or null for any other. */
export const fakeAnswer = (address: string, books: FakeBooks): unknown => {
  const url = new URL(address, 'http://zztest.test');
  const q = (name: string): string => url.searchParams.get(name) ?? '';
  const path = url.pathname.replace(/^\/api\/scm/, '');
  const month = (name: string): string => q(name).slice(0, 7);
  switch (path) {
    case '/api/companies': return { companies: [FAKE_COMPANY], activeCompanyId: FAKE_COMPANY.id, activeCompanyCode: 'ZZTEST' };
    case '/accounting/dashboard': return fakeDashboard(q('from'), q('to'), books);
    case '/accounting/reports/pnl': return fakePnl(month('from'), books);
    case '/accounting/reports/balance-sheet': return fakeBalance(month('asOf'), books);
    case '/accounting/reports/collection': return fakeCollection(month('from'));
    case '/accounting/ar-aging': return fakeAging('ar', month('asOf'));
    case '/accounting/ap-aging': return fakeAging('ap', month('asOf'));
    case '/reports/fair-report': return fakeSales(month('date_from'));
    case '/procurement-overview': return fakePurchasing(month('from'));
    case '/logistic-overview': return fakeDelivery(month('from'));
    case '/logistic-overview/on-time': return fakeOnTime(month('from'));
    case '/api/assr/quality-overview': return q('fCompany') === String(FAKE_COMPANY.id) ? fakeService(month('from')) : null;
    default: return null;
  }
};
