/* The Department P&L's arithmetic (owner 2026-11-19). Figures are made up; the
   words are the books' own (the salary journal's team lines, the Other Debtor
   recharges, the warehouse accounts).
     • the split: a P&L line split across the departments always adds up to the line;
     • Operation: the owner's "Operation PNL - Auto" sheet by region — 7% of the DO
       value, the recharges in the month they name, (-) the Logistics P&L's own
       Transport Income, the warehouse rows, manpower by team line (a region named,
       else shared by the DO value), upkeep and insurance in the month booked, then the
       Logistics and Setup/Dismantle results and the net after both;
     • a department's own P&L: its column of the split on the P&L's own tree, the charges
       between departments as rows of their own (- paid, + received); the selling
       department on orders, merchandise in place of the terminal charges, the fair
       transport left to Setup & dismantle; G&A's HQ teams carved out of the payroll
       accounts, the page adding up to G&A's column;
     • All (owner 2026-12-03): the Overall P&L's rows, a column per department; the Total
       is the Overall P&L line by line, the charges come out even, each department's page
       shows the same profit as its column;
     • the estimates (owner 2026-12-02, 像hookka这样): each split by the lines of the month it
       copies, named per figure and month, never a ledger line of its own. */

import { describe, expect, test } from 'vitest';
import {
  PNL_BLOCKS, bookedSalesExService, buildDeptView, buildOperationPnl, deptLines, estimatedSum, gaTeams,
  opEstimated, operationRows, opSum, shareByValue, splitEstimates, splitLine, splitLineParts, splitPnlLines, unassignedOf,
  type DeptLinesInput, type DeptMonthSplit, type LogisticsMonthIn, type OrdersMonthIn, type PnlBlock,
} from './department-pnl';
import { chargesOf } from './department-charges';
import { betweenRows, planColumns, type DeptColumn } from './department-columns';
import { ALL_TOTAL, buildAllView, type AllView } from './department-all';
import { isMixedAccount, parsePlan, type DepartmentPlan, type DeptAccount } from './department-rows';
import type { BillLine, Leg } from './logistics-pnl';
import type { LaidNode, LayoutItem } from '../../acc/report-layout';
import { isEstimateLine } from '../../acc/expense-estimates';

const acc = (account_code: string, account_name: string, extra: Partial<DeptAccount> = {}): DeptAccount =>
  ({ account_code, account_name, account_type: 'EXPENSE', is_active: true, logistics_row: null, department_row: null, ...extra });
let seq = 0;
const leg = (accountCode: string, day: string, debitSen: number, notes: string | null = null, creditSen = 0): Leg =>
  ({ lineId: `l${++seq}`, accountCode, accountName: null, day, debitSen, creditSen, notes, docNo: `JE-${seq}` });

const HOUZS = parsePlan({ departments: ['exhibition', 'operation', 'logistics', 'ga'], selling: 'exhibition', folds: { showroom: 'ga' } });
const SHOP = parsePlan({ departments: ['showroom', 'ga'], selling: 'showroom', folds: { exhibition: 'showroom', operation: 'showroom', logistics: 'showroom' } });

const BOOKED = { orders: null, merchandise: null, between: [], rebates: null, booth: null, opex: null, teams: null, moved: new Set<string>(), base: null } as const;

function splitFromLegs(months: readonly string[], legs: readonly Leg[], chart: ReadonlyMap<string, DeptAccount>, payroll: ReadonlySet<string>, plan: DepartmentPlan): DeptMonthSplit[] {
  const mixed = new Set([...chart.values()].filter((a) => isMixedAccount(a, payroll)).map((a) => a.account_code));
  return months.map((month) => {
    const amount = new Map<string, number>();
    const copied = new Map<string, number>();
    const legsOf = new Map<string, Leg[]>();
    const copiesOf = new Map<string, Leg[]>();
    for (const l of legs.filter((x) => x.day.slice(0, 7) === month)) {
      const sen = l.debitSen - l.creditSen;
      amount.set(l.accountCode, (amount.get(l.accountCode) ?? 0) + sen);
      if (mixed.has(l.accountCode)) legsOf.set(l.accountCode, [...(legsOf.get(l.accountCode) ?? []), l]);
      if (!isEstimateLine(l.lineId)) continue;
      copied.set(l.accountCode, (copied.get(l.accountCode) ?? 0) + sen);
      if (mixed.has(l.accountCode)) copiesOf.set(l.accountCode, [...(copiesOf.get(l.accountCode) ?? []), l]);
    }
    const expenses = [...amount].map(([code, amountSen]) => ({ code, name: chart.get(code)?.account_name ?? code, amountSen }));
    const blocks = splitPnlLines({ lines: { tradingIncome: [], costOfSales: [], otherIncome: [], expenses, taxation: [] }, chart, payroll, mixed, legsOf, plan, place: null, trade: false });
    const est = splitEstimates({ estimates: [...copied].map(([code, sen]) => ({ code, sen })), chart, payroll, mixed, legsOf: copiesOf, plan, place: null });
    return { month, blocks: { ...blocks, expenses: blocks.expenses.map((l) => (est.has(l.code) ? { ...l, est: est.get(l.code)!.cells } : l)) } };
  });
}
const flat = (ns: readonly LaidNode[]): LaidNode[] => ns.flatMap((n) => [n, ...flat(n.children)]);

