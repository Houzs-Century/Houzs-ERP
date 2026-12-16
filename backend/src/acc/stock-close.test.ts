
import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../scm/lib/fake-postgrest';
import { closeStockMonth, loadOwnedMovementsUpTo, signedCost, monthEdges, stockValueAsOf, stockValueByBucketAsOf, sweepMonths } from './stock-close';
import { postJournal } from './engine';

const CO = 2;

const acct = (code: string, parent: string | null): Row => ({
  account_code: code, account_name: code, account_type: code.startsWith('330') ? 'ASSET' : 'EXPENSE',
  parent_code: parent, is_active: true, company_id: CO,
});
/* The three parents and their bucket children (owner 2026-09-21, 2026-09-30): the close posts to the children only. */
const CHART: Row[] = ['330-0000', '600-0000', '620-0000'].flatMap((p) => [acct(p, null), ...['0001', '0002', '0003', '0004', '0005'].map((s) => acct(`${p.slice(0, 4)}${s}`, p))]);

const WAREHOUSES: Row[] = [
  { id: 'wh-main', company_id: CO, type: 'warehouse', stock_bucket: null },
  { id: 'wh-disp', company_id: CO, type: 'display', stock_bucket: null },
  { id: 'wh-show', company_id: CO, type: 'showroom', stock_bucket: null },
  { id: 'wh-svc', company_id: CO, type: 'service', stock_bucket: null },
  { id: 'wh-hq', company_id: CO, type: 'others', stock_bucket: null },
  { id: 'wh-cc', company_id: CO, type: 'display', stock_bucket: 'customer' },
];

const mv = (over: Row): Row => ({
  company_id: CO, movement_type: 'IN', qty: 1, total_cost_sen: 100_000,
  movement_date: '2026-08-10', created_at: '2026-08-10T02:00:00Z', ...over,
});

const world = (over: Record<string, Row[]> = {}) => fakeSb({
  accounts: CHART.map((r) => ({ ...r })),
  acc_account_roles: [],
  companies: [{ id: CO, code: '2990' }],
  warehouses: WAREHOUSES.map((r) => ({ ...r })),
  inventory_movements: [],
  journal_entries: [],
  journal_entry_lines: [],
  acc_stock_close_runs: [],
  ...over,
});

describe('the pure helpers', () => {
  test('monthEdges spans month ends and December', () => {
    expect(monthEdges('2026-08')).toEqual({ ok: true, lastDay: '2026-08-31', nextFirst: '2026-09-01' });
    expect(monthEdges('2026-12')).toEqual({ ok: true, lastDay: '2026-12-31', nextFirst: '2027-01-01' });
    expect(monthEdges('2026-13').ok).toBe(false);
  });

  test('sweepMonths names the two most recent CLOSED months in MYT', () => {
    expect(sweepMonths(Date.UTC(2026, 8, 4, 18, 0, 0))).toEqual(['2026-08', '2026-07']);
    expect(sweepMonths(Date.UTC(2025, 11, 31, 16, 30, 0))).toEqual(['2025-12', '2025-11']);
  });
});

describe('stockValueAsOf — the business-date replay', () => {
  test('IN adds, OUT subtracts, ADJUSTMENT follows its qty sign; the date filter is the BUSINESS date', async () => {
    const sb = world({
      inventory_movements: [
        mv({}),
        mv({ movement_type: 'OUT', total_cost_sen: 30_000, movement_date: '2026-08-20' }),
        mv({ movement_type: 'ADJUSTMENT', qty: -1, total_cost_sen: 20_000, movement_date: '2026-08-25' }),
        mv({ movement_date: '2026-09-02', total_cost_sen: 999_999 }),
      ],
    });
    const r = await stockValueAsOf(sb, CO, '2026-08-31');
    expect(r).toEqual({ ok: true, valueSen: 50_000 });
  });

  test('a late-keyed GRN with an August received date counts in August; a dateless migration-window row counts by its keyed time', async () => {
    const sb = world({
      inventory_movements: [
        mv({ movement_date: '2026-08-30', created_at: '2026-09-02T01:00:00Z', total_cost_sen: 70_000 }),
        mv({ movement_date: null, created_at: '2026-08-15T09:00:00Z', total_cost_sen: 5_000 }),
      ],
    });
    const r = await stockValueAsOf(sb, CO, '2026-08-31');
    expect(r).toEqual({ ok: true, valueSen: 75_000 });
  });
});

