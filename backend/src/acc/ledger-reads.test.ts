import { describe, expect, test } from 'vitest';
import { fakeSb, type Row } from '../scm/lib/fake-postgrest';
import { PAGE, paginateAll } from '../scm/lib/paginate-all';
import {
  LEDGER_LINE_LIMIT, LEDGER_TOO_LONG, cashLines, ledgerLines, ledgerMonthSums, ledgerSums, netBefore, stretchesOf, sumsOfWholeMonths, wholeRead, type LedgerSum,
} from './ledger-reads';

const CO = 1;
const line = (n: number, jeNo: string, day: string, code: string, dr: number, cr: number, over: Row = {}): Row => ({
  line_id: `l-${String(n).padStart(3, '0')}`, company_id: CO, je_no: jeNo, entry_date: day, source_type: 'PV', source_doc_no: `D-${jeNo}`,
  account_code: code, account_name: `ACCOUNT ${code}`, account_type: 'ASSET', debit_sen: dr, credit_sen: cr,
  party_type: null, party_code: null, party_name: null, notes: null, posted: true, reversed: false, reversed_by_je: null, ...over,
});

const LEDGER: Row[] = [
  line(1, 'JE-1', '2026-09-30', '310', 500, 0),
  line(2, 'JE-1', '2026-09-30', '100', 0, 500),
  line(9, 'JE-2', '2026-10-05', '900', 80, 0, { notes: 'rent' }),
  line(3, 'JE-2', '2026-10-05', '310', 0, 80),
  line(4, 'JE-3', '2026-10-06', '300', 70, 0),
  line(5, 'JE-3', '2026-10-06', '500', 0, 70),
  line(6, 'JE-4', '2026-10-07', '310', 9_000, 0, { reversed: true, reversed_by_je: 'x' }),
  line(7, 'JE-5', '2026-11-02', '310', 0, 9_000, { reversed_by_je: 'y' }),
  line(8, 'JE-6', '2026-10-08', '310', 4_000, 0, { posted: false }),
  line(10, 'JE-7', '2026-10-09', '310', 6_000, 0, { company_id: 2 }),
  line(11, 'JE-8', '2026-12-31', '310', 25, 0, { reversed: null }),
];
const world = () => fakeSb({ v_gl_entries: LEDGER.map((r) => ({ ...r })) });
const net = (sums: readonly LedgerSum[]) => Object.fromEntries(sums.map((s) => [s.code, s.drSen - s.crSen]));

describe('ledgerSums / ledgerMonthSums', () => {
  test('what the books count, by account: no pair, no draft, not the other company, a NULL flag counts', async () => {
    const sb = world();
    const all = await ledgerSums(sb, CO, null, null);
    if (!all.ok) throw new Error(all.reason);
    expect(net(all.sums)).toEqual({ 100: -500, 300: 70, 310: 445, 500: -70, 900: 80 });
    const oct = await ledgerSums(sb, CO, '2026-10-01', '2026-10-31');
    expect(oct.ok && net(oct.sums)).toEqual({ 300: 70, 310: -80, 500: -70, 900: 80 });
    expect(await netBefore(sb, CO, new Set(['310', '320']), '2026-10-01')).toEqual({ ok: true, before: new Map([['310', 500]]) });
  });

  test('an open end is left out of the question, not sent as a value', async () => {
    const sb = world();
    await ledgerSums(sb, CO, null, '2026-10-31');
    expect(sb.rpcCalls).toEqual([{ fn: 'acc_gl_sums', args: { p_company_id: CO, p_by_month: false, p_to: '2026-10-31' } }]);
  });

  test('whole months added up in memory are the same sums; a range that cuts a month is refused', async () => {
    const sb = world();
    const months = await ledgerMonthSums(sb, CO, null, null);
    if (!months.ok) throw new Error(months.reason);
    for (const [from, to] of [[null, null], ['2026-10-01', '2026-10-31'], [null, '2026-10-31'], ['2026-10-01', null], ['2026-09-01', '2026-11-30']] as const) {
      expect(sumsOfWholeMonths(months.sums, from, to), `${from} to ${to}`).toEqual(await ledgerSums(sb, CO, from, to));
    }
    expect(sumsOfWholeMonths(months.sums, '2026-10-02', '2026-10-31').ok).toBe(false);
    expect(sumsOfWholeMonths(months.sums, '2026-10-01', '2026-10-30').ok).toBe(false);
  });

  test('a database that fails, or answers something else, is an error, never an empty ledger', async () => {
    const down = { rpc: async () => ({ data: null, error: { message: 'canceling statement due to statement timeout' } }) };
    expect(await ledgerSums(down, CO, null, null)).toEqual({ ok: false, reason: 'canceling statement due to statement timeout' });
    const odd = { rpc: async () => ({ data: null, error: null }) };
    expect((await ledgerSums(odd, CO, null, null)).ok).toBe(false);
    expect((await cashLines(odd, CO, ['310'], '2026-10-01', '2026-10-31')).ok).toBe(false);
  });
});