describe('the split: one P&L line across the company\'s departments', () => {
  const staff = acc('900-S100', 'STAFF SALARIES & OVERTIME');
  const payLegs = [
    { accountCode: '900-S100', notes: 'FINANCE - SALARY - OCT2026', debitSen: 3_000, creditSen: 0 },
    { accountCode: '900-S100', notes: "OPERATION HELPER SALARY - OCT'26", debitSen: 2_000, creditSen: 0 },
    { accountCode: '900-S100', notes: "WAREHOUSE OPERATIONS SALARY - OCT'26", debitSen: 4_000, creditSen: 0 },
    { accountCode: '900-S100', notes: "GROSS SALARY - OCT'26", debitSen: 500, creditSen: 0 },
  ];
  test('a payroll account splits by its team lines; a line naming none is the selling department\'s; the cells add up', () => {
    const cells = splitLine({ amountSen: 9_500, sign: 1, account: staff, payroll: true, recharge: false, mixed: true, fallback: 'none', plan: HOUZS, legs: payLegs });
    expect(cells).toEqual({ exhibition: 500, operation: 4_000, logistics: 2_000, ga: 3_000, none: 0 });
    expect(Object.values(cells).reduce((a, b) => a! + b!, 0)).toBe(9_500);
    expect(splitLine({ amountSen: 9_600, sign: 1, account: staff, payroll: true, recharge: false, mixed: true, fallback: 'none', plan: HOUZS, legs: payLegs }).none).toBe(100);
  });

  test('its parts are its legs, each in its department, adding up to the line — itemized or not', () => {
    const legs = payLegs.map((l, i) => ({ ...l, lineId: `p${i}` }));
    const parts = splitLineParts({ amountSen: 9_500, sign: 1, account: staff, payroll: true, recharge: false, mixed: true, fallback: 'none', plan: HOUZS, legs, itemize: false, place: null });
    expect(parts.map((x) => [x.leg?.lineId, x.dept, x.sen])).toEqual([['p0', 'ga', 3_000], ['p1', 'logistics', 2_000], ['p2', 'operation', 4_000], ['p3', 'exhibition', 500]]);
    const print = acc('900-P001', 'PRINTING & STATIONERY', { department_row: 'ga' });
    const own = [{ lineId: 'q1', accountCode: '900-P001', notes: null, debitSen: 700, creditSen: 0 }, { lineId: 'q2', accountCode: '900-P001', notes: null, debitSen: 0, creditSen: 200 }];
    const whole = { amountSen: 500, sign: 1 as const, account: print, payroll: false, recharge: false, mixed: false, fallback: 'none' as const, plan: HOUZS, legs: own, place: null };
    expect(splitLineParts({ ...whole, itemize: false }).map((x) => [x.leg, x.dept, x.sen])).toEqual([[null, 'ga', 500]]);
    expect(splitLineParts({ ...whole, itemize: true }).map((x) => [x.leg?.lineId, x.dept, x.sen])).toEqual([['q1', 'ga', 700], ['q2', 'ga', -200]]);
    expect(splitLineParts({ ...whole, legs: undefined, itemize: true }).map((x) => [x.leg, x.dept, x.sen])).toEqual([[null, 'ga', 500]]);
  });

  test("2990's plan: its operation and logistics count in Showroom, its office in G&A", () => {
    expect(splitLine({ amountSen: 9_500, sign: 1, account: staff, payroll: true, recharge: false, mixed: true, fallback: 'none', plan: SHOP, legs: payLegs }))
      .toEqual({ showroom: 6_500, ga: 3_000, none: 0 });
  });

  test('an income line reads credit-positive: recharges by their words, the rest G&A; sales are the selling department\'s', () => {
    const inc = acc('599-0000', 'ADDITIONAL INCOME', { account_type: 'INCOME' });
    expect(splitLine({
      amountSen: 1_500, sign: -1, account: inc, payroll: false, recharge: true, mixed: false, fallback: 'ga', plan: HOUZS,
      legs: [
        { accountCode: '599-0000', notes: "OPERATION CHARGES - SEP'26", debitSen: 0, creditSen: 1_000 },
        { accountCode: '599-0000', notes: "LOGISTICS CHARGES - SEP'26", debitSen: 0, creditSen: 600 },
        { accountCode: '599-0000', notes: 'SUNDRY', debitSen: 100, creditSen: 0 },
      ],
    })).toEqual({ exhibition: 0, operation: 1_000, logistics: 600, ga: -100, none: 0 });
    expect(splitLine({ amountSen: 50_000, sign: -1, account: acc('500-0001', 'SALES OF BEDDING', { account_type: 'INCOME' }), payroll: false, recharge: false, mixed: false, fallback: 'sales', plan: HOUZS, legs: undefined }))
      .toEqual({ exhibition: 50_000, operation: 0, logistics: 0, ga: 0, none: 0 });
  });

  test("the warehouse billed back is Operation's: its rent and its helpers' wages, and a salary advance (owner 2026-12-10); the account's other lines stay G&A", () => {
    const labour = acc('599-0001', 'SALARY / LABOUR INCOME', { account_type: 'INCOME' });
    expect(splitLine({
      amountSen: 500, sign: -1, account: labour, payroll: false, recharge: true, mixed: false, fallback: 'ga', plan: HOUZS,
      legs: [
        { accountCode: '599-0001', notes: "helper wages - sept'2026", debitSen: 0, creditSen: 1_300 },
        { accountCode: '599-0001', notes: "STOREKEEPER MANAGEMENT - sept'2026", debitSen: 0, creditSen: 500 },
        { accountCode: '599-0001', notes: 'ADVANCE & SALARY — HC-APV-2609-002', debitSen: 1_700, creditSen: 0 },
        { accountCode: '599-0001', notes: "IT salary nov'26", debitSen: 0, creditSen: 400 },
      ],
    })).toEqual({ exhibition: 0, operation: 100, logistics: 0, ga: 400, none: 0 });
    const rent = acc('570-0030', 'RENTAL INCOME - WH (BALAKONG)', { account_type: 'INCOME' });
    expect(splitLine({
      amountSen: 3_000, sign: -1, account: rent, payroll: false, recharge: true, mixed: false, fallback: 'ga', plan: HOUZS,
      legs: [{ accountCode: '570-0030', notes: "WAREHOUSE (BALAKONG) RENTAL - NOV'2026", debitSen: 0, creditSen: 3_000 }],
    })).toEqual({ exhibition: 0, operation: 3_000, logistics: 0, ga: 0, none: 0 });
  });

  test("an account goes whole to its department, the plan folding it; an expense account with none says so", () => {
    const one = (account: DeptAccount, plan = HOUZS) => splitLine({ amountSen: 777, sign: 1, account, payroll: false, recharge: false, mixed: false, fallback: 'none', plan, legs: undefined });
    expect(one(acc('900-R004', 'WAREHOUSE - (PENANG)', { department_row: 'op_rental_pg' })).operation).toBe(777);
    expect(one(acc('900-R009', 'SHOW ROOM (KELANA JAYA)', { department_row: 'showroom' })).ga).toBe(777);
    expect(one(acc('900-R048', 'RENTAL OF SHOWROOM - 2990S', { department_row: 'showroom' }), SHOP).showroom).toBe(777);
    expect(one(acc('900-U014', 'UPKEEP OF LORI - VRH 9058')).none).toBe(777);
  });
});

describe('a month amount shared by the DO value', () => {
  test('in whole sen, the remainder to the largest shares; no DO keeps it in KL', () => {
    expect(shareByValue(1_000, { PG: 1, KL: 3, EM: 0 })).toEqual({ PG: 250, KL: 750, EM: 0 });
    expect(shareByValue(100, { PG: 1, KL: 1, EM: 1 })).toEqual({ PG: 34, KL: 33, EM: 33 });
    expect(shareByValue(-100, { PG: 1, KL: 1, EM: 1 })).toEqual({ PG: -34, KL: -33, EM: -33 });
    expect(shareByValue(500, { PG: 0, KL: 0, EM: 0 })).toEqual({ PG: 0, KL: 500, EM: 0 });
  });
});

