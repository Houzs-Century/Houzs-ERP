import { describe, expect, it } from 'vitest';
import type { Env } from '../types';
import type { ShowroomProject } from '../scm/lib/showroom-project';
import { keyedOf, showroomMonthRows } from './showroomMonths';
import { loadFairSoTotalsMany } from './eventPnlInputs';

/* Project Overview shows a Showroom project one row per month
 * (owner 2026-12-09: a showroom opened in June shows its July orders in July, not all
 * of them in June). Each month gets that month's orders by order date and that
 * month's costs by entry date; the orders are the ones linked to it plus the
 * unlinked ones sold at its venue since it opened. */

type Row = Record<string, unknown>;
type Call = { sql: string; binds: unknown[] };

function fakeEnv(answers: Array<[RegExp, Row[]]>) {
  const calls: Call[] = [];
  const run = (sql: string, binds: unknown[]) => {
    calls.push({ sql, binds });
    const hit = answers.find(([re]) => re.test(sql));
    return { results: hit ? hit[1] : [] };
  };
  const stmt = (sql: string, binds: unknown[]) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    all: async () => run(sql, binds),
    first: async () => run(sql, binds).results[0] ?? null,
    run: async () => ({ success: true, meta: {} }),
  });
  const env = { DB: { prepare: (sql: string) => stmt(sql, []) } } as unknown as Env;
  return { env, calls };
}

const SHOWROOM: ShowroomProject = { id: 10, companyId: 2, venue: 'Showroom One', venueNames: ['Showroom One'], startDate: '2026-06-15', endDate: null };

const order = (o: Row): Row => ({
  doc_no: 'SO-X', project_id: null, venue: 'Showroom One', company_id: 2, status: 'CONFIRMED',
  local_total_sen: 0, total_revenue_sen: 0, total_cost_sen: 0, deposit_sen: 0,
  mattress_sofa_cost_sen: 0, bedframe_cost_sen: 0, accessories_cost_sen: 0, others_cost_sen: 0, service_sen: 0, service_cost_sen: 0,
  ...o,
});

const ORDERS: Row[] = [
  order({ doc_no: 'SO-1', project_id: 10, so_date: '2026-07-02', local_total_sen: 300000, total_revenue_sen: 300000, total_cost_sen: 120000, mattress_sofa_cost_sen: 120000 }),
  order({ doc_no: 'SO-2', so_date: '2026-07-20', venue: ' SHOWROOM ONE ', local_total_sen: 200000, total_revenue_sen: 200000, total_cost_sen: 80000, bedframe_cost_sen: 80000 }),
  order({ doc_no: 'SO-3', so_date: '2026-08-05', status: 'DRAFT', local_total_sen: 50000, total_revenue_sen: 50000 }),
  order({ doc_no: 'SO-4', so_date: '2026-08-06', venue: 'Somewhere Else', local_total_sen: 999900, total_revenue_sen: 999900 }),
  order({ doc_no: 'SO-5', so_date: '2026-06-14', local_total_sen: 888800, total_revenue_sen: 888800 }),
  order({ doc_no: 'SO-6', so_date: '2026-08-07', project_id: 77, local_total_sen: 777700, total_revenue_sen: 777700 }),
];

const LINES: Row[] = [
  { id: 1, project_id: 10, kind: 'cost', category: 'rental', amount: 5000, auto_source: null, occurred_at: '2026-08-03', created_at: '2026-08-04T01:00:00Z' },
  { id: 2, project_id: 10, kind: 'cost', category: 'merchandise', amount: 300, auto_source: null, occurred_at: null, created_at: '2026-09-10T01:00:00Z' },
];

const LEG: Row = {
  project_id: 10, leg_id: '501', account_code: '900-R001', debit_sen: 650000, credit_sen: 0, notes: 'Showroom rent', je_no: 'JE-1',
  entry_date: '2026-09-01', source_type: 'PV', source_doc_no: 'PV-1', posted: true, reversed: false, reversed_by_je: null,
  account_name: 'Rental', account_type: 'EXPENSE', pms_row: 'rental',
};