describe('cashLines', () => {
  test('every counted line of a journal that touches one of the accounts, in line_id order, over the stretches', async () => {
    const sb = world();
    const r = await cashLines(sb, CO, ['310'], '2026-10-01', '2026-12-31');
    if (!r.ok) throw new Error(r.reason);
    expect(r.lines.map((l) => l.line_id)).toEqual(['l-003', 'l-009', 'l-011']);
    expect(sb.rpcCalls).toHaveLength(3);
  });

  test('a month is one read and a year twelve, so eight months opened at once are eight reads', async () => {
    for (const [from, to, reads] of [['2026-10-01', '2026-10-31', 1], ['2028-02-01', '2028-02-29', 1], ['2026-01-01', '2026-12-31', 12], ['2024-01-01', '2026-12-31', 12]] as const) {
      const sb = world();
      expect((await cashLines(sb, CO, ['310'], from, to)).ok).toBe(true);
      expect(sb.rpcCalls, `${from} to ${to}`).toHaveLength(reads);
    }
  });

  test('an account code with a quote or a comma reaches the database as one value', async () => {
    const sb = world();
    await cashLines(sb, CO, ['3"1,0', '310'], '2026-10-05', '2026-10-05');
    expect(sb.rpcCalls[0]!.args!.p_codes).toBe('{"3\\"1,0","310"}');
  });
});

describe('stretchesOf', () => {
  const daysOf = (s: { from: string; to: string }): string[] => {
    const out: string[] = [];
    for (let t = Date.parse(`${s.from}T00:00:00Z`); t <= Date.parse(`${s.to}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
    return out;
  };

  test('at most twelve, together every day of the range once and no other', () => {
    for (const [from, to] of [['2026-10-05', '2026-10-05'], ['2026-10-01', '2026-10-02'], ['2026-10-01', '2026-10-31'], ['2028-02-01', '2028-02-29'], ['2025-12-15', '2026-12-31'], ['2019-09-26', '2026-12-31']] as const) {
      const got = stretchesOf(from, to);
      expect(got.length).toBeLessThanOrEqual(12);
      expect(got.flatMap(daysOf), `${from} to ${to}`).toEqual(daysOf({ from, to }));
      const months = stretchesOf(from, to, 31);
      expect(months.length).toBeLessThanOrEqual(12);
      expect(months.flatMap(daysOf), `${from} to ${to}, by month`).toEqual(daysOf({ from, to }));
    }
    expect(stretchesOf('2026-10-02', '2026-10-01')).toEqual([]);
  });
});

describe('a read that cannot hold every line', () => {
  const page = (from: string, after: string | null) => {
    const start = after === null ? 0 : Number(after.slice(-7)) + 1;
    return { data: Array.from({ length: PAGE }, (_, i) => ({ line_id: `${from}-${String(start + i).padStart(7, '0')}` })), error: null };
  };

  test('a paged read cut at the limit is an error with the sentence, and a complete one is itself', async () => {
    const cut = await wholeRead(paginateAll((from, to) => Promise.resolve({ data: Array.from({ length: to - from + 1 }, () => 1), error: null })));
    expect(cut.error).toEqual({ message: LEDGER_TOO_LONG });
    expect(await wholeRead(paginateAll(() => Promise.resolve({ data: [1, 2], error: null })))).toEqual({ data: [1, 2], error: null });
  });

  test('one stretch longer than the limit is refused', async () => {
    expect(await ledgerLines('2026-10-01', '2026-10-01', async (s, after) => page(s.from, after))).toEqual({ ok: false, reason: LEDGER_TOO_LONG });
  });

  test('stretches that each fit but together do not are refused too', async () => {
    const pages = LEDGER_LINE_LIMIT / PAGE / 10;
    const tenth = (s: { from: string }, after: string | null) => {
      const p = page(s.from, after);
      return Promise.resolve(p.data[0]!.line_id.endsWith(String(pages * PAGE).padStart(7, '0')) ? { data: [], error: null } : p);
    };
    expect(await ledgerLines('2026-01-01', '2026-12-31', tenth)).toEqual({ ok: false, reason: LEDGER_TOO_LONG });
    const five = await ledgerLines('2026-01-01', '2026-01-05', tenth);
    expect(five.ok && five.lines).toHaveLength(LEDGER_LINE_LIMIT / 2);
    const cash = { rpc: async (_fn: string, a: Record<string, unknown>) => ({ data: Array.from({ length: LEDGER_LINE_LIMIT / 10 }, (_, i) => ({ line_id: `${String(a.p_from)}-${i}` })), error: null }) };
    expect(await cashLines(cash, CO, ['310'], '2026-01-01', '2026-12-31')).toEqual({ ok: false, reason: LEDGER_TOO_LONG });
  });
});