describe("Operation: the owner's sheet by region", () => {
  const chart = new Map<string, DeptAccount>([
    ['900-S100', acc('900-S100', 'STAFF SALARIES & OVERTIME')],
    ['900-R004', acc('900-R004', 'WAREHOUSE - (PENANG)', { department_row: 'op_rental_pg' })],
    ['900-R005', acc('900-R005', 'WAREHOUSE - (BELAKONG)', { department_row: 'op_rental_kl' })],
    ['900-R046', acc('900-R046', 'WAREHOUSE - (SABAH/SARAWAK) OUTSOURCE', { department_row: 'op_rental_em' })],
    ['900-W007', acc('900-W007', 'WATER & ELECTRICITY - WH BALAKONG', { department_row: 'op_utilities_kl' })],
    ['900-X001', acc('900-X001', 'INSURANCE WAREHOUSE', { department_row: 'op_insurance_kl' })],
    ['900-P001', acc('900-P001', 'PRINTING & STATIONERY', { department_row: 'ga' })],
  ]);
  const payroll = new Set(['900-S100']);
  const sep: LogisticsMonthIn = {
    doValue: { PG: 200_000, KL: 500_000, EM: 200_000, SG: 100_000 },
    doCount: { PG: 2, KL: 5, EM: 2, SG: 1 },
    transportIncome: { PG: 6_000, KL: 15_000, EM: 6_000, SG: 3_000 },
    fairIncome: { PG: 1_000, KL: 2_000, EM: 0, SG: 0 },
    net: { PG: 4_000, KL: -1_000, EM: 500, SG: 300 },
    fairs: [
      { id: 11, code: 'EV-PG-01', name: 'PENANG HOME FAIR', venue: 'SPICE ARENA', region: 'PG', incomeSen: 1_000, costSen: 400 },
      { id: 12, code: 'EV-KL-01', name: 'KL HOME FAIR', venue: 'MITEC', region: 'KL', incomeSen: 2_000, costSen: 2_600 },
    ],
  };
  const bills: BillLine[] = [
    { lineId: 'b1', billNo: 'HC-ODB-2610-001', billDate: '2026-10-23', debtorName: '2990 HOME SDN BHD', description: "OPERATION CHARGES - SEP'26", accountCode: '599-0000', accountName: null, amountSen: 7_000 },
    { lineId: 'b2', billNo: 'HC-ODB-2610-001', billDate: '2026-10-23', debtorName: '2990 HOME SDN BHD', description: "LOGISTICS CHARGES - SEP'26", accountCode: '599-0000', accountName: null, amountSen: 4_000 },
    { lineId: 'b3', billNo: 'HC-ODB-2609-009', billDate: '2026-09-30', debtorName: 'SOME TENANT', description: "WAREHOUSE CHARGES - SEP'26", accountCode: '599-0000', accountName: null, amountSen: 5_000 },
    { lineId: 'b4', billNo: 'HC-ODB-2610-002', billDate: '2026-10-05', debtorName: '2990 HOME SDN BHD', description: "OPERATION CHARGES - OCT'26", accountCode: '599-0000', accountName: null, amountSen: 9_999 },
  ];
  const august = leg('900-X001', '2026-08-15', 99_000);
  const insurance = leg('900-X001', '2026-09-15', 12_000);
  const legs: Leg[] = [
    leg('900-R004', '2026-09-07', 18_000), leg('900-R005', '2026-09-07', 27_000), leg('900-R046', '2026-09-24', 800),
    leg('900-W007', '2026-09-09', 1_700),
    leg('900-S100', '2026-09-30', 9_000, "WAREHOUSE OPERATIONS SALARY - SEPT'26"),
    leg('900-S100', '2026-09-30', 3_000, "OPERATION STOREKEEPER PG SALARY - SEPT'26"),
    leg('900-S100', '2026-09-30', 5_000, "OPERATION HELPER SALARY - SEPT'26"),
    leg('900-S100', '2026-09-30', 8_000, "FINANCE - SALARY - SEP'26"),
    leg('900-P001', '2026-09-10', 300),
    august, insurance,
  ];
  const p = buildOperationPnl({ months: ['2026-09'], incomeBp: 700, logistics: new Map([['2026-09', sep]]), bills, legs, chart, payroll });
  const row = (key: Parameters<typeof opSum>[1]) => p.perMonth[0]!.rows[key];

  test('the DO value by region, KL carrying Singapore, and 7% of it as income', () => {
    expect(row('do_value')).toEqual({ PG: 200_000, KL: 600_000, EM: 200_000 });
    expect(row('do_income')).toEqual({ PG: 14_000, KL: 42_000, EM: 14_000 });
    expect(p.perMonth[0]!.dos).toEqual({ PG: 2, KL: 6, EM: 2 });
  });

  test('the recharges in the month they name; a transport recharge is not Operation\'s', () => {
    expect(row('income_2990')).toEqual({ PG: 0, KL: 7_000, EM: 0 });
    expect(row('income_warehouse')).toEqual({ PG: 0, KL: 5_000, EM: 0 });
    expect(row('income_other')).toEqual({ PG: 0, KL: 0, EM: 0 });
    expect(p.income.map((l) => l.lineId)).toEqual(['b3', 'b1']);
  });

  test('the warehouse billed back to the companies sharing it is Warehouse income in the month it names, in KL; other lines on that bill are not', () => {
    const back: BillLine[] = [
      { lineId: 'w1', billNo: 'HC-ODB-2611-006', billDate: '2026-11-23', debtorName: 'A SHARING COMPANY', description: "WAREHOUSE (BALAKONG) RENTAL - OCT'2026", accountCode: '570-0030', accountName: null, amountSen: 100_000 },
      { lineId: 'w2', billNo: 'HC-ODB-2611-006', billDate: '2026-11-23', debtorName: 'A SHARING COMPANY', description: "WAREHOUSE (BALAKONG) RENTAL (FIRST FLOOR) - OCT'2026", accountCode: '570-0030', accountName: null, amountSen: 10_000 },
      { lineId: 'w3', billNo: 'HC-ODB-2611-006', billDate: '2026-11-23', debtorName: 'A SHARING COMPANY', description: "HELPER WAGES - OCT'2026", accountCode: '599-0001', accountName: null, amountSen: 50_000 },
      { lineId: 'w4', billNo: 'HC-ODB-2611-007', billDate: '2026-11-23', debtorName: 'ANOTHER SHARING COMPANY', description: "STOREKEEPER MANAGEMENT - OCT'2026", accountCode: '599-0001', accountName: null, amountSen: 20_000 },
      { lineId: 'w5', billNo: 'HC-ODB-2611-007', billDate: '2026-11-23', debtorName: 'ANOTHER SHARING COMPANY', description: "IT SALARY - OCT'2026", accountCode: '599-0001', accountName: null, amountSen: 30_000 },
    ];
    const q = buildOperationPnl({ months: ['2026-10'], incomeBp: 700, logistics: new Map(), bills: back, legs: [], chart, payroll });
    expect(q.perMonth[0]!.rows.income_warehouse).toEqual({ PG: 0, KL: 180_000, EM: 0 });
    expect(q.income.map((l) => l.lineId)).toEqual(['w1', 'w2', 'w3', 'w4']);
  });

  test("(-) Logistic Expense is the Logistics P&L's own Transport Income", () => {
    expect(row('logistic_expense')).toEqual({ PG: -6_000, KL: -18_000, EM: -6_000 });
    expect(row('gross')).toEqual({ PG: 8_000, KL: 36_000, EM: 8_000 });
  });

  test('the warehouse rows: each account in its region; manpower by team line', () => {
    expect(row('rental')).toEqual({ PG: 18_000, KL: 27_000, EM: 800 });
    expect(row('utilities')).toEqual({ PG: 0, KL: 1_700, EM: 0 });
    expect(row('manpower_operation')).toEqual({ PG: 1_800, KL: 5_400, EM: 1_800 });
    expect(row('manpower_storekeeper')).toEqual({ PG: 3_000, KL: 0, EM: 0 });
    expect(p.manpower.map((l) => l.row)).toEqual(['manpower_operation', 'manpower_storekeeper']);
  });

  test('insurance in the month booked, never spread (owner 2026-12-03): August\'s bill is not September\'s', () => {
    expect(row('insurance')).toEqual({ PG: 0, KL: 12_000, EM: 0 });
    expect(p.lines.filter((l) => l.row === 'insurance').map((l) => [l.id, l.day, l.how])).toEqual([[`gl:${insurance.lineId}`, '2026-09-15', null]]);
  });

  test('every row but the results is its lines added up, month by month and region by region', () => {
    const results = new Set(['gross', 'total_expense', 'net', 'net_after']);
    for (const r of operationRows(700).filter((x) => !results.has(x.key))) {
      for (const region of ['PG', 'KL', 'EM'] as const) {
        const sum = p.lines.filter((l) => l.row === r.key && l.month === '2026-09').reduce((x, l) => x + l.cells[region], 0);
        expect(sum, `${r.key} ${region}`).toBe(row(r.key)[region]);
      }
    }
    expect(new Set(p.lines.map((l) => l.id)).size).toBe(p.lines.length);
  });

  test('a line says what it is: the ledger line, the bill, the fair, or the Logistics figure and how it was worked out', () => {
    const of = (rowKey: string) => p.lines.filter((l) => l.row === rowKey);
    expect(of('manpower_operation').map((l) => [l.text, l.cells, l.how])).toEqual([
      ["WAREHOUSE OPERATIONS SALARY - SEPT'26", { PG: 1_800, KL: 5_400, EM: 1_800 }, { kind: 'shared', wholeSen: 9_000 }],
    ]);
    expect(of('manpower_storekeeper')[0]!.how).toBeNull();
    expect(of('rental').map((l) => [l.accountCode, l.ref, l.cells])).toEqual([
      ['900-R004', expect.stringMatching(/^JE-/), { PG: 18_000, KL: 0, EM: 0 }],
      ['900-R005', expect.stringMatching(/^JE-/), { PG: 0, KL: 27_000, EM: 0 }],
      ['900-R046', expect.stringMatching(/^JE-/), { PG: 0, KL: 0, EM: 800 }],
    ]);
    expect(of('income_2990').map((l) => [l.ref, l.party, l.text])).toEqual([['HC-ODB-2610-001', '2990 HOME SDN BHD', "OPERATION CHARGES - SEP'26"]]);
    expect(of('do_value').map((l) => l.how)).toEqual([{ kind: 'dos', count: 2 }, { kind: 'dos', count: 6 }, { kind: 'dos', count: 2 }]);
    expect(of('do_income').find((l) => l.cells.KL !== 0)!.how).toEqual({ kind: 'rate', baseSen: 600_000, bp: 700 });
    expect(of('logistic_expense').find((l) => l.cells.KL !== 0)!.how).toEqual({ kind: 'transport', baseSen: 600_000 });
    expect(of('logistics_net').find((l) => l.cells.KL !== 0)!.how).toEqual({ kind: 'logistics', netSen: -700, fairIncomeSen: 2_000 });
    expect(of('sd_net').map((l) => [l.ref, l.text, l.party, l.cells, l.how])).toEqual([
      ['EV-PG-01', 'PENANG HOME FAIR', 'SPICE ARENA', { PG: 600, KL: 0, EM: 0 }, { kind: 'fair', incomeSen: 1_000, costSen: 400 }],
      ['EV-KL-01', 'KL HOME FAIR', 'MITEC', { PG: 0, KL: -600, EM: 0 }, { kind: 'fair', incomeSen: 2_000, costSen: 2_600 }],
    ]);
  });

  test('net, the Logistics and Setup/Dismantle results, and the net after both — a Total adds its regions', () => {
    const expense = { PG: 18_000 + 1_800 + 3_000, KL: 27_000 + 1_700 + 5_400 + 12_000, EM: 800 + 1_800 };
    expect(row('total_expense')).toEqual(expense);
    expect(row('net')).toEqual({ PG: 8_000 - expense.PG, KL: 36_000 - expense.KL, EM: 8_000 - expense.EM });
    expect(row('logistics_net')).toEqual({ PG: 3_000, KL: -1_000 + 300 - 2_000, EM: 500 });
    expect(row('sd_net')).toEqual({ PG: 600, KL: -600, EM: 0 });
    const after = row('net_after');
    expect(after.PG).toBe(row('net').PG + 3_000 + 600);
    expect(opSum(p, 'gross')).toBe(8_000 + 36_000 + 8_000);
    expect(opSum(p, 'net_after')).toBe(after.PG + after.KL + after.EM);
  });
});