describe('showroomMonthRows', () => {
  it('one row per month from the opening month to today, each with its own orders and costs', async () => {
    const { env, calls } = fakeEnv([
      [/FROM scm\.mfg_sales_orders/, ORDERS],
      [/FROM project_finance_lines/, LINES],
      [/FROM scm\.journal_entry_lines l/, [LEG]],
    ]);
    const paid = new Map([['SO-1', 100000]]);
    const got = await showroomMonthRows(env, [SHOWROOM], 2, ['rental'], (d) => paid.get(d) ?? 0, '2026-09-20');
    if (!got.ok) throw new Error(got.reason);
    expect(got.rows.map((r) => [r.month, r.startDate, r.endDate])).toEqual([
      ['2026-06', '2026-06-15', '2026-06-30'],
      ['2026-07', '2026-07-01', '2026-07-31'],
      ['2026-08', '2026-08-01', '2026-08-31'],
      ['2026-09', '2026-09-01', '2026-09-30'],
    ]);
    const [jun, jul, aug, sep] = got.rows;

    expect(jun!.salesOrders, 'June: SO-5 was sold the day before it opened').toEqual({ sen: 0, costSen: 0, count: 0, costSplit: { mattSofa: 0, bedframe: 0, accessories: 0 } });

    expect(jul!.salesOrders, 'July: the linked order and the unlinked one at its venue, case and spaces ignored').toEqual({ sen: 500000, costSen: 200000, count: 2, costSplit: { mattSofa: 120000, bedframe: 80000, accessories: 0 } });
    expect(jul!.collection).toEqual({ totalSen: 500000, paidSen: 100000 });
    expect(jul!.pnl.pnl.so_count).toBe(2);
    expect(jul!.pnl.pnl.by_so?.sales).toBe(5000);
    expect(jul!.pnl.pnl.by_so?.cogs.total).toBe(2000);

    expect(aug!.salesOrders.count, 'August: a draft is not in the order count').toBe(0);
    expect(aug!.pnl.pnl.so_count, "August: the draft counts in the P&L; another venue and another project's order do not").toBe(1);
    expect(aug!.pnl.pnl.by_so?.sales).toBe(500);
    expect(aug!.keyed.rental).toBe(5000);

    expect(sep!.keyed.merchandise, 'September: a line with no date counts by when it was keyed').toBe(300);
    expect(sep!.keyed.rental).toBe(0);
    expect(sep!.pnl.booksRows, 'September: a tagged leg counts by its entry date').toContain('rental');
    expect(jul!.pnl.booksRows).toEqual([]);

    const soRead = calls.find((c) => /FROM scm\.mfg_sales_orders/.test(c.sql))!;
    expect(soRead.sql).toContain('project_id IN (?)');
    expect(soRead.sql).toContain('OR (project_id IS NULL AND company_id = ? AND lower(btrim(venue)) IN (lower(?)) AND so_date >= ?)');
    expect(soRead.sql).toContain(" AND company_id = ?");
    expect(soRead.binds).toEqual([10, 2, 'Showroom One', '2026-06-15', 2]);
  });

  it('nothing to read without a showroom; a failed read says why', async () => {
    const { env, calls } = fakeEnv([]);
    expect(await showroomMonthRows(env, [], 2, [], () => 0, '2026-09-20')).toEqual({ ok: true, rows: [] });
    expect(calls).toHaveLength(0);
    const broken = { DB: { prepare: () => { throw new Error('db down'); } } } as unknown as Env;
    expect(await showroomMonthRows(broken, [SHOWROOM], 2, [], () => 0, '2026-09-20')).toEqual({ ok: false, reason: 'db down' });
  });

  it('keyedOf sums the finance lines as the Overview columns do', () => {
    const k = keyedOf([
      { kind: 'income', category: 'sales', amount: 900 },
      { kind: 'cost', category: 'cogs_bedframe', amount: 40 },
      { kind: 'cost', category: 'transport_setup_dismantle', amount: 25 },
      { kind: 'cost', category: 'utilities', amount: 7 },
      { kind: 'cost', category: null, amount: 1000 },
    ]);
    expect(k).toMatchObject({ income: 900, cogs: 40, cogsBedframe: 40, transport: 25, transportSetup: 25, other: 7 });
  });
});

describe('loadFairSoTotalsMany with a Showroom project among the ids', () => {
  it('counts its unlinked orders at its venue since it opened; a fair keeps only its linked orders', async () => {
    const { env, calls } = fakeEnv([
      [/FROM projects p\s+WHERE p\.id IN/, [{ id: 10, companyid: 2, venue: 'Showroom One', startdate: '2026-06-15', enddate: null }]],
      [/FROM scm\.mfg_sales_orders/, ORDERS],
    ]);
    const got = await loadFairSoTotalsMany(env, [10, 77], 2);
    expect(got.get(10)?.count).toBe(3);
    expect(got.get(10)?.salesRm).toBe(5500);
    expect(got.get(77)?.count).toBe(1);
    const soRead = calls.find((c) => /FROM scm\.mfg_sales_orders/.test(c.sql))!;
    expect(soRead.binds).toEqual([10, 77, 2, 'Showroom One', '2026-06-15', 2]);
  });

  it('no showroom among the ids: the linked orders only, as before', async () => {
    const { env, calls } = fakeEnv([[/FROM scm\.mfg_sales_orders/, [order({ project_id: 77, so_date: '2026-08-07', local_total_sen: 1000, total_revenue_sen: 1000 })]]]);
    const got = await loadFairSoTotalsMany(env, [77], 1);
    expect(got.get(77)?.count).toBe(1);
    const soRead = calls.find((c) => /FROM scm\.mfg_sales_orders/.test(c.sql))!;
    expect(soRead.sql).not.toContain('project_id IS NULL');
    expect(soRead.binds).toEqual([77, 1]);
  });
});
