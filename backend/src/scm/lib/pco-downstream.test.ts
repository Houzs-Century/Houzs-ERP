import { describe, expect, test } from 'vitest';
import { pcoHasDownstream, liveReceivesForPcos, LIVE } from './pco-downstream';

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
      order() { return builder; },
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

describe('liveReceivesForPcos (list/detail lock, 2990-PCO-2610-001 on 2990-PCR-2611-004)', () => {
  const tables = () => ({
    purchase_consignment_receives: [
      { id: 'r-4', receive_number: 'PCR-004', purchase_consignment_order_id: 'pco-3', status: 'POSTED', company_id: 2 },
      { id: 'r-x', receive_number: 'PCR-X', purchase_consignment_order_id: 'pco-1', status: 'POSTED', company_id: 9 },
    ],
    purchase_consignment_order_items: [
      { id: 'o1-1', purchase_consignment_order_id: 'pco-1', company_id: 2 },
      { id: 'o3-1', purchase_consignment_order_id: 'pco-3', company_id: 2 },
    ],
    purchase_consignment_receive_items: [
      { id: 'ri-1', pc_receive_id: 'r-4', pc_order_item_id: 'o1-1', company_id: 2 },
      { id: 'ri-2', pc_receive_id: 'r-4', pc_order_item_id: 'o3-1', company_id: 2 },
    ],
  });
  const scope2 = <Q,>(q: Q): Q => (q as unknown as { eq(c: string, v: unknown): Q }).eq('company_id', 2);

  test('a PC Order received only through a receive line counts as received', async () => {
    const r = await liveReceivesForPcos(fakeSb(tables()), scope2, ['pco-1', 'pco-3']);
    expect(r.error).toBeNull();
    expect(r.data.map((x) => x.receive_number)).toEqual(['PCR-004']);
    expect(r.data[0]!.pcoIds.sort()).toEqual(['pco-1', 'pco-3']);
  });

  test("another company's receive never counts", async () => {
    const r = await liveReceivesForPcos(fakeSb(tables()), scope2, ['pco-1']);
    expect(r.data.map((x) => x.id)).toEqual(['r-4']);
  });

  test('a cancelled receive is returned but is not live', async () => {
    const t = tables();
    t.purchase_consignment_receives[0]!.status = 'CANCELLED';
    const r = await liveReceivesForPcos(fakeSb(t), scope2, ['pco-1']);
    expect(r.data.filter((x) => LIVE(x.status))).toEqual([]);
  });
});