describe('Operation: the job ads for warehouse posts', () => {
  test('a recruitment account\'s warehouse ad fills the sheet\'s job-ads row; its other ads are not Operation\'s', () => {
    const chart = new Map<string, DeptAccount>([['900-A004', acc('900-A004', 'ADVERTISEMENT - MANAGEMENT FEES', { department_row: 'hire' })]]);
    const p = buildOperationPnl({
      months: ['2026-10'], incomeBp: 700, logistics: new Map(), bills: [], chart, payroll: new Set(),
      legs: [leg('900-A004', '2026-10-20', 6_000, 'WAREHOUSE ASSISTANT - AUG26'), leg('900-A004', '2026-10-20', 2_500, 'ACCOUNT EXECUTIVE - AUG26')],
    });
    expect(p.perMonth[0]!.rows.recruitment).toEqual({ PG: 0, KL: 6_000, EM: 0 });
    expect(p.perMonth[0]!.rows.total_expense.KL).toBe(6_000);
  });
});

describe("G&A's own page: the HQ teams carved out of the payroll accounts, adding up to G&A's column", () => {
  const chart = new Map<string, DeptAccount>([
    ['900-S100', acc('900-S100', 'STAFF SALARIES & OVERTIME')],
    ['900-S200', acc('900-S200', "E'YER EPF")],
    ['900-D100', acc('900-D100', 'DIRECTOR REMUNERATION', { department_row: 'ga' })],
    ['900-P001', acc('900-P001', 'PRINTING & STATIONERY', { department_row: 'ga' })],
    ['900-R004', acc('900-R004', 'WAREHOUSE - (PENANG)', { department_row: 'op_rental_pg' })],
  ]);
  const payroll = new Set(['900-S100', '900-S200']);
  const expenses: LayoutItem[] = [
    { kind: 'category', id: 'pl:warehouse', label: 'Warehouse expense', children: [{ kind: 'account', code: '900-R004' }] },
    {
      kind: 'category', id: 'pl:general', label: 'Administrative expense', children: [
        { kind: 'category', id: 'pl:general:salary', label: 'Salary & related', children: [
          { kind: 'account', code: '900-D100' }, { kind: 'account', code: '900-S100' }, { kind: 'account', code: '900-S200' },
        ] },
        { kind: 'category', id: 'pl:general:office', label: 'Office & admin', children: [{ kind: 'account', code: '900-P001' }] },
      ],
    },
  ] as LayoutItem[];
  const gLegs = [
    leg('900-S100', '2026-09-30', 8_000, "FINANCE - SALARY - SEP'26"),
    leg('900-S200', '2026-09-30', 1_000, "FINANCE - EPF - SEP'26"),
    leg('900-S100', '2026-10-31', 6_000, "IT SALARY - OCT'26"),
    leg('900-S100', '2026-10-31', 1_500, "SHOWROOM SALARY - OCT'26"),
    leg('900-S100', '2026-10-31', 4_000, "OPERATION HELPER SALARY - OCT'26"),
    leg('900-S100', '2026-10-31', 2_000, "GROSS SALARY - OCT'26"),
    leg('900-D100', '2026-10-05', 20_000, "SALARY - SEP'26"),
    leg('900-P001', '2026-09-10', 500),
    leg('900-R004', '2026-09-07', 18_000),
    leg('900-P001', '2026-11-02', 999),
  ];
  const months = ['2026-09', '2026-10'];
  const split = splitFromLegs(months, gLegs, chart, payroll, HOUZS);
  const teams = gaTeams({ months, legs: gLegs, chart, payroll, plan: HOUZS, layout: expenses });
  const page = buildDeptView({ dept: 'ga', basis: 'actual', months, split, layout: { expenses }, companyId: 1, ...BOOKED, teams });
  const column = deptLines({ dept: 'ga', months, split, ...BOOKED });

  test("the HQ teams on the payroll account's place in the tree; the account keeps the rest of G&A's part", () => {
    expect(page.tree.expenses.map((n) => n.id)).toEqual(['pl:general']);
    const admin = page.tree.expenses[0]!;
    const salary = admin.children.find((n) => n.id === 'pl:general:salary')!;
    expect(salary.children.map((n) => [n.key, n.cells])).toEqual([
      ['900-D100', { '2026-10': 20_000 }], ['team:FINANCE', { '2026-09': 9_000 }], ['team:IT', { '2026-10': 6_000 }], ['900-S100', { '2026-10': 1_500 }],
    ]);
    expect(salary.cells).toEqual({ '2026-09': 9_000, '2026-10': 27_500 });
    expect(admin.amountSen).toBe(37_000);
    expect(teams.teams.map((t) => [t.team, t.lines.length])).toEqual([['FINANCE', 2], ['IT', 1]]);
  });

  test("the page adds up to G&A's column on All, month by month: the teams only move a figure inside an account", () => {
    const byMonth = (lines: ReadonlyArray<{ cells?: Record<string, number> }>, m: string) => lines.reduce((x, l) => x + (l.cells?.[m] ?? 0), 0);
    expect(page.perMonth.map((m) => m.expensesSen)).toEqual([9_500, 27_500]);
    for (const m of months) expect(byMonth(column.blocks.expenses.lines, m), m).toBe(page.perMonth.find((x) => x.month === m)!.expensesSen);
    expect(column.blocks.expenses.lines.map((l) => [l.code, l.cells])).toEqual([
      ['900-D100', { '2026-10': 20_000 }], ['900-P001', { '2026-09': 500 }], ['900-S100', { '2026-09': 8_000, '2026-10': 7_500 }], ['900-S200', { '2026-09': 1_000 }],
    ]);
  });
});

describe('one department: its column of the P&L, month by month (the Exhibition P&L)', () => {
  const split = (month: string, k: number) => ({
    month,
    blocks: {
      tradingIncome: [{ code: '500-0001', name: 'SALES OF BEDDING', cells: { exhibition: 100_000 * k, ga: 0, none: 0 } }],
      costOfSales: [{ code: '601-0001', name: 'PURCHASES OF BEDDING', cells: { exhibition: 60_000 * k } }],
      otherIncome: [{ code: '599-0000', name: 'ADDITIONAL INCOME', cells: { exhibition: 0, ga: 500 } }],
      expenses: [
        { code: '900-R032', name: 'RENTAL - EXHIBITION', cells: { exhibition: 20_000 * k } },
        { code: '900-S100', name: 'STAFF SALARIES & OVERTIME', cells: { exhibition: 1_000, ga: 8_000 } },
        { code: '900-P001', name: 'PRINTING & STATIONERY', cells: { ga: 300 } },
      ],
      taxation: [],
    },
  });
  const layout = {
    expenses: [
      { kind: 'category', id: 'pl:exh', label: 'Exhibition & roadshow expense', children: [{ kind: 'account', code: '900-R032' }] },
      { kind: 'category', id: 'pl:general:salary', label: 'Salary & related', children: [{ kind: 'account', code: '900-S100' }] },
    ],
  } as unknown as Record<string, LayoutItem[]>;
  const v = buildDeptView({
    dept: 'exhibition', basis: 'actual', months: ['2026-09', '2026-10'], split: [split('2026-09', 1), split('2026-10', 2)], layout, companyId: 1, ...BOOKED,
  });

  test('sales less cost of sales less its expenses, each month', () => {
    expect(v.basis).toBe('actual');
    expect(v.orders).toBeNull();
    expect(v.between).toEqual([]);
    expect(v.perMonth).toEqual([
      { month: '2026-09', salesSen: 100_000, costOfSalesSen: 60_000, grossSen: 40_000, otherIncomeSen: 0, expensesSen: 21_000, taxationSen: 0, betweenSen: 0, baseSen: null, netSen: 19_000 },
      { month: '2026-10', salesSen: 200_000, costOfSalesSen: 120_000, grossSen: 80_000, otherIncomeSen: 0, expensesSen: 41_000, taxationSen: 0, betweenSen: 0, baseSen: null, netSen: 39_000 },
    ]);
  });

  test("only the department's own lines, on the P&L's tree, each with its figure per month", () => {
    expect(v.tree.expenses.map((n) => n.id)).toEqual(['pl:exh', 'pl:general:salary']);
    expect(v.tree.expenses[0]!.cells).toEqual({ '2026-09': 20_000, '2026-10': 40_000 });
    expect(v.tree.expenses[1]!.children[0]!.cells).toEqual({ '2026-09': 1_000, '2026-10': 1_000 });
    expect(v.tree.otherIncome).toEqual([]);
  });
});

