import { describe, expect, test } from 'vitest';
import { loadDoLineSoFacts } from '../src/scm/lib/do-line-so-facts';

const c = { get: (k: string) => (k === 'companyId' ? 2 : undefined) } as never;

type Row = Record<string, unknown>;

function db(tables: Record<string, Row[]>, failing?: string) {
  const scoped: string[] = [];
  const sb = {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      const q = {
        select: () => q,
        in: (col: string, values: unknown[]) => { filters.push((r) => values.includes(r[col])); return q; },
        eq: (col: string, value: unknown) => {
          if (col === 'company_id') scoped.push(table);
          filters.push((r) => r[col] === value);
          return q;
        },
        then: (resolve: (v: unknown) => unknown) => resolve(table === failing
          ? { data: null, error: { message: 'boom' } }
          : { data: (tables[table] ?? []).filter((r) => filters.every((f) => f(r))), error: null }),
      };
      return q;
    },
  };
  return { sb, scoped };
}

const tables = {
  mfg_sales_order_items: [{ id: 's1', remark: 'DC-209 LB', company_id: 2 }],
  purchase_order_items: [
    { so_item_id: 's1', purchase_order_id: 'p1', company_id: 2 },
    { so_item_id: 's1', purchase_order_id: 'p2', company_id: 2 },
    { so_item_id: 's1', purchase_order_id: 'p3', company_id: 1 },
  ],
  purchase_orders: [
    { id: 'p1', po_number: 'PO-LIVE', status: 'SUBMITTED', company_id: 2 },
    { id: 'p2', po_number: 'PO-DEAD', status: 'CANCELLED', company_id: 2 },
    { id: 'p3', po_number: 'PO-OTHER-COMPANY', status: 'SUBMITTED', company_id: 1 },
  ],
};

describe('loadDoLineSoFacts', () => {
  test('returns the SO remark and live PO numbers of the active company only', async () => {
    const { sb, scoped } = db(tables);
    const got = await loadDoLineSoFacts(sb, c, ['s1']);
    expect(got.error).toBeNull();
    if (got.error === null) expect(got.bySoItem.get('s1')).toEqual({ remark: 'DC-209 LB', poNumbers: ['PO-LIVE'] });
    expect(scoped).toEqual(['mfg_sales_order_items', 'purchase_order_items', 'purchase_orders']);
  });

  test('a failed read is an error, never a line with no remark', async () => {
    const got = await loadDoLineSoFacts(db(tables, 'mfg_sales_order_items').sb, c, ['s1']);
    expect(got.error).toContain('boom');
  });
});
