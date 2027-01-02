import { describe, expect, it } from 'vitest';
import { roomStatus, roomText, USUAL_MAX_SETS } from '../../../../shared/src/lib/fleet-day/lorry-room';
import type { PlanningOrder } from '../../../../shared/src/lib/fleet-day/types';
import { DEFAULT_CAPACITY } from './capacity-pack';
import { countDoors, goodsKeyOf, lorryRoomOf, type GoodsKey } from './lorry-room';
import type { SetLine } from './set-count';

const LORRY = { id: 'l1', plate: 'VAA 1', max_sets: null, max_stops: null, capacity_layer: 'SETS' as const };
const row = (rowType: PlanningOrder['row_type'], order: Partial<PlanningOrder>) =>
  ({ rowType, order: { row_type: rowType, so_doc_no: 'SO-1', address: null, postcode: null, delivery_orders: [], ...order } as PlanningOrder });
const so = (doc: string, address: string, extra: Partial<PlanningOrder> = {}) =>
  row('so', { so_doc_no: doc, address, delivery_orders: [{ id: `do-${doc}`, do_number: doc, status: 'DISPATCHED' }], ...extra });
const goods = (entries: Array<[GoodsKey, SetLine[]]>) => new Map(entries);
const bed: SetLine = { category: 'BEDFRAME', qty: 1 }, matt: SetLine = { category: 'MATTRESS', qty: 1 };
const sofa = (qty: number): SetLine => ({ category: 'SOFA', qty });

describe('lorryRoomOf', () => {
  it('counts sets per order from the delivery order and orders at one address as one stop', () => {
    const r = lorryRoomOf(LORRY, [so('A', '1, Jalan X'), so('B', '1 Jalan X.'), so('C', '9 Jalan Y')],
      goods([['do:do-A', [bed, matt]], ['do:do-B', [sofa(3)]], ['do:do-C', [matt, matt]]]), false);
    expect(r).toMatchObject({ sets: 6, stops: 2, maxSets: 10, maxStops: 6 });
    expect(roomText(r)).toBe('Room for 4 sets and 4 stops');
  });

  it('takes one customer at one postcode as one door even when the address is typed two ways', () => {
    const at = (doc: string, address: string, phone: string | null, postcode: string) => so(doc, address, { phone, postcode }).order;
    expect(countDoors([at('A', '1 Jalan X', '+60 12-345 6789', '43000'), at('B', 'No 1, Jln X', '0123456789', '43000')])).toBe(1);
    expect(countDoors([at('A', '1 Jalan X', '0123456789', '43000'), at('B', '8 Jalan Z', '0123456789', '50000')])).toBe(2);
    expect(countDoors([at('A', '1 Jalan X', null, '43000'), at('B', '2 Jalan X', null, '43000')])).toBe(2);
  });

  it('counts a frame and its mattress once when the order is on two delivery orders', () => {
    const part = (id: string) => so('A', '1 Jalan X', { split_part: 'do', row_do_id: id, row_key: `A#${id}` });
    expect(lorryRoomOf(LORRY, [part('d1'), part('d2')], goods([['do:d1', [bed]], ['do:d2', [matt]]]), false)).toMatchObject({ sets: 1, stops: 1 });
  });

  it('keeps space for a supplier pickup and a stop for a service job', () => {
    const r = lorryRoomOf(LORRY, [row('dp', { dp_job_type: 'SUPPLIER_PICKUP' }), row('assr', {})], new Map(), false);
    expect(r).toMatchObject({ sets: 4, keptSets: 4, stops: 3, jobsWithoutItems: 1 });
  });

  it('does not claim room on a project, transfer, workshop or off-road day', () => {
    for (const other of [row('project', {}), row('dp', { dp_job_type: 'TRANSFER' }), row('dp', { dp_job_type: 'LORRY_SERVICE' })]) {
      expect(roomStatus(lorryRoomOf(LORRY, [other], new Map(), false))).toBe('not_counted');
    }
    expect(roomStatus(lorryRoomOf(LORRY, [], new Map(), true))).toBe('off');
  });

  it('uses the lorry own limits, and drops the sets limit on a lorry that fills by value', () => {
    const load = goods([['do:do-A', [sofa(5)]]]);
    expect(roomText(lorryRoomOf({ ...LORRY, max_sets: 5 }, [so('A', 'x')], load, false))).toBe('Full for the day');
    expect(roomText(lorryRoomOf({ ...LORRY, max_sets: 3, max_stops: 0 }, [so('A', 'x')], load, false))).toBe('Over by 2 sets and 1 stop');
    expect(roomText(lorryRoomOf({ ...LORRY, capacity_layer: 'REVENUE' }, [so('A', 'x')], load, false))).toBe('Room for 5 stops');
  });

  it('reads the goods from the part of the order the row stands for', () => {
    expect(goodsKeyOf(so('A', 'x').order)).toBe('do:do-A');
    expect(goodsKeyOf(so('A', 'x', { split_part: 'balance' }).order)).toBe('balance:A');
    expect(goodsKeyOf(so('A', 'x', { delivery_orders: [] }).order)).toBe('so:A');
  });

  it('shows the same usual sets limit as the delivery proposals', () => {
    expect(USUAL_MAX_SETS).toBe(DEFAULT_CAPACITY.defaultMaxSets);
  });
});