describe('the Exhibition on its orders (owner 2026-11-25): the Performance P&L\'s sales and cost, its own expenses and the commission bills', () => {
  const split = (month: string, k: number, release: number) => ({
    month,
    blocks: {
      tradingIncome: [{ code: '500-0001', name: 'SALES OF BEDDING', cells: { exhibition: 999_999 } }],
      costOfSales: [{ code: '601-0001', name: 'PURCHASES OF BEDDING', cells: { exhibition: 888_888 } }],
      otherIncome: [],
      expenses: [
        { code: '900-R032', name: 'RENTAL - EXHIBITION', cells: { exhibition: 20_000 * k } },
        ...(release ? [{ code: '900-C003', name: 'COMMISSION ( EVENT )', cells: { exhibition: release } }] : []),
      ],
      taxation: [],
    },
  });
  const month = (m: string, k: number, commission: OrdersMonthIn['commission']): OrdersMonthIn => ({
    month: m,
    groups: [
      { key: 'bedframe', label: 'Bedframe', salesSen: 70_000 * k, cogsSen: 30_000 * k },
      { key: 'mattress', label: 'Mattress', salesSen: 50_000 * k, cogsSen: 20_000 * k },
      { key: 'sofa', label: 'Sofa', salesSen: 0, cogsSen: 0 },
      { key: 'service', label: 'Service / transport income', salesSen: 5_000, cogsSen: 0 },
    ],
    orders: { counted: 3 * k, notDelivered: k },
    commission,
  });
  const layout = {
    expenses: [
      { kind: 'category', id: 'pl:exh', label: 'Exhibition & roadshow expense', children: [{ kind: 'account', code: '900-R032' }] },
      { kind: 'category', id: 'pl:general:commission', label: 'Commission', children: [{ kind: 'account', code: '900-C003' }] },
    ],
  } as unknown as Record<string, LayoutItem[]>;
  const label = '900-C003 COMMISSION ( EVENT ) — the commission bills for Sep 2026, Oct 2026, in place of the monthly release';
  const months = [month('2026-09', 1, { billSen: 15_000, releaseSen: 0, estimateSen: 0, standInSen: 0 }), month('2026-10', 2, { billSen: 18_000, releaseSen: 9_000, estimateSen: 0, standInSen: 0 })];
  const v = buildDeptView({
    dept: 'exhibition', basis: 'performance', months: ['2026-09', '2026-10'], split: [split('2026-09', 1, 0), split('2026-10', 2, 9_000)], layout, companyId: 1,
    ...BOOKED, orders: { months, commission: { code: '900-C003', name: 'COMMISSION ( EVENT )', label } },
  });

  test("sales and cost of sales are the orders' product groups, never the books'; a group with nothing is left out", () => {
    expect(v.basis).toBe('performance');
    expect(v.tree.tradingIncome.map((n) => [n.key, n.label, n.cells])).toEqual([
      ['order:bedframe', 'Bedframe', { '2026-09': 70_000, '2026-10': 140_000 }],
      ['order:mattress', 'Mattress', { '2026-09': 50_000, '2026-10': 100_000 }],
      ['order:service', 'Service / transport income', { '2026-09': 5_000, '2026-10': 5_000 }],
    ]);
    expect(v.tree.costOfSales.map((n) => [n.key, n.cells])).toEqual([
      ['order:bedframe', { '2026-09': 30_000, '2026-10': 60_000 }],
      ['order:mattress', { '2026-09': 20_000, '2026-10': 40_000 }],
    ]);
    expect(v.orders).toEqual({ counted: 9, notDelivered: 3 });
  });

  test('the commission account reads each month\'s bills in place of the release; every other expense as booked', () => {
    const commission = v.tree.expenses.find((n) => n.id === 'pl:general:commission')!.children[0]!;
    expect(commission.cells).toEqual({ '2026-09': 15_000, '2026-10': 18_000 });
    expect(commission.label).toBe(label);
    expect(v.perMonth).toEqual([
      { month: '2026-09', salesSen: 125_000, costOfSalesSen: 50_000, grossSen: 75_000, otherIncomeSen: 0, expensesSen: 35_000, taxationSen: 0, betweenSen: 0, baseSen: null, netSen: 40_000 },
      { month: '2026-10', salesSen: 245_000, costOfSalesSen: 100_000, grossSen: 145_000, otherIncomeSen: 0, expensesSen: 58_000, taxationSen: 0, betweenSen: 0, baseSen: null, netSen: 87_000 },
    ]);
  });

  test('a commission account that counts in another department is left as booked', () => {
    const w = buildDeptView({
      dept: 'exhibition', basis: 'performance', months: ['2026-10'], split: [split('2026-10', 2, 9_000)], layout, companyId: 1,
      ...BOOKED, orders: { months: [month('2026-10', 2, null)], commission: null },
    });
    expect(w.perMonth[0]!.expensesSen).toBe(40_000 + 9_000);
  });
});

describe('the selling department pays the others (owner 2026-11-25: G&A 5%, Operation 7%, Setup & dismantle 1%)', () => {
  /* Made-up: September's sales 100,000 of which service 4,000; the fair transport 900-T031 booked 1,500 and the
     terminal charges 900-T009 booked 700; the booth setup 900-B003 stays as booked (「不是replace booth setup」). */
  const split = [{
    month: '2026-09',
    blocks: {
      tradingIncome: [
        { code: '500-0001', name: 'SALES OF BEDDING', cells: { exhibition: 96_000 } },
        { code: '503-0000', name: 'SERVICE INCOME', cells: { exhibition: 4_000 } },
      ],
      costOfSales: [{ code: '601-0001', name: 'PURCHASES OF BEDDING', cells: { exhibition: 50_000 } }],
      otherIncome: [],
      expenses: [
        { code: '900-B003', name: 'BOOTH SET UP', cells: { exhibition: 3_000 } },
        { code: '900-T009', name: 'TERMINAL INTEREST CHARGES', cells: { exhibition: 700 } },
        { code: '900-T031', name: 'TRANSPORT FAIR (KL)', cells: { exhibition: 1_500 } },
      ],
      taxation: [],
    },
  }];
  const layout = {
    expenses: [
      { kind: 'category', id: 'pl:exh', label: 'Exhibition & roadshow expense', children: [{ kind: 'account', code: '900-B003' }, { kind: 'account', code: '900-T031' }] },
      { kind: 'category', id: 'pl:bank', label: 'Bank charges', children: [{ kind: 'account', code: '900-T009' }] },
    ],
  } as unknown as Record<string, LayoutItem[]>;
  const rates = { gaBp: 500, operationBp: 700, logisticsBp: 300, setupDismantleBp: 100, merchandiseBp: 200 };
  const payees = { ga: true, operation: true, logistics: true, setupDismantle: true };
  const base = bookedSalesExService(split, new Set(['503-0000']), (l) => l.cells.exhibition ?? 0);
  const charges = (basis: 'actual' | 'performance') => chargesOf({ months: ['2026-09'], base, rates, payees, basis, opexBp: new Map() });
  const view = (basis: 'actual' | 'performance', dept: DeptColumn = 'exhibition') => buildDeptView({
    dept, basis, months: ['2026-09'], split, layout, companyId: 1, ...BOOKED, base,
    moved: new Set(['900-T030', '900-T031']),
    merchandise: basis === 'performance' && dept === 'exhibition' ? { codes: new Set(['900-T009']), bp: 200, months: charges(basis) } : null,
    between: betweenRows({ charges: charges(basis), rates, selling: 'exhibition', trips: null }),
  });

  test("the base is the selling department's sales less the service group's", () => {
    expect([...base]).toEqual([['2026-09', 96_000]]);
  });

  test('Actual: the fair transport leaves, every other expense as booked, the three charges paid as rows of their own', () => {
    const v = view('actual');
    expect(v.tree.expenses.flatMap((n) => n.children.map((x) => [x.code, x.cells]))).toEqual([
      ['900-B003', { '2026-09': 3_000 }], ['900-T009', { '2026-09': 700 }],
    ]);
    expect(v.between.map((n) => [n.id, n.cells])).toEqual([
      ['charge:ga', { '2026-09': -4_800 }], ['charge:operation', { '2026-09': -6_720 }], ['charge:setupDismantle', { '2026-09': -960 }],
    ]);
    expect(v.perMonth[0]).toMatchObject({ salesSen: 100_000, expensesSen: 3_700, betweenSen: -12_480, baseSen: 96_000, netSen: 100_000 - 50_000 - 3_700 - 12_480 });
  });

  test('Performance: merchandise at 2% stands where the terminal charges stood, named with what was booked', () => {
    const v = view('performance');
    const merch = v.tree.expenses.find((n) => n.id === 'pl:bank')!.children[0]!;
    expect([merch.code, merch.cells]).toEqual(['900-T009', { '2026-09': 1_920 }]);
    expect(merch.label).toBe('Merchandise — 2% of sales excluding service, in place of 900-T009 TERMINAL INTEREST CHARGES (RM 7.00 booked)');
    expect(v.perMonth[0]).toMatchObject({ expensesSen: 3_000 + 1_920, betweenSen: -12_480 });
  });

  test("Setup & dismantle: the fair transport as booked against the 1% it is paid; G&A and Operation are paid theirs", () => {
    const sd = view('actual', 'setupDismantle');
    expect(flat(sd.tree.expenses).filter((n) => n.kind === 'account').map((n) => [n.code, n.cells])).toEqual([['900-T031', { '2026-09': 1_500 }]]);
    expect(sd.between.map((n) => [n.id, n.cells])).toEqual([['charge:setupDismantle', { '2026-09': 960 }]]);
    expect(sd.perMonth[0]).toMatchObject({ expensesSen: 1_500, betweenSen: 960, netSen: 960 - 1_500 });
    expect(view('actual', 'ga').perMonth[0]).toMatchObject({ expensesSen: 0, betweenSen: 4_800, netSen: 4_800 });
    expect(view('actual', 'operation').between.map((n) => [n.id, n.cells])).toEqual([
      ['charge:operation', { '2026-09': 6_720 }], ['charge:logistics', { '2026-09': -2_880 }],
    ]);
  });

  test('a company paying G&A only (2990) carries one charge, nothing moved, no merchandise', () => {
    const only = chargesOf({ months: ['2026-09'], base, rates, payees: { ga: true, operation: false, logistics: false, setupDismantle: false }, basis: 'actual', opexBp: new Map() });
    const v = buildDeptView({
      dept: 'exhibition', basis: 'actual', months: ['2026-09'], split, layout, companyId: 1, ...BOOKED,
      between: betweenRows({ charges: only, rates, selling: 'exhibition', trips: null }),
    });
    expect(v.between.map((n) => n.id)).toEqual(['charge:ga']);
    expect(v.perMonth[0]).toMatchObject({ expensesSen: 5_200, betweenSen: -4_800 });
  });
});

