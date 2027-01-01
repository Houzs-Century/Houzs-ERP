import { describe, expect, it } from 'vitest';
import { fakeSb, type Row } from '../scm/lib/fake-postgrest';
import { chunkIn } from '../scm/lib/paginate-all';
import { BANK_CARD_TABLE, loadBankCardKeys } from './bank-card-settled';
import { MONEY_AT_TABLE, loadMoneyAtRows } from './money-at-company-keys';
import { loadSettledKeysFor } from './settled-keys';

type Sb = ReturnType<typeof fakeSb>;
type Payment = { source: string; id: string };
const CO = 1;
const OTHER = 2;
const SERVER_ROW_LIMIT = 1000;

const idOf = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const sopay = (n: number): Payment => ({ source: 'SOPAY', id: idOf(n) });
const sipay = (n: number): Payment => ({ source: 'SIPAY', id: idOf(n) });
const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

const takenInReverseIdOrder = (payments: Payment[], company = CO, firstId = 1): Row[] => payments.map((p, i) => ({
  id: firstId + payments.length - i, company_id: company, payment_source: p.source, payment_id: p.id,
}));

function world(rows: Row[]) {
  const sb = fakeSb({
    [BANK_CARD_TABLE]: rows.map((r) => ({ ...r })), [MONEY_AT_TABLE]: rows.map((r) => ({ ...r })), acc_settlement_matches: [],
  }, {}, [], [], SERVER_ROW_LIMIT);
  return { sb, requests: (table: string) => sb.reads.filter((r) => r.table === table).length };
}

async function askedByIdAsBefore(sb: Sb, table: string, payments: Payment[]): Promise<Row[]> {
  const idsBySource = new Map<string, Set<string>>();
  for (const p of payments) {
    const ids = idsBySource.get(p.source) ?? new Set<string>();
    ids.add(String(p.id));
    idsBySource.set(p.source, ids);
  }
  const reads = await Promise.all([...idsBySource].map(([source, ids]) => chunkIn<Row>([...ids], (batch, f, t) => sb
    .from(table).select('*')
    .eq('company_id', CO).eq('payment_source', source).in('payment_id', batch)
    .order('id').range(f, t))));
  return reads.flatMap((r) => r.data);
}

const ASKED: Payment[] = [...upTo(1300).map(sopay), ...upTo(250).map(sipay), ...upTo(40).map(sopay)];
const HELD: Payment[] = [sopay(0), sipay(0), sopay(199), sopay(200), sopay(1299), sipay(249), sopay(5), sopay(6)];
const NOT_ASKED: Payment[] = [sopay(5000), sipay(251)];

const CASES: Array<[name: string, asked: Payment[], rows: Row[]]> = [
  ['1,550 payments, a few taken, the same id in both sources', ASKED, takenInReverseIdOrder([...HELD, ...NOT_ASKED])],
  ['rows of another company', ASKED, [...takenInReverseIdOrder(HELD), ...takenInReverseIdOrder([sopay(7), sipay(8), ...upTo(900).map((n) => sopay(300 + n))], OTHER, 5000)]],
  ['nothing taken', ASKED, []],
  ['999 rows, one short of a page', ASKED, takenInReverseIdOrder([...upTo(900).map(sopay), ...upTo(99).map(sipay)])],
  ['exactly 1,000 rows', ASKED, takenInReverseIdOrder([...upTo(900).map(sopay), ...upTo(100).map(sipay)])],
  ['1,550 rows, more than the server sends at once', ASKED, takenInReverseIdOrder([...upTo(1300).map(sopay), ...upTo(250).map(sipay)])],
  ['a few payments', [sopay(1), sopay(2)], takenInReverseIdOrder([sopay(2), sopay(3)])],
  ['no payment', [], takenInReverseIdOrder(HELD)],
];

describe('which of these payments are taken', () => {
  it.each(CASES)('answers what asking by id answered, in the same order: %s', async (_name, asked, rows) => {
    const before = world(rows);
    const after = world(rows);
    const cards = await loadBankCardKeys(after.sb, CO, asked);
    const held = await loadMoneyAtRows(after.sb, CO, asked);
    if (!cards.ok || !held.ok) throw new Error('the read failed');
    const keysOf = (list: Row[]) => list.map((r) => `${r.payment_source}:${r.payment_id}`);
    expect([...cards.keys]).toEqual(keysOf(await askedByIdAsBefore(before.sb, BANK_CARD_TABLE, asked)));
    const oldRows = await askedByIdAsBefore(before.sb, MONEY_AT_TABLE, asked);
    expect([...held.rows.values()]).toEqual(oldRows);
    expect([...held.rows.keys()]).toEqual(keysOf(oldRows));
  });

  it('asks once for a long list, where asking by id took nine requests', async () => {
    const before = world(takenInReverseIdOrder(HELD));
    await askedByIdAsBefore(before.sb, BANK_CARD_TABLE, ASKED);
    expect(before.requests(BANK_CARD_TABLE)).toBe(9);
    const after = world(takenInReverseIdOrder(HELD));
    const settled = await loadSettledKeysFor(after.sb, CO, ASKED);
    expect(settled).toEqual({ ok: true, keys: new Set(HELD.map((p) => `${p.source}:${p.id}`)) });
    expect([after.requests(BANK_CARD_TABLE), after.requests(MONEY_AT_TABLE)]).toEqual([1, 1]);
  });

  it('still asks by id for a short list', async () => {
    const { sb, requests } = world(takenInReverseIdOrder(HELD));
    await loadBankCardKeys(sb, CO, [sopay(1), sopay(2)]);
    expect(requests(BANK_CARD_TABLE)).toBe(1);
  });

  it('a failed read is an error, never an empty answer', async () => {
    const { sb: broken } = world([]);
    const query = broken.from(BANK_CARD_TABLE);
    query.range = () => Promise.resolve({ data: null, error: { message: 'no answer' } });
    broken.from = () => query;
    expect(await loadBankCardKeys(broken, CO, ASKED)).toEqual({ ok: false, reason: 'card payments the bank took in: no answer' });
    expect(await loadMoneyAtRows(broken, CO, ASKED)).toEqual({ ok: false, reason: 'money another company holds: no answer' });
  });
});
