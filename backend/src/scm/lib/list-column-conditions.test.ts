import { describe, expect, it } from 'vitest';
import { orTerms } from './fake-postgrest';
import { listConditionOr, readListConditions, type ConditionTarget } from './list-column-conditions';
import { DO_CONDITION_TARGETS, filterDoList, readDoListParams } from './do-list-read';
import { filterGrnList, readGrnListFilters } from './grn-list-read';
import { filterPiList, readPiListFilters } from './pi-list-read';
import { filterPoList, readPoListFilters } from './po-list-read';
import { filterSiList, readSiListFilters } from './si-list-read';
import { CN_CONDITION_TARGETS, CO_CONDITION_TARGETS, CR_CONDITION_TARGETS } from './consignment-list-conditions';

const M = '\u0001';
type Row = Record<string, unknown>;
const ctx = { get: (k: string) => (k === 'companyId' ? 1 : undefined) } as { get(key: string): unknown };

function matching(rows: Row[], targets: Record<string, ConditionTarget>, cols: Record<string, string[]>, key: string): string[] {
  const tests = readListConditions(JSON.stringify(cols), targets)
    .map(({ target, cond }) => listConditionOr(target, cond))
    .filter((x): x is string => x !== null)
    .map((expr) => orTerms(expr));
  return rows.filter((r) => tests.every((t) => t.some((f) => f(r)))).map((r) => String(r[key]));
}

const DOS: Row[] = [
  { do_number: 'HC-DO-2612-001', do_date: '2026-12-01', customer_delivery_date: '2027-01-05', debtor_name: 'Alice Tan' },
  { do_number: 'HC-DO-2612-030', do_date: '2026-12-09', customer_delivery_date: '2026-12-20', debtor_name: 'Bob Lim' },
  { do_number: 'HC-DO-2612-266', do_date: '2026-12-10', customer_delivery_date: null, debtor_name: 'Chen' },
  { do_number: 'HC-DO-2611-300', do_date: '2026-11-28', customer_delivery_date: '2026-12-02', debtor_name: 'Dina' },
];

describe('column conditions on every server-paged list', () => {
  it('Find reaches a delivery order that is not on the loaded page (2026-12-10: "2612-266" showed 0 of 1,674)', () => {
    expect(matching(DOS, DO_CONDITION_TARGETS, { do_number: [`${M}docFind:2612-266`] }, 'do_number')).toEqual(['HC-DO-2612-266']);
  });
  it('Range keeps the shape between the ends', () => {
    expect(matching(DOS, DO_CONDITION_TARGETS, { do_number: [`${M}docRange:HC-DO-2612-001..HC-DO-2612-030`] }, 'do_number'))
      .toEqual(['HC-DO-2612-001', 'HC-DO-2612-030']);
  });
  it('the DO Date column filters the DO date, not the delivery date', () => {
    expect(matching(DOS, DO_CONDITION_TARGETS, { do_date: [`${M}dateRange:2026-12-01..2026-12-31`] }, 'do_number'))
      .toEqual(['HC-DO-2612-001', 'HC-DO-2612-030', 'HC-DO-2612-266']);
    expect(matching(DOS, DO_CONDITION_TARGETS, { delivery_date: [`${M}dateRange:2026-12-01..2026-12-31`] }, 'do_number'))
      .toEqual(['HC-DO-2612-030', 'HC-DO-2611-300']);
  });
  it('contains runs on a text column, case ignored', () => {
    expect(matching(DOS, DO_CONDITION_TARGETS, { debtor_name: [`${M}textContains:LIM`] }, 'do_number')).toEqual(['HC-DO-2612-030']);
  });
  it('a document column with an AutoCount number matches either one', () => {
    const rows: Row[] = [{ po_number: 'HC-PO-2612-005', linked_ac_docno: 'PO-009100' }, { po_number: 'HC-PO-2612-006', linked_ac_docno: null }];
    const targets = { po_number: { kind: 'doc', cols: ['po_number', 'linked_ac_docno'] } } as const;
    expect(matching(rows, targets, { po_number: [`${M}docFind:9100`] }, 'po_number')).toEqual(['HC-PO-2612-005']);
    expect(matching(rows, targets, { po_number: [`${M}docFind:2612-006`] }, 'po_number')).toEqual(['HC-PO-2612-006']);
  });
  it('a condition a column does not take, an unknown column or a malformed param is dropped, never read as no rows', () => {
    expect(readListConditions(JSON.stringify({ amount: [`${M}numRange:1..2`] }), DO_CONDITION_TARGETS)).toEqual([]);
    expect(readListConditions(JSON.stringify({ do_date: [`${M}textContains:x`] }), DO_CONDITION_TARGETS)).toEqual([]);
    expect(readListConditions(JSON.stringify({ constructor: [`${M}docFind:1`] }), DO_CONDITION_TARGETS)).toEqual([]);
    expect(readListConditions('not json', DO_CONDITION_TARGETS)).toEqual([]);
    expect(readListConditions(JSON.stringify({ debtor_name: ['Alice Tan'] }), DO_CONDITION_TARGETS)).toEqual([]);
  });
  it('every consignment list takes its own number and date', () => {
    for (const [targets, doc, date] of [[CN_CONDITION_TARGETS, 'do_number', 'do_date'], [CO_CONDITION_TARGETS, 'doc_no', 'so_date'], [CR_CONDITION_TARGETS, 'return_number', 'return_date']] as const) {
      expect(targets[doc]?.kind).toBe('doc');
      expect(targets[date]?.kind).toBe('date');
    }
  });
});

function recorder() {
  const calls: Array<{ m: string; a: unknown; b: unknown }> = [];
  const self: Record<string, unknown> = {};
  for (const m of ['in', 'eq', 'or', 'gte', 'lte', 'order', 'gt', 'is', 'not', 'filter'] as const) {
    self[m] = (a: unknown, b?: unknown) => {
      calls.push({ m, a, b });
      return self;
    };
  }
  return { self, calls };
}

describe('each list read ANDs the conditions onto its company-scoped query', () => {
  const cols = (key: string) => (k: string) => (k === 'cols' ? JSON.stringify({ [key]: [`${M}docFind:2612-266`] }) : undefined);
  const cases: Array<[string, string, (self: unknown) => void]> = [
    ['DO', 'do_number', (s) => filterDoList(s, readDoListParams(cols('do_number')), ctx, null)],
    ['SI', 'invoice_number', (s) => filterSiList(s, readSiListFilters(cols('invoice_number')), ctx, null)],
    ['GRN', 'grn_number', (s) => filterGrnList(s, readGrnListFilters(cols('grn_number')), ctx)],
    ['PI', 'invoice_number', (s) => filterPiList(s, readPiListFilters(cols('invoice_number')), ctx)],
    ['PO', 'po_number', (s) => filterPoList(s, readPoListFilters(cols('po_number')), ctx, new Set())],
  ];
  for (const [name, col, run] of cases) {
    it(name, () => {
      const { self, calls } = recorder();
      run(self);
      expect(calls.some((c) => c.m === 'eq' && c.a === 'company_id' && c.b === 1)).toBe(true);
      const or = calls.find((c) => c.m === 'or' && String(c.a).startsWith(`${col}.imatch.`));
      expect(or, `${name} sends the Find`).toBeDefined();
    });
  }
});