describe("All (owner 2026-12-03): the Overall P&L's rows, a column per department; the Total is the Overall P&L", () => {
  const months = ['2026-09', '2026-10'];
  const sep: DeptMonthSplit = {
    month: '2026-09',
    blocks: {
      tradingIncome: [
        { code: '500-0001', name: 'SALES OF BEDDING', cells: { exhibition: 100_000 } },
        { code: '503-0000', name: 'SERVICE INCOME', cells: { exhibition: 4_000 } },
      ],
      costOfSales: [
        { code: '601-0001', name: 'PURCHASES OF BEDDING', cells: { exhibition: 50_000 } },
        { code: '610-0001', name: 'OPENING STOCK', cells: { exhibition: 30_000 } },
        { code: '620-0001', name: 'CLOSING STOCK', cells: { exhibition: -35_000 } },
      ],
      otherIncome: [{ code: '599-0000', name: 'ADDITIONAL INCOME', cells: { operation: 1_000, logistics: 600, ga: -100 } }],
      expenses: [
        { code: '900-S100', name: 'STAFF SALARIES & OVERTIME', cells: { exhibition: 500, operation: 4_000, logistics: 2_000, ga: 3_000, none: 0 } },
        { code: '900-T031', name: 'TRANSPORT FAIR (KL)', cells: { exhibition: 1_500 } },
        { code: '900-U014', name: 'UPKEEP OF LORI', cells: { none: 300 } },
      ],
      taxation: [{ code: '950-0001', name: 'TAX', cells: { ga: 2_000 } }],
    },
  };
  const oct: DeptMonthSplit = {
    month: '2026-10',
    blocks: {
      tradingIncome: [{ code: '500-0001', name: 'SALES OF BEDDING', cells: { exhibition: 80_000 } }],
      costOfSales: [
        { code: '601-0001', name: 'PURCHASES OF BEDDING', cells: { exhibition: 40_000 } },
        { code: '610-0001', name: 'OPENING STOCK', cells: { exhibition: 35_000 } },
        { code: '620-0001', name: 'CLOSING STOCK', cells: { exhibition: -20_000 } },
      ],
      otherIncome: [],
      expenses: [
        { code: '900-S100', name: 'STAFF SALARIES & OVERTIME', cells: { exhibition: 500, operation: 4_000, logistics: 2_000, ga: 3_500 }, est: { exhibition: 500, ga: 3_500 } },
        { code: '900-R005', name: 'WAREHOUSE - (BELAKONG)', cells: { operation: 27_000 } },
      ],
      taxation: [],
    },
  };
  const overall: Record<PnlBlock, Record<string, number>> = {
    tradingIncome: { '500-0001': 180_000, '503-0000': 4_000 },
    costOfSales: { '601-0001': 90_000, '610-0001': 30_000, '620-0001': -20_000 },
    otherIncome: { '599-0000': 1_500 },
    expenses: { '900-S100': 19_500, '900-T031': 1_500, '900-U014': 300, '900-R005': 27_000 },
    taxation: { '950-0001': 2_000 },
  };
  const stock = {
    codes: new Set(['610-0001', '620-0001']),
    lines: [{ code: '610-0001', name: 'OPENING STOCK', cells: { exhibition: 30_000 } }, { code: '620-0001', name: 'CLOSING STOCK', cells: { exhibition: -20_000 } }],
  };
  const layout = {
    expenses: [
      { kind: 'category', id: 'pl:general:salary', label: 'Salary & related', children: [{ kind: 'account', code: '900-S100' }] },
      { kind: 'category', id: 'pl:exh', label: 'Exhibition & roadshow expense', children: [{ kind: 'account', code: '900-T031' }] },
      { kind: 'category', id: 'pl:warehouse', label: 'Warehouse expense', children: [{ kind: 'account', code: '900-R005' }] },
    ],
  } as unknown as Record<string, LayoutItem[]>;
  const rates = { gaBp: 500, operationBp: 700, logisticsBp: 300, setupDismantleBp: 100, merchandiseBp: 200 };
  const charges = chargesOf({ months, base: bookedSalesExService([sep, oct], new Set(['503-0000']), (l) => l.cells.exhibition ?? 0), rates, payees: { ga: true, operation: true, logistics: true, setupDismantle: true }, basis: 'actual', opexBp: new Map() });
  const between = betweenRows({ charges, rates, selling: 'exhibition', trips: new Map([['2026-09', 250]]) });
  const moved = new Set(['900-T031']);
  const input = (dept: DeptColumn): DeptLinesInput => ({ dept, months, split: [sep, oct], moved, orders: null, merchandise: null, between, rebates: null, booth: null, opex: null, teams: null });
  const columns: DeptColumn[] = [...planColumns(HOUZS.departments, true), 'none'];
  const all: AllView = buildAllView({ columns, figures: [], lines: new Map(columns.map((k) => [k, deptLines(input(k))] as const)), between, stock, moved, layout, companyId: 1 });
  const accounts = (block: PnlBlock) => flat(all.blocks[block]).filter((n) => n.kind === 'account');

  test('the Total is the Overall P&L, account by account, the opening and closing stock the range\'s', () => {
    for (const { block } of PNL_BLOCKS) {
      expect(Object.fromEntries(accounts(block).map((n) => [n.code, n.cells?.[ALL_TOTAL] ?? 0])), block).toEqual(overall[block]);
    }
    expect(all.totals[ALL_TOTAL]).toEqual({
      tradingIncomeSen: 184_000, costOfSalesSen: 100_000, grossProfitSen: 84_000, otherIncomeSen: 1_500, expensesSen: 48_300,
      betweenSen: 0, profitBeforeTaxSen: 37_200, taxationSen: 2_000, netProfitSen: 35_200,
    });
  });

  test("each account on the P&L's tree with every column's part; the fair transport Setup & dismantle's; nothing in no column", () => {
    const at = (code: string) => accounts('expenses').find((n) => n.code === code)!;
    expect(all.blocks.expenses.map((n) => n.id)).toEqual(['pl:general:salary', 'pl:exh', 'pl:warehouse', 'unassigned']);
    expect(at('900-S100').cells).toEqual({ exhibition: 1_000, operation: 8_000, logistics: 4_000, ga: 6_500, [ALL_TOTAL]: 19_500 });
    expect(at('900-T031').cells).toEqual({ setupDismantle: 1_500, [ALL_TOTAL]: 1_500 });
    expect(at('900-U014').cells).toEqual({ none: 300, [ALL_TOTAL]: 300 });
    expect(accounts('otherIncome')[0]!.cells).toEqual({ operation: 1_000, logistics: 600, ga: -100, [ALL_TOTAL]: 1_500 });
    for (const k of ['tradingIncomeSen', 'costOfSalesSen', 'otherIncomeSen', 'expensesSen', 'taxationSen', 'netProfitSen'] as const) {
      expect(columns.reduce((x, c) => x + all.totals[c]![k], 0), k).toBe(all.totals[ALL_TOTAL]![k]);
    }
  });

  test('the charges between departments are rows of their own: - in the department paying, + in the one paid, even in the Total', () => {
    expect(all.between.map((n) => [n.id, n.cells])).toEqual([
      ['charge:ga', { exhibition: -9_000, ga: 9_000 }],
      ['charge:operation', { exhibition: -12_600, operation: 12_600 }],
      ['charge:logistics', { operation: -5_400, logistics: 5_400 }],
      ['charge:setupDismantle', { exhibition: -1_800, setupDismantle: 1_800 }],
      ['charge:trips', { logistics: 250, setupDismantle: -250 }],
    ]);
    expect(all.totals[ALL_TOTAL]!.betweenSen).toBe(0);
    expect(all.totals.exhibition).toMatchObject({ expensesSen: 1_000, betweenSen: -23_400, netProfitSen: 184_000 - 100_000 - 1_000 - 23_400 });
  });

  test("each department's own page shows the same profit as its column, though it reads each month's own stock", () => {
    for (const col of columns) {
      const page = buildDeptView({ ...input(col), basis: 'actual', layout, companyId: 1, base: null });
      expect(page.perMonth.reduce((x, m) => x + m.netSen, 0), col).toBe(all.totals[col]!.netProfitSen);
      expect(page.perMonth.reduce((x, m) => x + m.costOfSalesSen, 0), col).toBe(all.totals[col]!.costOfSalesSen);
    }
    const page = buildDeptView({ ...input('exhibition'), basis: 'actual', layout, companyId: 1, base: null });
    expect(flat(page.tree.costOfSales).find((n) => n.code === '610-0001')!.cells).toEqual({ '2026-09': 30_000, '2026-10': 35_000 });
  });

  test('what is estimated, per column and in the Total', () => {
    expect(all.estimated).toEqual({
      exhibition: { '900-S100': { '2026-10': 500 } }, ga: { '900-S100': { '2026-10': 3_500 } }, [ALL_TOTAL]: { '900-S100': { '2026-10': 4_000 } },
    });
  });

  test("on orders the selling department's sales and cost are its product groups; the Total adds the columns", () => {
    const month = (m: string, k: number): OrdersMonthIn => ({
      month: m, groups: [{ key: 'bedframe', label: 'Bedframe', salesSen: 70_000 * k, cogsSen: 30_000 * k }], orders: { counted: k, notDelivered: 0 }, commission: null,
    });
    const onOrders = (dept: DeptColumn): DeptLinesInput => ({ ...input(dept), orders: dept === 'exhibition' ? { months: [month('2026-09', 1), month('2026-10', 2)], commission: null } : null });
    const perf = buildAllView({ columns, figures: [], lines: new Map(columns.map((k) => [k, deptLines(onOrders(k))] as const)), between, stock: null, moved, layout, companyId: 1 });
    expect(perf.blocks.tradingIncome.map((n) => [n.id, n.cells])).toEqual([['order:bedframe', { exhibition: 210_000, [ALL_TOTAL]: 210_000 }]]);
    expect(perf.totals[ALL_TOTAL]).toMatchObject({ tradingIncomeSen: 210_000, costOfSalesSen: 90_000, betweenSen: 0 });
  });

  test('an expense account no department claims is named, its months added up', () => {
    const blocks = (none: number) => ({
      tradingIncome: [], costOfSales: [], otherIncome: [], taxation: [],
      expenses: [{ code: '900-U014', name: 'UPKEEP OF LORI', cells: { ga: 0, none } }, { code: '900-P001', name: 'PRINTING', cells: { ga: 300, none: 0 } }],
    });
    expect(unassignedOf([{ month: '2026-09', blocks: blocks(200) }, { month: '2026-10', blocks: blocks(300) }]))
      .toEqual([{ code: '900-U014', name: 'UPKEEP OF LORI', amountSen: 500 }]);
  });
});