describe('the movement reads page past the PostgREST row ceiling (docs/bugs/0447)', () => {
  const dateless = (n: number) => Array.from({ length: n }, (_, i) => mv({ id: i + 1, movement_date: null, created_at: '2026-08-15T09:00:00Z', total_cost_sen: 100 }));
  const ceiled = (rows: Row[]) => fakeSb({ warehouses: WAREHOUSES.map((r) => ({ ...r })), inventory_movements: rows }, {}, [], [], 1000);

  test('1,072 dateless rows all count, not the first 1,000', async () => {
    expect(await stockValueAsOf(ceiled(dateless(1072)), CO, '2026-08-31')).toEqual({ ok: true, valueSen: 107_200 });
    const loaded = await loadOwnedMovementsUpTo(ceiled(dateless(1072)), CO, '2026-08-31', true);
    expect(loaded.ok && loaded.rows.length).toBe(1072);
  });

  test('a read that hits the page cap is a failure, never a partial value', async () => {
    const r = await stockValueAsOf(ceiled(dateless(50_000)), CO, '2026-08-31');
    expect(r.ok).toBe(false);
  });
});

describe('stockBreakdownAsOf — the per-item photograph', () => {
  test('groups by item with the same signs and date rules as the value replay', async () => {
    const { stockBreakdownAsOf } = await import('./stock-close');
    const sb = world({
      inventory_movements: [
        mv({ item_code: 'SOFA-1' }),
        mv({ item_code: 'SOFA-1', movement_type: 'OUT', qty: 1, total_cost_sen: 30_000, movement_date: '2026-08-20' }),
        mv({ item_code: 'MAT-1', total_cost_sen: 20_000, movement_date: '2026-08-30', created_at: '2026-09-02T01:00:00Z' }),
        mv({ item_code: 'MAT-1', movement_date: '2026-09-02', total_cost_sen: 999_999 }),
      ],
    });
    const r = await stockBreakdownAsOf(sb, CO, '2026-08-31');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.items.get('SOFA-1')).toEqual({ qty: 0, valueSen: 70_000 });
    expect(r.items.get('MAT-1')).toEqual({ qty: 1, valueSen: 20_000 });
  });
});

describe('closeStockMonth — the pair, the heal, the log', () => {
  test('first close posts the pair: closing dated the last day, the reversal the 1st of next', async () => {
    const sb = world({ inventory_movements: [mv({})] });
    const o = await closeStockMonth(sb, CO, '2026-08', 'manual');
    expect(o).toMatchObject({ action: 'posted', valueSen: 100_000 });

    const jes = sb.tables.journal_entries;
    expect(jes).toHaveLength(2);
    const adj = jes.find((j) => j.source_doc_no === `STOCKADJ-${CO}-2026-08`)!;
    const rev = jes.find((j) => j.source_doc_no === `STOCKADJ-REV-${CO}-2026-08`)!;
    expect(adj.entry_date).toBe('2026-08-31');
    expect(rev.entry_date).toBe('2026-09-01');

    const lineOf = (jeId: unknown, code: string) =>
      sb.tables.journal_entry_lines.find((l) => l.journal_entry_id === jeId && l.account_code === code)!;
    expect(lineOf(adj.id, '330-0001')).toMatchObject({ debit_sen: 100_000 });
    expect(lineOf(adj.id, '620-0001')).toMatchObject({ credit_sen: 100_000 });
    expect(lineOf(rev.id, '600-0001')).toMatchObject({ debit_sen: 100_000 });
    expect(lineOf(rev.id, '330-0001')).toMatchObject({ credit_sen: 100_000 });
    expect(o.buckets).toEqual({ customer: 100_000, display: 0, service: 0, showroom: 0, others: 0 });

    expect(sb.tables.acc_stock_close_runs).toHaveLength(1);
    expect(sb.tables.acc_stock_close_runs[0]).toMatchObject({ month: '2026-08', action: 'posted', trigger: 'manual' });
  });

  test('a re-run with the same value is quiet: one log row, no new entries', async () => {
    const sb = world({ inventory_movements: [mv({})] });
    await closeStockMonth(sb, CO, '2026-08', 'manual');
    const o2 = await closeStockMonth(sb, CO, '2026-08', 'cron');
    expect(o2.action).toBe('unchanged');
    expect(sb.tables.journal_entries).toHaveLength(2);
    expect(sb.tables.acc_stock_close_runs).toHaveLength(2);
  });

  test('a late GRN changes the value: the old pair is REVERSED (never edited) and a new pair posts', async () => {
    const sb = world({ inventory_movements: [mv({})] });
    await closeStockMonth(sb, CO, '2026-08', 'manual');
    sb.tables.inventory_movements.push(mv({ movement_date: '2026-08-30', created_at: '2026-09-03T01:00:00Z', total_cost_sen: 50_000 }));

    const o = await closeStockMonth(sb, CO, '2026-08', 'cron');
    expect(o).toMatchObject({ action: 'reposted', valueSen: 150_000 });

    const jes = sb.tables.journal_entries;
    const activeAdj = jes.filter((j) => j.source_type === 'STOCKADJ' && j.source_doc_no === `STOCKADJ-${CO}-2026-08` && !j.reversed);
    expect(activeAdj).toHaveLength(1);
    expect(Number(activeAdj[0].total_debit_sen)).toBe(150_000);
    expect(jes.filter((j) => j.reversed).length).toBe(2);
    expect(jes.filter((j) => String(j.source_type) === 'STOCKADJ_REVERSAL').length).toBe(2);
  });

  test('zero posts nothing; a negative replay fails loudly', async () => {
    const zero = world();
    const oz = await closeStockMonth(zero, CO, '2026-08', 'manual');
    expect(oz.action).toBe('unchanged');
    expect(zero.tables.journal_entries).toHaveLength(0);

    const neg = world({ inventory_movements: [mv({ movement_type: 'OUT' })] });
    const on = await closeStockMonth(neg, CO, '2026-08', 'manual');
    expect(on.action).toBe('failed');
    expect(String(on.note)).toContain('negative');
    expect(neg.tables.journal_entries).toHaveLength(0);
  });
});

