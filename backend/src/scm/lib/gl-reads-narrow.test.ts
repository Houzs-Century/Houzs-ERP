import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from './fake-postgrest';
import { loadLines } from '../routes/accounting-rp';
import { readBankLines } from '../routes/accounting-daily-bank';
import { loadMonthSums, loadSums, monthSumsFor, type SumRow } from '../routes/accounting-reports';
import { foldStockByBucket, loadOwnedMovementsUpTo } from '../../acc/stock-close';
import { monthSumsOf, teamBillsOf, teamSumsOf } from '../../acc/expense-estimates';
import { ledgerMonthSums, sumsOfWholeMonths } from '../../acc/ledger-reads';
import { countsInTheBooks, isReversalPair } from '../../acc/reversal-pairs';

const CO = 1;
const gl = (n: number, over: Row): Row => ({
  line_id: n, company_id: CO, je_no: `JE-${n}`, entry_date: '2026-11-10', source_type: 'SI', source_doc_no: `D${n}`,
  account_code: '100', account_name: 'Bank', account_type: 'ASSET', debit_sen: 1000, credit_sen: 0,
  party_type: 'CUSTOMER', party_code: 'C1', party_name: 'Cust', notes: 'note', posted: true,
  reversed: false, reversed_by_je: null, ...over,
});

const ROWS: Row[] = [
  gl(1, { entry_date: '2026-10-05', debit_sen: 5000 }),
  gl(2, { entry_date: '2026-11-02', source_type: 'OPENING', debit_sen: 700 }),
  gl(3, { entry_date: '2026-11-03', account_code: '200', account_name: 'Card transit', account_type: 'ASSET', debit_sen: 300 }),
  gl(4, { entry_date: '2026-11-10', reversed: true, reversed_by_je: 'JE-5', debit_sen: 9000 }),
  gl(5, { entry_date: '2026-11-12', reversed: false, reversed_by_je: 'JE-4', credit_sen: 9000, debit_sen: 0 }),
  gl(6, { entry_date: '2026-11-11', reversed: null, debit_sen: 40 }),
  gl(7, { entry_date: '2026-11-11', reversed: null, reversed_by_je: 'JE-X', debit_sen: 77 }),
  gl(8, { entry_date: '2026-11-15', account_code: '600', account_name: 'Wages', account_type: 'EXPENSE', debit_sen: 2500, notes: 'team A' }),
  gl(9, { entry_date: '2026-11-16', posted: false, debit_sen: 123 }),
  gl(10, { entry_date: '2026-11-20', company_id: 2, debit_sen: 888 }),
  gl(11, { entry_date: '2026-12-01', account_code: '600', account_name: 'Wages', account_type: 'EXPENSE', reversed: null, debit_sen: 600, notes: 'team B' }),
];

function projecting(tables: Record<string, Row[]>) {
  const base = fakeSb(tables);
  const seen: Array<{ table: string; select: string; filters: string[]; returned: Row[] }> = [];
  const from = (table: string) => {
    const b = base.from(table);
    const rec = { table, select: '', filters: [] as string[], returned: [] as Row[] };
    seen.push(rec);
    let cols: string[] | null = null;
    return new Proxy(b, {
      get(target, prop: string) {
        if (prop === 'then') {
          return (res: (v: unknown) => unknown) => target.then((v: { data: Row[] | null; error: unknown }) => {
            const data = v.data && cols ? v.data.map((r) => Object.fromEntries(cols!.map((c) => [c, r[c]]))) : v.data;
            rec.returned = data ?? [];
            return res({ ...v, data });
          });
        }
        const fn = target[prop];
        if (typeof fn !== 'function') return fn;
        return (...args: unknown[]) => {
          if (prop === 'select') { rec.select = String(args[0]); cols = rec.select.split(',').map((c) => c.trim()); }
          else rec.filters.push(prop);
          const out = fn.apply(target, args);
          return out === target ? new Proxy(target, this as ProxyHandler<Row>) : out;
        };
      },
    });
  };
  return { sb: { ...base, from } as Parameters<typeof loadSums>[0], seen };
}

const OLD_COLS = 'je_no, entry_date, source_type, source_doc_no, account_code, account_name, debit_sen, credit_sen, party_type, party_code, party_name, notes, posted, reversed, reversed_by_je';
const fetchedPairs = (seen: Array<{ returned: Row[] }>) => seen.flatMap((s) => s.returned).filter((r) => r.reversed === true || r.reversed_by_je != null);
const split = (cols: string) => cols.split(',').map((c) => c.trim());

const foldLines = (rows: Row[]): SumRow[] => {
  const at = new Map<string, SumRow>();
  for (const r of rows.filter((x) => countsInTheBooks(x))) {
    const cur = at.get(r.account_code) ?? { code: r.account_code, name: r.account_name, type: r.account_type, drSen: 0, crSen: 0 };
    cur.drSen += r.debit_sen;
    cur.crSen += r.credit_sen;
    at.set(r.account_code, cur);
  }
  return [...at.values()].sort((a, b) => a.code.localeCompare(b.code));
};