describe("the estimates: a monthly cost not recorded yet at last month's amount (owner 2026-12-02, PR #6196)", () => {
  const copy = (accountCode: string, day: string, debitSen: number, notes: string | null, of: string): Leg =>
    ({ ...leg(accountCode, day, debitSen, notes), lineId: `est:${day.slice(0, 7)}:${of}` });
  const staff = acc('900-S100', 'STAFF SALARIES & OVERTIME');
  const chart = new Map<string, DeptAccount>([
    ['900-S100', staff],
    ['900-B003', acc('900-B003', 'BOOTH SET UP', { department_row: 'exhibition' })],
    ['900-D100', acc('900-D100', 'DIRECTOR REMUNERATION', { department_row: 'ga' })],
    ['900-P001', acc('900-P001', 'PRINTING & STATIONERY', { department_row: 'ga' })],
    ['900-R005', acc('900-R005', 'WAREHOUSE - (BELAKONG)', { department_row: 'op_rental_kl' })],
    ['900-X001', acc('900-X001', 'INSURANCE WAREHOUSE', { department_row: 'op_insurance_kl' })],
  ]);
  const payroll = new Set(['900-S100']);

  test('an estimate splits as its line does: a payroll account by the team lines it copies, any other whole to its department', () => {
    const copies = [
      copy('900-S100', '2026-11-30', 3_000, 'FINANCE - SALARY - OCT2026', 'p1'),
      copy('900-S100', '2026-11-30', 4_000, "WAREHOUSE OPERATIONS SALARY - OCT'26", 'p2'),
      copy('900-S100', '2026-11-30', 2_000, "OPERATION HELPER SALARY - OCT'26", 'p3'),
      copy('900-S100', '2026-11-30', 500, "GROSS SALARY - OCT'26", 'p4'),
    ];
    const cells = splitEstimates({
      estimates: [{ code: '900-S100', sen: 9_500 }, { code: '900-B003', sen: 9_000 }],
      chart, payroll, mixed: payroll, legsOf: new Map([['900-S100', copies]]), plan: HOUZS, place: null,
    });
    expect(cells.get('900-S100')?.cells).toEqual({ exhibition: 500, operation: 4_000, logistics: 2_000, ga: 3_000, none: 0 });
    expect(cells.get('900-B003')?.cells).toEqual({ exhibition: 9_000, operation: 0, logistics: 0, ga: 0, none: 0 });
    expect(splitEstimates({ estimates: [{ code: '900-S100', sen: 9_500 }], chart, payroll, mixed: payroll, legsOf: new Map([['900-S100', copies]]), plan: SHOP, place: null }).get('900-S100')?.cells)
      .toEqual({ showroom: 6_500, ga: 3_000, none: 0 });
  });

  const novSplit: DeptMonthSplit[] = [{
    month: '2026-11',
    blocks: {
      tradingIncome: [], costOfSales: [], otherIncome: [], taxation: [],
      expenses: [
        { code: '900-B003', name: 'BOOTH SET UP', cells: { exhibition: 9_000 }, est: { exhibition: 9_000 } },
        { code: '900-C003', name: 'COMMISSION ( EVENT )', cells: { exhibition: 6_000 }, est: { exhibition: 6_000 } },
        { code: '900-R032', name: 'RENTAL - EXHIBITION', cells: { exhibition: 2_000 } },
        { code: '900-S100', name: 'STAFF SALARIES & OVERTIME', cells: { exhibition: 700, ga: 3_000 }, est: { exhibition: 500, ga: 3_000 } },
        { code: '900-T009', name: 'TERMINAL INTEREST CHARGES', cells: { exhibition: 1_000 }, est: { exhibition: 800 } },
        { code: '900-T031', name: 'TRANSPORT FAIR (KL)', cells: { exhibition: 1_500 }, est: { exhibition: 1_500 } },
      ],
    },
  }];

  test("one department names the part of each figure that is an estimate, by month; the fair transport's is Setup & dismantle's", () => {
    const v = buildDeptView({ dept: 'exhibition', basis: 'actual', months: ['2026-11'], split: novSplit, layout: {}, companyId: 1, ...BOOKED });
    expect(v.estimated).toEqual({
      '900-B003': { '2026-11': 9_000 }, '900-C003': { '2026-11': 6_000 }, '900-S100': { '2026-11': 500 }, '900-T009': { '2026-11': 800 }, '900-T031': { '2026-11': 1_500 },
    });
    expect(v.perMonth[0]!.expensesSen).toBe(9_000 + 6_000 + 2_000 + 700 + 1_000 + 1_500);
    expect(estimatedSum(v.estimated)).toBe(17_800);
    const sd = buildDeptView({ dept: 'setupDismantle', basis: 'actual', months: ['2026-11'], split: novSplit, layout: {}, companyId: 1, ...BOOKED, moved: new Set(['900-T031']) });
    expect(sd.estimated).toEqual({ '900-T031': { '2026-11': 1_500 } });
    expect(v.tree.expenses.length).toBeGreaterThan(0);
  });

  test("on orders: merchandise names only what was booked, and the estimated release goes with the release, the month's bill in its place", () => {
    const rates = { gaBp: 500, operationBp: 700, logisticsBp: 300, setupDismantleBp: 100, merchandiseBp: 200 };
    const charges = chargesOf({ months: ['2026-11'], base: new Map([['2026-11', 100_000]]), rates, payees: { ga: true, operation: false, logistics: false, setupDismantle: true }, basis: 'performance', opexBp: new Map() });
    const month: OrdersMonthIn = { month: '2026-11', groups: [], orders: { counted: 0, notDelivered: 0 }, commission: { billSen: 7_000, releaseSen: 0, estimateSen: 6_000, standInSen: 0 } };
    const v = buildDeptView({
      dept: 'exhibition', basis: 'performance', months: ['2026-11'], split: novSplit, layout: {}, companyId: 1, ...BOOKED,
      moved: new Set(['900-T031']), merchandise: { codes: new Set(['900-T009']), bp: 200, months: charges },
      between: betweenRows({ charges, rates, selling: 'exhibition', trips: null }),
      orders: { months: [month], commission: { code: '900-C003', name: 'COMMISSION ( EVENT )', label: 'the bills' } },
    });
    const node = (code: string) => flat(v.tree.expenses).find((n) => n.kind === 'account' && n.code === code);
    expect(node('900-C003')!.cells).toEqual({ '2026-11': 7_000 });
    expect(node('900-T009')!.label).toBe('Merchandise — 2% of sales excluding service, in place of 900-T009 TERMINAL INTEREST CHARGES (RM 2.00 booked)');
    expect(v.estimated).toEqual({ '900-B003': { '2026-11': 9_000 }, '900-S100': { '2026-11': 500 } });
  });

  test("on orders, a month no commission bill is keyed for yet (owner 2026-12-08: 「commission还是空的」): its orders' Event Commission stands in for the bill, an estimate", () => {
    const month: OrdersMonthIn = { month: '2026-11', groups: [], orders: { counted: 0, notDelivered: 0 }, commission: { billSen: 0, releaseSen: 0, estimateSen: 6_000, standInSen: 9_500 } };
    const v = buildDeptView({
      dept: 'exhibition', basis: 'performance', months: ['2026-11'], split: novSplit, layout: {}, companyId: 1, ...BOOKED,
      orders: { months: [month], commission: { code: '900-C003', name: 'COMMISSION ( EVENT )', label: 'the bills' } },
    });
    expect(flat(v.tree.expenses).find((n) => n.kind === 'account' && n.code === '900-C003')!.cells).toEqual({ '2026-11': 9_500 });
    expect(v.estimated['900-C003']).toEqual({ '2026-11': 9_500 });
  });

  test("G&A counts the copies on its teams and accounts and names them; the team lines it lists are the ledger's only", () => {
    const legs = [
      leg('900-S100', '2026-10-31', 3_000, 'FINANCE - SALARY - OCT2026'),
      copy('900-S100', '2026-11-30', 3_000, 'FINANCE - SALARY - OCT2026', 'f1'),
      copy('900-S100', '2026-12-31', 3_000, 'FINANCE - SALARY - OCT2026', 'f1'),
      copy('900-D100', '2026-11-15', 2_000, null, 'd1'),
      leg('900-P001', '2026-11-20', 100),
    ];
    const months = ['2026-11', '2026-12'];
    const teams = gaTeams({ months, legs, chart, payroll, plan: HOUZS, layout: [] });
    const g = buildDeptView({ dept: 'ga', basis: 'actual', months, split: splitFromLegs(months, legs, chart, payroll, HOUZS), layout: {}, companyId: 1, ...BOOKED, teams });
    expect(g.perMonth.map((m) => m.expensesSen)).toEqual([5_100, 3_000]);
    expect(g.estimated).toEqual({ 'team:FINANCE': { '2026-11': 3_000, '2026-12': 3_000 }, '900-D100': { '2026-11': 2_000 } });
    expect(teams.teams).toEqual([]);
  });

  test("Operation: the copies fill the rows, one estimate line per row, month and account; the lists of ledger lines leave them out", () => {
    const nov: LogisticsMonthIn = { doValue: { KL: 3_000, PG: 1_000 }, doCount: { KL: 3, PG: 1 }, transportIncome: {}, fairIncome: {}, net: {}, fairs: [] };
    const insurance = copy('900-X001', '2026-11-15', 1_200, 'POLICY', 'x1');
    const p = buildOperationPnl({
      months: ['2026-11'], incomeBp: 700, logistics: new Map([['2026-11', nov]]), bills: [], chart, payroll,
      legs: [
        copy('900-S100', '2026-11-30', 4_000, "WAREHOUSE OPERATIONS SALARY - OCT'26", 'w1'),
        copy('900-S100', '2026-11-30', 2_000, "WAREHOUSE OPERATIONS SALARY - OCT'26", 'w2'),
        copy('900-R005', '2026-11-07', 27_000, null, 'r1'),
        insurance,
      ],
    });
    const rows = p.perMonth[0]!.rows;
    expect(rows.manpower_operation).toEqual({ PG: 1_500, KL: 4_500, EM: 0 });
    expect(rows.rental).toEqual({ PG: 0, KL: 27_000, EM: 0 });
    expect(rows.insurance).toEqual({ PG: 0, KL: 1_200, EM: 0 });
    expect(p.lines.filter((l) => l.src === 'estimate').map((l) => [l.id, l.row, l.day, l.text, l.cells])).toEqual([
      ['est:manpower_operation:2026-11:900-S100', 'manpower_operation', null, null, { PG: 1_500, KL: 4_500, EM: 0 }],
      ['est:rental:2026-11:900-R005', 'rental', null, null, { PG: 0, KL: 27_000, EM: 0 }],
      ['est:insurance:2026-11:900-X001', 'insurance', null, null, { PG: 0, KL: 1_200, EM: 0 }],
    ]);
    expect(p.lines.filter((l) => l.src !== 'estimate').every((l) => l.src === 'figure')).toBe(true);
    expect(p.manpower).toEqual([]);
    expect(opEstimated(p)).toEqual({ rental: { '2026-11': 27_000 }, insurance: { '2026-11': 1_200 }, manpower_operation: { '2026-11': 6_000 } });
  });
});

