import { describe, expect, it } from 'vitest';
import type { PlanningOrder } from './delivery-planning-queries';
import type { AssignedTrip } from './delivery-zones-queries';
import { dayPlanRows, runReasons } from './next-day-plan';

const DAY = '2026-12-29';
const LIVE = [{ id: 'do-1', do_number: 'DO-1', status: 'LOADED' }];
const row = (doc: string, over: Partial<PlanningOrder> = {}): PlanningOrder => ({
  row_type: 'so', so_doc_no: doc, delivery_state: 'PENDING_SCHEDULE', amended_delivery_date: DAY, split_part: null,
  warehouse_id: 'W1', warehouse_name: 'Balakong', warehouse_code: null, delivery_orders: LIVE, arrangement_stage: 'PENDING_TIME', trip_id: null, ...over,
}) as unknown as PlanningOrder;

describe('dayPlanRows', () => {
  it('takes only sales orders a planner dated for the day', () => {
    const r = dayPlanRows([
      row('SO-1'), row('SO-OTHER-DAY', { amended_delivery_date: '2026-12-30' }), row('SO-CUSTOMER-DATE', { amended_delivery_date: null, customer_delivery_date: DAY }),
      row('CASE', { row_type: 'assr' }), row('DONE', { delivery_state: 'DELIVERED' }),
    ], DAY);
    expect(r.rows.map((o) => o.so_doc_no)).toEqual(['SO-1']);
  });

  it('counts an order on a run, and never plans it again', () => {
    const r = dayPlanRows([row('SO-1'), row('SO-2', { trip_id: 't1', arrangement_stage: 'TIME_ARRANGED' })], DAY);
    expect([r.rows.length, r.onLorry]).toEqual([1, 1]);
  });

  it('plans an order with no usable delivery order, and names it', () => {
    const draft = [{ id: 'd', do_number: 'D', status: 'DRAFT' }];
    const r = dayPlanRows([row('SO-1'), row('SO-NONE', { delivery_orders: [] }), row('SO-DRAFT', { delivery_orders: draft }), row('SO-BAL', { split_part: 'balance' })], DAY);
    expect(r.warehouses[0]?.docNos).toEqual(['SO-1', 'SO-BAL', 'SO-DRAFT', 'SO-NONE']);
    expect([...r.noDeliveryOrder].sort()).toEqual(['SO-BAL', 'SO-DRAFT', 'SO-NONE']);
  });

  it('plans both companies\' orders at one building together', () => {
    const r = dayPlanRows([row('SO-1'), row('SO-B', { warehouse_id: 'W9', warehouse_name: 'BALAKONG ' })], DAY);
    expect(r.warehouses).toEqual([{ id: 'W1', ids: ['W1', 'W9'], label: 'Balakong', docNos: ['SO-1', 'SO-B'] }]);
  });

  it('keeps warehouses apart, busiest first, a split order once', () => {
    const r = dayPlanRows([
      row('SO-P', { warehouse_id: 'W2', warehouse_name: 'Penang' }),
      row('SO-1', { split_part: 'do', row_do_id: 'a' }), row('SO-1', { split_part: 'do', row_do_id: 'b' }), row('SO-2'), row('SO-X', { warehouse_id: null }),
    ], DAY);
    expect(r.warehouses.map((w) => [w.id, w.docNos])).toEqual([['W1', ['SO-1', 'SO-2']], ['W2', ['SO-P']]]);
    expect(r.noWarehouse).toEqual(['SO-X']);
  });
});

describe('runReasons', () => {
  const trip = { lorryId: 'L1', plate: 'TST 1', sets: 4, ceilingSets: 10, driverName: 'Driver One', driverNote: null, sequence: {}, ungeocoded: [] } as unknown as AssignedTrip;
  it('says why the lorry, driver and order were picked', () => {
    expect(runReasons(trip, 'L1')).toEqual([
      'TST 1 has no run that day and can go out. These orders fill 4 sets of the 10 it can carry.',
      "Driver One is this lorry's usual driver and is not on leave.",
      'Stops with an earlier time limit come first, then the nearest one. Distances and times are estimates.',
    ]);
  });
  it('says when the run is too long for one day', () => {
    expect(runReasons({ ...trip, sequence: { endsNextDay: true } } as unknown as AssignedTrip, 'L1')[2]).toMatch(/^This run would end after midnight\./);
  });
  it('says why there is no driver and which address was not found', () => {
    const r = runReasons({ ...trip, driverName: null, driverNote: 'Driver One is on leave', sequence: null, ungeocoded: ['SO-9'] }, 'L1');
    expect(r[1]).toBe('No driver suggested: Driver One is on leave. Pick one before you apply.');
    expect(r[2]).toBe('Address not found on the map, so these stops go last: SO-9.');
  });
});