describe('P&L sums read (loadSums)', () => {
  test('same per-account totals as the old select + JS filter, and no line is fetched', async () => {
    const old = projecting({ v_gl_entries: ROWS.map((r) => ({ ...r })) });
    const oldRows = (await old.sb.from('v_gl_entries').select('account_code, account_name, account_type, debit_sen, credit_sen, posted, reversed, reversed_by_je').eq('company_id', CO).gte('entry_date', '2026-11-01').lte('entry_date', '2026-11-30')).data;
    const control = foldLines(oldRows);
    expect(control.find((s) => s.code === '100')!.drSen).toBe(740);

    const { sb, seen } = projecting({ v_gl_entries: ROWS.map((r) => ({ ...r })) });
    const got = await loadSums(sb, CO, '2026-11-01', '2026-11-30');
    expect(got).toEqual({ ok: true, sums: control });
    expect(seen).toEqual([]);
  });
});

describe('P&L estimates read (loadMonthSums)', () => {
  test('same month, team and bill folds; only a payroll account sends its lines; the pair is never fetched', async () => {
    const teamOf = (code: string, notes: string | null) => (code === '600' ? (notes ?? 'none') : null);
    const old = projecting({ v_gl_entries: ROWS.map((r) => ({ ...r })) });
    const oldRows = (await old.sb.from('v_gl_entries').select('line_id, je_no, account_code, entry_date, debit_sen, credit_sen, notes, posted, reversed, reversed_by_je').eq('company_id', CO).gte('entry_date', '2026-10-01').lte('entry_date', '2026-12-31').filter('account_code', 'in', '("100","600")')).data as Row[];

    const { sb, seen } = projecting({ v_gl_entries: ROWS.map((r) => ({ ...r })) });
    const got = await loadMonthSums(sb, CO, '2026-10-01', '2026-12-31', ['100', '600'], teamOf);
    expect(got).toEqual({ ok: true, sums: monthSumsOf(oldRows), teams: teamSumsOf(oldRows, teamOf), bills: teamBillsOf(oldRows, teamOf) });
    expect(seen.flatMap((s) => s.returned).map((r) => r.account_code)).toEqual(['600', '600']);
    expect(split(seen[0]!.select)).not.toContain('line_id');
    expect(split(seen[0]!.select)).not.toContain('reversed');
    expect(fetchedPairs(seen)).toEqual([]);
  });
});

describe('Receipts and payments read (loadLines)', () => {
  const opening = (lines: Row[], from: string) => lines.filter((l) => l.entry_date < from || String(l.source_type).replace(/_REVERSAL$/, '') === 'OPENING').reduce((s, l) => s + Number(l.debit_sen) - Number(l.credit_sen), 0);

  test('opening and transit equal the old read; the period is the journals that touch money, whole; no line is paged', async () => {
    const old = projecting({ v_gl_entries: ROWS.map((r) => ({ ...r })) });
    const q = () => old.sb.from('v_gl_entries').select(OLD_COLS).eq('company_id', CO);
    const sideOf = async (code: string) => ((await q().in('account_code', [code]).lte('entry_date', '2026-11-30')).data as Row[]).filter(countsInTheBooks);
    const oldPeriod = ((await q().gte('entry_date', '2026-11-01').lte('entry_date', '2026-11-30')).data as Row[]).filter(countsInTheBooks);
    const touching = new Set(oldPeriod.filter((l) => ['100', '200'].includes(l.account_code)).map((l) => l.je_no));

    const { sb, seen } = projecting({ v_gl_entries: ROWS.map((r) => ({ ...r })) });
    const got = await loadLines(sb, CO, ['100', '200'], '2026-11-01', '2026-11-30');
    if (!got.ok) throw new Error(got.reason);
    for (const code of ['100', '200']) {
      const mine = got.period.filter((l) => l.account_code === code) as unknown as Row[];
      expect((got.before.get(code) ?? 0) + opening(mine, '2026-11-01')).toBe(opening(await sideOf(code), '2026-11-01'));
      expect((got.before.get(code) ?? 0) + mine.reduce((s, l) => s + l.debit_sen - l.credit_sen, 0)).toBe((await sideOf(code)).reduce((s, l) => s + l.debit_sen - l.credit_sen, 0));
    }
    expect(got.period.map((l) => l.je_no)).toEqual(oldPeriod.filter((l) => touching.has(l.je_no)).map((l) => l.je_no));
    expect(got.period.some((l) => l.account_code === '600')).toBe(false);
    expect(seen).toEqual([]);
  });
});