describe('income billed for setup and dismantle (owner 2026-12-08: 「放 Setup & dismantle」)', () => {
  const chart = new Map([['590-0000', acc('590-0000', 'TRANSPORT INCOME', { account_type: 'INCOME' })]]);
  const legsOf = new Map([['590-0000', [leg('590-0000', '2026-11-30', 0, "fair setup & dismantle nov'2026", 12_000), leg('590-0000', '2026-11-20', 0, 'SUNDRY INCOME', 500)]]]);
  const splitOf = (plan: DepartmentPlan): DeptMonthSplit[] => [{
    month: '2026-11',
    blocks: splitPnlLines({
      lines: { tradingIncome: [], costOfSales: [], otherIncome: [{ code: '590-0000', name: 'TRANSPORT INCOME', amountSen: 12_500 }], expenses: [], taxation: [] },
      chart, payroll: new Set(), mixed: new Set(), legsOf, plan, place: null, trade: false,
    }),
  }];
  const input = (dept: DeptColumn, moved: ReadonlySet<string>): DeptLinesInput =>
    ({ dept, months: ['2026-11'], split: splitOf(HOUZS), moved, orders: null, merchandise: null, between: [], rebates: null, booth: null, opex: null, teams: null });
  const allOf = (branch: boolean): AllView => {
    const moved = new Set(branch ? ['900-T031'] : []);
    const columns: DeptColumn[] = [...planColumns(HOUZS.departments, branch), 'none'];
    return buildAllView({ columns, figures: [], lines: new Map(columns.map((k) => [k, deptLines(input(k, moved))] as const)), between: [], stock: null, moved, layout: {}, companyId: 1 });
  };
  const incomeCells = (v: AllView) => flat(v.blocks.otherIncome).find((n) => n.kind === 'account' && n.code === '590-0000')!.cells;

  test('the split keeps the charge in Logistics and names it; a line naming neither stays where other income goes (G&A)', () => {
    const line = splitOf(HOUZS)[0]!.blocks.otherIncome[0]!;
    expect(line.cells).toMatchObject({ logistics: 12_000, ga: 500 });
    expect(line.setup).toEqual({ logistics: 12_000 });
    expect(splitOf(SHOP)[0]!.blocks.otherIncome[0]!.cells).toMatchObject({ showroom: 12_000, ga: 500 });
  });

  test("with the branch it is Setup & dismantle's other income, not Logistics' or G&A's; the Total is unchanged", () => {
    expect(incomeCells(allOf(true))).toEqual({ setupDismantle: 12_000, ga: 500, [ALL_TOTAL]: 12_500 });
    const sd = deptLines(input('setupDismantle', new Set(['900-T031'])));
    expect(sd.blocks.otherIncome.lines.map((l) => [l.code, l.cells])).toEqual([['590-0000', { '2026-11': 12_000 }]]);
  });

  test('without the branch it stays in Logistics', () => {
    expect(incomeCells(allOf(false))).toEqual({ logistics: 12_000, ga: 500, [ALL_TOTAL]: 12_500 });
  });
});
