import { describe, expect, test } from 'vitest';
import { soDocNosTouchedByReturn } from './delivery-return-sos';

type Row = Record<string, unknown>;
function fakeSb(tables: Record<string, Row[]>, failTable: string | null) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
    const result = () => (table === failTable ? { data: null, error: { message: 'boom' } } : { data: rows(), error: null });
    const builder: Record<string, unknown> = {
      select() { return builder; },
      eq(col: string, val: unknown) { filters.push((r) => String(r[col]) === String(val)); return builder; },
      in(col: string, vals: unknown[]) { filters.push((r) => vals.map(String).includes(String(r[col]))); return builder; },
      range() { return builder; },
      maybeSingle() {
        const r = result();
        return Promise.resolve(r.error ? r : { data: r.data![0] ?? null, error: null });
      },
      then(resolve: (v: unknown) => unknown) { return Promise.resolve(result()).then(resolve); },
    };
    return builder;
  };
  return { from } as never;
}

const tables = {
  delivery_returns: [{ id: 'dr-1', delivery_order_id: 'do-a' }],
  delivery_return_items: [
    { id: 'rl-1', delivery_return_id: 'dr-1', do_item_id: 'dl-a1' },
    { id: 'rl-2', delivery_return_id: 'dr-1', do_item_id: 'dl-b1' },
  ],
  delivery_order_items: [
    { id: 'dl-a1', delivery_order_id: 'do-a', so_item_id: 'sl-a' },
    { id: 'dl-b1', delivery_order_id: 'do-b', so_item_id: 'sl-b' },
  ],
  delivery_orders: [
    { id: 'do-a', so_doc_no: 'SO-A' },
    { id: 'do-b', so_doc_no: 'SO-B' },
  ],
  mfg_sales_order_items: [
    { id: 'sl-a', doc_no: 'SO-A' },
    { id: 'sl-b', doc_no: 'SO-B' },
  ],
};

describe('soDocNosTouchedByReturn', () => {
  /* A return merged from DO-A (SO-A) and DO-B (SO-B) names only DO-A on its
     header. SO-B must be re-synced too, or it stays DELIVERED while it owes the
     returned qty again. */
  test('a return merged from 2 DOs re-syncs BOTH orders', async () => {
    expect(await soDocNosTouchedByReturn(fakeSb(tables, null), 'dr-1')).toEqual(['SO-A', 'SO-B']);
  });

  test('a failed read throws instead of reading as "no orders"', async () => {
    await expect(soDocNosTouchedByReturn(fakeSb(tables, 'delivery_order_items'), 'dr-1')).rejects.toThrow('delivery_order_items');
  });
});