describe('the closing stocks by bucket (owner 2026-09-21: customer / display / service; 2026-09-30: + showroom, + others)', () => {
  const lineOf = (sb: ReturnType<typeof world>, jeId: unknown, code: string) =>
    sb.tables.journal_entry_lines.find((l) => l.journal_entry_id === jeId && l.account_code === code);
  const activeAdj = (sb: ReturnType<typeof world>) =>
    sb.tables.journal_entries.find((j) => j.source_type === 'STOCKADJ' && j.source_doc_no === `STOCKADJ-${CO}-2026-08` && !j.reversed)!;
  const activeRev = (sb: ReturnType<typeof world>) =>
    sb.tables.journal_entries.find((j) => j.source_type === 'STOCKADJ' && j.source_doc_no === `STOCKADJ-REV-${CO}-2026-08` && !j.reversed)!;

  test('the value splits by the warehouse bucket — the type by default, the override first — and consignment goods never count', async () => {
    const sb = world({
      inventory_movements: [
        mv({ item_code: 'SOFA-1', warehouse_id: 'wh-main' }),
        mv({ item_code: 'SOFA-1', warehouse_id: 'wh-disp', total_cost_sen: 30_000 }),
        mv({ item_code: 'SOFA-1', warehouse_id: 'wh-svc', total_cost_sen: 5_000 }),
        mv({ item_code: 'SOFA-1', warehouse_id: 'wh-show', total_cost_sen: 40_000 }),
        mv({ item_code: 'SOFA-1', warehouse_id: 'wh-hq', total_cost_sen: 7_000 }),
        mv({ item_code: 'SOFA-1', warehouse_id: 'wh-cc', total_cost_sen: 20_000 }),
        mv({ item_code: 'SOFA-1', warehouse_id: 'wh-show', total_cost_sen: 99_900, source_doc_type: 'PC_RECEIVE', source_doc_no: '2990-PCR-2608-001' }),
      ],
    });
    const want = { customer: 120_000, display: 30_000, service: 5_000, showroom: 40_000, others: 7_000 };
    const split = await stockValueByBucketAsOf(sb, CO, '2026-08-31');
    expect(split).toEqual({ ok: true, buckets: want, totalSen: 202_000 });
    expect(await stockValueAsOf(sb, CO, '2026-08-31')).toEqual({ ok: true, valueSen: 202_000 });

    const o = await closeStockMonth(sb, CO, '2026-08', 'manual');
    expect(o).toMatchObject({ action: 'posted', valueSen: 202_000, buckets: want });
    const adj = activeAdj(sb);
    const rev = activeRev(sb);
    for (const [suffix, sen] of [['0001', 120_000], ['0002', 30_000], ['0003', 5_000], ['0004', 40_000], ['0005', 7_000]] as const) {
      expect(lineOf(sb, adj.id, `330-${suffix}`)).toMatchObject({ debit_sen: sen });
      expect(lineOf(sb, adj.id, `620-${suffix}`)).toMatchObject({ credit_sen: sen });
      expect(lineOf(sb, rev.id, `600-${suffix}`)).toMatchObject({ debit_sen: sen });
      expect(lineOf(sb, rev.id, `330-${suffix}`)).toMatchObject({ credit_sen: sen });
    }
    expect(sb.tables.journal_entry_lines.some((l) => ['330-0000', '600-0000', '620-0000'].includes(String(l.account_code)))).toBe(false);
    const run = sb.tables.acc_stock_close_runs[0]!;
    for (const b of Object.keys(want)) expect(String(run.note)).toContain(b);
    const { stockBreakdownAsOf } = await import('./stock-close');
    const br = await stockBreakdownAsOf(sb, CO, '2026-08-31');
    expect(br.ok && [...br.items.values()].reduce((s, v) => s + v.valueSen, 0)).toBe(202_000);
  });

  const postedOnDisplay = async (sb: ReturnType<typeof world>, sen: number) => {
    const pair = (docNo: string, entryDate: string, dr: string, cr: string) => postJournal(sb, {
      companyId: CO, entryDate, sourceType: 'STOCKADJ', sourceDocNo: docNo, narration: 'booked before showroom had its own',
      lines: [
        { accountCode: dr, debitSen: sen, creditSen: 0, notes: 'display' },
        { accountCode: cr, debitSen: 0, creditSen: sen, notes: 'display' },
      ],
    });
    expect((await pair(`STOCKADJ-${CO}-2026-08`, '2026-08-31', '330-0002', '620-0002')).ok).toBe(true);
    expect((await pair(`STOCKADJ-REV-${CO}-2026-08`, '2026-09-01', '600-0002', '330-0002')).ok).toBe(true);
  };

  test('a showroom\'s goods booked on display re-post on showroom: the old pair reversed, the new one on 330-0004 / 620-0004 / 600-0004', async () => {
    const sb = world({ inventory_movements: [mv({ item_code: 'SOFA-1', warehouse_id: 'wh-show', total_cost_sen: 40_000 })] });
    await postedOnDisplay(sb, 40_000);
    const o = await closeStockMonth(sb, CO, '2026-08', 'cron');
    expect(o).toMatchObject({ action: 'reposted', valueSen: 40_000, buckets: { showroom: 40_000, display: 0 } });
    expect(lineOf(sb, activeAdj(sb).id, '330-0004')).toMatchObject({ debit_sen: 40_000 });
    expect(lineOf(sb, activeAdj(sb).id, '620-0004')).toMatchObject({ credit_sen: 40_000 });
    expect(lineOf(sb, activeRev(sb).id, '600-0004')).toMatchObject({ debit_sen: 40_000 });
    expect(lineOf(sb, activeAdj(sb).id, '330-0002')).toBeUndefined();
    expect(sb.tables.journal_entries.filter((j) => j.reversed)).toHaveLength(2);
  });

  test('a replacement whose accounts are not on the chart is refused BEFORE the old pair comes out — the month keeps its entries', async () => {
    const sb = world({ inventory_movements: [mv({ item_code: 'SOFA-1', warehouse_id: 'wh-show', total_cost_sen: 40_000 })] });
    await postedOnDisplay(sb, 40_000);
    sb.tables.accounts = sb.tables.accounts.filter((a) => !String(a.account_code).endsWith('-0004'));
    const entriesBefore = sb.tables.journal_entries.length;

    const o = await closeStockMonth(sb, CO, '2026-08', 'cron');
    expect(o.action).toBe('failed');
    expect(String(o.note)).toContain('nothing was reversed');
    expect(sb.tables.journal_entries).toHaveLength(entriesBefore);
    expect(sb.tables.journal_entries.filter((j) => j.reversed)).toHaveLength(0);
    expect(lineOf(sb, activeAdj(sb).id, '330-0002')).toMatchObject({ debit_sen: 40_000 });
    expect(sb.tables.acc_stock_close_runs.at(-1)).toMatchObject({ action: 'failed', month: '2026-08' });

    sb.tables.accounts.push(...['330-0000', '600-0000', '620-0000'].map((p) => acct(`${p.slice(0, 4)}0004`, p)));
    expect((await closeStockMonth(sb, CO, '2026-08', 'cron')).action).toBe('reposted');
    expect(lineOf(sb, activeAdj(sb).id, '330-0004')).toMatchObject({ debit_sen: 40_000 });
  });

  test('a warehouse re-bucketed re-posts the month: the same money on other accounts is a changed entry', async () => {
    const sb = world({ inventory_movements: [mv({ item_code: 'SOFA-1', warehouse_id: 'wh-cc' })] });
    const first = await closeStockMonth(sb, CO, '2026-08', 'manual');
    expect(first).toMatchObject({ action: 'posted', buckets: { customer: 100_000, display: 0, service: 0, showroom: 0, others: 0 } });
    sb.tables.warehouses.find((w) => w.id === 'wh-cc')!.stock_bucket = null;
    const second = await closeStockMonth(sb, CO, '2026-08', 'cron');
    expect(second).toMatchObject({ action: 'reposted', valueSen: 100_000, buckets: { customer: 0, display: 100_000, service: 0, showroom: 0, others: 0 } });
    expect(lineOf(sb, activeAdj(sb).id, '330-0002')).toMatchObject({ debit_sen: 100_000 });
    expect(lineOf(sb, activeAdj(sb).id, '330-0001')).toBeUndefined();
    expect(sb.tables.journal_entries.filter((j) => j.reversed)).toHaveLength(2);
    expect((await closeStockMonth(sb, CO, '2026-08', 'cron')).action).toBe('unchanged');
  });

  test('a month closed on the old one-account shape is re-posted on the children the first time the sweep sees it', async () => {
    const sb = world({ inventory_movements: [mv({ item_code: 'SOFA-1', warehouse_id: 'wh-main' })] });
    sb.tables.accounts.push(acct('330-0000', null));
    const legacy = (docNo: string, entryDate: string, dr: string, cr: string) => postJournal(sb, {
      companyId: CO, entryDate, sourceType: 'STOCKADJ', sourceDocNo: docNo, narration: 'legacy pair',
      lines: [
        { accountCode: dr, debitSen: 100_000, creditSen: 0, notes: 'legacy' },
        { accountCode: cr, debitSen: 0, creditSen: 100_000, notes: 'legacy' },
      ],
    });
    const children = sb.tables.accounts.filter((a) => a.parent_code != null);
    for (const c of children) sb.tables.accounts.splice(sb.tables.accounts.indexOf(c), 1);
    expect((await legacy(`STOCKADJ-${CO}-2026-08`, '2026-08-31', '330-0000', '620-0000')).ok).toBe(true);
    expect((await legacy(`STOCKADJ-REV-${CO}-2026-08`, '2026-09-01', '620-0000', '330-0000')).ok).toBe(true);
    sb.tables.accounts.push(...children);

    const o = await closeStockMonth(sb, CO, '2026-08', 'cron');
    expect(o).toMatchObject({ action: 'reposted', valueSen: 100_000 });
    expect(lineOf(sb, activeAdj(sb).id, '330-0001')).toMatchObject({ debit_sen: 100_000 });
    expect(lineOf(sb, activeRev(sb).id, '600-0001')).toMatchObject({ debit_sen: 100_000 });
    expect(sb.tables.journal_entries.filter((j) => j.reversed)).toHaveLength(2);
  });
});

