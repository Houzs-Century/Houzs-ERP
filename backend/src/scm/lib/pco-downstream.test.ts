import { describe, expect, test } from 'vitest';
import { pcoHasDownstream } from './pco-downstream';

type Row = Record<string, unknown>;
function fakeSb(tables: Record<string, Row[]>) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let wantCount = false;
    const builder: Record<string, unknown> = {
      select(_c?: string, opts?: { count?: string }) { wantCount = !!opts?.count; return builder; },
      eq(col: string, val: unknown) { filters.push((r) => String(r[col]) === String(val)); return builder; },
      neq(col: string, val: unknown) { filters.push((r) => String(r[col]) !== String(val)); return builder; },
      in(col: string, vals: unknown[]) { filters.push((r) => vals.map(String).includes(String(r[col]))); return builder; },
      range() { return builder; },
      then(resolve: (v: unknown) => unknown) {
        const rs = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
        return Promise.resolve(wantCount ? { data: null, count: rs.length, error: null } : { data: rs, error: null }).then(resolve);
      },
    };
    return builder;
  };
  return { from } as never;
}

describe('pcoHasDownstream', () => {
  /* One receive covering PCO-A and PCO-B names only PCO-A on its header. PCO-B
     must still be locked through the receive's lines. */
  test('a receive covering 2 PC Orders locks the SECOND through its lines', async () => {
    const tables = {
      purchase_consignment_receives: [{ id: 'r-1', purchase_consignment_order_id: 'pco-a', status: 'POSTED' }],
      purchase_consignment_order_items: [
        { id: 'oa-1', purchase_consignment_order_id: 'pco-a' },
        { id: 'ob-1', purchase_consignment_order_id: 'pco-b' },
      ],
      purchase_consignment_receive_items: [
        { id: 'ri-1', pc_receive_id: 'r-1', pc_order_item_id: 'oa-1' },
        { id: 'ri-2', pc_receive_id: 'r-1', pc_order_item_id: 'ob-1' },
      ],
    };
    expect((await pcoHasDownstream(fakeSb(tables), 'pco-a'))?.error).toBe('pco_has_downstream');
    expect((await pcoHasDownstream(fakeSb(tables), 'pco-b'))?.error).toBe('pco_has_downstream');

    tables.purchase_consignment_receives[0]!.status = 'CANCELLED';
    expect(await pcoHasDownstream(fakeSb(tables), 'pco-b')).toBeNull();
  });

  test('an untouched PC Order is free', async () => {
    expect(await pcoHasDownstream(fakeSb({}), 'pco-a')).toBeNull();
  });
});