describe('Dashboard ledger read (ledgerMonthSums)', () => {
  test('every fold over the months equals the one over the old lines, and no line is fetched', async () => {
    const old = projecting({ v_gl_entries: ROWS.map((r) => ({ ...r })) });
    const oldGl = ((await old.sb.from('v_gl_entries').select(`${OLD_COLS}, account_type`).eq('company_id', CO).order('line_id')).data as Row[]).filter(countsInTheBooks);
    const inside = (from: string, to: string) => oldGl.filter((r) => r.entry_date >= from && r.entry_date <= to);

    const { sb, seen } = projecting({ v_gl_entries: ROWS.map((r) => ({ ...r })) });
    const months = await ledgerMonthSums(sb, CO, null, null);
    if (!months.ok) throw new Error(months.reason);
    expect(sumsOfWholeMonths(months.sums, null, null)).toEqual({ ok: true, sums: foldLines(oldGl) });
    expect(sumsOfWholeMonths(months.sums, '2026-11-01', '2026-11-30')).toEqual({ ok: true, sums: foldLines(inside('2026-11-01', '2026-11-30')) });
    expect(monthSumsFor(months.sums, ['100', '200', '600'], '2026-10-01', '2026-12-31')).toEqual(monthSumsOf(inside('2026-10-01', '2026-12-31')));
    expect(monthSumsFor(months.sums, ['600'], '2026-10-01', '2026-11-30')).toEqual(monthSumsOf(inside('2026-10-01', '2026-11-30').filter((r) => r.account_code === '600')));
    expect(seen).toEqual([]);
  });
});

describe('Todo / daily bank read (readBankLines)', () => {
  test('the counted lines equal the old read; the pair is never fetched', async () => {
    const cols = 'entry_date, account_code, debit_sen, credit_sen, reversed, reversed_by_je';
    const old = projecting({ v_gl_entries: ROWS.map((r) => ({ ...r })) });
    const oldLines = ((await old.sb.from('v_gl_entries').select(cols).eq('company_id', CO).in('account_code', ['100', '200']).lte('entry_date', '2026-11-30').order('line_id')).data as Row[]).filter((l) => !isReversalPair(l));

    for (const withNames of [false, true]) {
      const { sb, seen } = projecting({ v_gl_entries: ROWS.map((r) => ({ ...r })) });
      const res = await readBankLines(sb, CO, ['100', '200'], '2026-11-30', withNames);
      const counted = (res.data as Row[]).filter((l) => !isReversalPair(l));
      expect(counted.map((l) => [l.entry_date, l.account_code, l.debit_sen, l.credit_sen])).toEqual(oldLines.map((l) => [l.entry_date, l.account_code, l.debit_sen, l.credit_sen]));
      expect(split(seen[0]!.select)).not.toContain('reversed');
      expect(fetchedPairs(seen)).toEqual([]);
    }
  });
});

describe('P&L stock read (loadOwnedMovementsUpTo)', () => {
  const MOVES: Row[] = [
    { id: 1, company_id: CO, item_code: 'A', warehouse_id: 'w', movement_type: 'IN', qty: 2, total_cost_sen: 500, source_doc_type: 'GRN', source_doc_no: 'G1', movement_date: '2026-11-01', created_at: '2026-11-01T01:00:00Z' },
    { id: 2, company_id: CO, item_code: 'B', warehouse_id: 'w', movement_type: 'OUT', qty: 1, total_cost_sen: 200, source_doc_type: 'DO', source_doc_no: 'D1', movement_date: '2026-11-05', created_at: '2026-11-05T01:00:00Z' },
    { id: 3, company_id: CO, item_code: 'C', warehouse_id: 'w', movement_type: 'IN', qty: 1, total_cost_sen: 900, source_doc_type: 'PC_RECEIVE', source_doc_no: 'X', movement_date: '2026-11-06', created_at: '2026-11-06T01:00:00Z' },
  ];
  test('the bucket fold equals the one over item-code rows, and item_code is not read', async () => {
    const of = () => 'display' as const;
    const withItem = projecting({ inventory_movements: MOVES.map((r) => ({ ...r })) });
    const a = await loadOwnedMovementsUpTo(withItem.sb, CO, '9999-12-31', true);
    const { sb, seen } = projecting({ inventory_movements: MOVES.map((r) => ({ ...r })) });
    const b = await loadOwnedMovementsUpTo(sb, CO, '9999-12-31', false);
    if (!a.ok || !b.ok) throw new Error('read failed');
    expect(foldStockByBucket(b.rows, of, '2026-11-30')).toEqual(foldStockByBucket(a.rows, of, '2026-11-30'));
    expect(foldStockByBucket(b.rows, of, '2026-11-30').totalSen).toBe(300);
    for (const s of seen) expect(split(s.select)).not.toContain('item_code');
    expect(split(withItem.seen[0]!.select)).toContain('item_code');
  });
});