describe('a qty-0 ADJUSTMENT is a revaluation (DS Edit value, owner 2026-12-16)', () => {
  test('a write-down lowers the stock value and a write-up raises it', () => {
    expect(signedCost({ movement_type: 'ADJUSTMENT', qty: 0, total_cost_sen: -12000 })).toBe(-12000);
    expect(signedCost({ movement_type: 'ADJUSTMENT', qty: 0, total_cost_sen: 5000 })).toBe(5000);
  });
  test('quantity adjustments keep their qty sign', () => {
    expect(signedCost({ movement_type: 'ADJUSTMENT', qty: -2, total_cost_sen: 3000 })).toBe(-3000);
    expect(signedCost({ movement_type: 'ADJUSTMENT', qty: 2, total_cost_sen: -3000 })).toBe(3000);
  });
});

describe('a DS value edit then a full ship leaves nothing behind (owner 2026-12-16)', () => {
  test('in at RM500, written down to RM200, shipped at RM200: the replay ends at 0', () => {
    const moves = [
      { movement_type: 'IN', qty: 1, total_cost_sen: 50000 },
      { movement_type: 'ADJUSTMENT', qty: 0, total_cost_sen: -30000 },
      { movement_type: 'OUT', qty: 1, total_cost_sen: 20000 },
    ];
    expect(moves.reduce((n, m) => n + signedCost(m), 0)).toBe(0);
  });
  test('a bulk line: 475 in at RM0, valued RM1 each, 120 shipped, the rest still holds 355 x RM1', () => {
    const moves = [
      { movement_type: 'IN', qty: 475, total_cost_sen: 0 },
      { movement_type: 'ADJUSTMENT', qty: 0, total_cost_sen: 47500 },
      { movement_type: 'OUT', qty: 120, total_cost_sen: 12000 },
    ];
    expect(moves.reduce((n, m) => n + signedCost(m), 0)).toBe(35500);
  });
});
