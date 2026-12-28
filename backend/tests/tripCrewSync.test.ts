/* One crew per lorry run (owner 2026-10-07): Delivery Planning, Last Mile and
   the driver's phone must agree on who drives a run. */
import { describe, expect, test } from 'vitest';
import { makeFakePostgrest, type Row } from './fakePostgrest';
import {
  applyScheduleCrew, assignSoCrew, latestLiveDoIdForSo, propagateDoCrewToTrip, setAssrLegCrew, staleRunOfDo, syncTripCrewToDos, takeAssrLegOffRun,
} from '../src/scm/lib/trip-crew-sync';

function db(extra: Record<string, Row[]> = {}) {
  const tables: Record<string, Row[]> = {
    trips: [{ id: 't1', company_id: 1, trip_date: '2026-10-08', status: 'PLANNED', lorry_id: 'l1', driver_id: 'd1', helper_1_id: 'h1', helper_2_id: null }],
    trip_stops: [
      { id: 's1', trip_id: 't1', do_id: 'do-a', stop_type: 'DELIVERY', created_at: '1' },
      { id: 's2', trip_id: 't1', do_id: 'do-b', stop_type: 'DELIVERY', created_at: '2' },
      { id: 's3', trip_id: 't1', do_id: 'do-x', stop_type: 'DELIVERY', created_at: '3' },
    ],
    delivery_orders: [
      { id: 'do-a', company_id: 1, so_doc_no: 'SO-1', status: 'CONFIRMED', created_at: '1' },
      { id: 'do-b', company_id: 1, so_doc_no: 'SO-2', status: 'CONFIRMED', created_at: '1' },
      // another company's DO riding the same run is never written
      { id: 'do-x', company_id: 2, so_doc_no: 'SO-9', status: 'CONFIRMED', created_at: '1' },
      { id: 'do-old', company_id: 1, so_doc_no: 'SO-1', status: 'CANCELLED', created_at: '0' },
    ],
    delivery_order_crew: [],
    drivers: [
      { id: 'd1', name: 'Ali', ic_number: '900101', phone: '0123456789', vehicle: null },
      { id: 'd2', name: 'Bala', ic_number: null, phone: null, vehicle: null },
    ],
    helpers: [{ id: 'h1', name: 'Chong', contact: null }, { id: 'h2', name: 'Dev', contact: null }],
    lorries: [{ id: 'l1', plate: 'VAA1234' }],
    ...extra,
  };
  return makeFakePostgrest(tables, []);
}
const crewOf = (f: ReturnType<typeof db>, doId: string) => {
  const rows = f.tables.delivery_order_crew!.filter((r) => r.do_id === doId);
  return rows[rows.length - 1];
};

describe('trip crew sync', () => {
  test('the latest live DO of an order is found, never a cancelled one', async () => {
    expect(await latestLiveDoIdForSo(db(), 1, 'SO-1')).toBe('do-a');
    expect(await latestLiveDoIdForSo(db(), 1, 'SO-404')).toBeNull();
  });

  test("a run's crew lands on every DO it carries of the run's own company", async () => {
    const f = db();
    expect(await syncTripCrewToDos(f, 't1', null, 'stf-1')).toBe(2);
    expect(crewOf(f, 'do-a')).toMatchObject({ driver_1_id: 'd1', driver_1_name: 'Ali', helper_1_name: 'Chong', lorry_plate: 'VAA1234' });
    expect(crewOf(f, 'do-b')).toMatchObject({ driver_1_id: 'd1' });
    expect(crewOf(f, 'do-x')).toBeUndefined();
    expect(f.tables.delivery_orders!.find((d) => d.id === 'do-a')).toMatchObject({ driver_id: 'd1', driver_name: 'Ali' });
  });

  test('a DO crew edit moves the run and the other DOs on it', async () => {
    const f = db();
    const seats = { driver1Id: 'd2', driver2Id: null, helper1Id: 'h2', helper2Id: null, lorryId: 'l1' };
    expect(await propagateDoCrewToTrip(f, 'do-a', seats, 'stf-1')).toBe('t1');
    expect(f.tables.trips![0]).toMatchObject({ driver_id: 'd2', helper_1_id: 'h2' });
    expect(crewOf(f, 'do-b')).toMatchObject({ driver_1_id: 'd2', helper_1_name: 'Dev' });
    expect(crewOf(f, 'do-a')).toBeUndefined(); // the caller already wrote its own DO
  });

  test('a DO on no run changes nothing else', async () => {
    const f = db({ trip_stops: [] });
    const seats = { driver1Id: 'd2', driver2Id: null, helper1Id: null, helper2Id: null, lorryId: null };
    expect(await propagateDoCrewToTrip(f, 'do-a', seats, null)).toBeNull();
    expect(f.tables.trips![0]!.driver_id).toBe('d1');
  });

  test('a driver picked on Delivery Planning (no lorry) goes to the order DO and its run, keeping the other seats', async () => {
    const f = db({ delivery_order_crew: [{ do_id: 'do-a', driver_1_id: 'd1', driver_2_id: null, helper_1_id: 'h1', helper_2_id: null, lorry_id: 'l1' }] });
    expect(await assignSoCrew(f, 1, 'SO-1', { driverId: 'd2' }, 'stf-1')).toEqual({ doId: 'do-a', tripId: 't1' });
    expect(crewOf(f, 'do-a')).toMatchObject({ driver_1_id: 'd2', helper_1_id: 'h1', lorry_id: 'l1' });
    expect(f.tables.trips![0]!.driver_id).toBe('d2');
    expect(crewOf(f, 'do-b')).toMatchObject({ driver_1_id: 'd2' });
  });

  test('an order with no DO has no crew to write', async () => {
    expect(await assignSoCrew(db(), 1, 'SO-404', { driverId: 'd2' }, null)).toBeNull();
  });

  test('a schedule naming a driver sets it on an existing run too, then the run reaches its DOs', async () => {
    const f = db();
    await applyScheduleCrew(f, 't1', { driverId: 'd2' }, 'stf-1', { id: 'do-a', companyId: 1 });
    expect(f.tables.trips![0]!.driver_id).toBe('d2');
    expect(crewOf(f, 'do-a')).toMatchObject({ driver_1_id: 'd2', helper_1_id: 'h1' });
    expect(crewOf(f, 'do-x')).toBeUndefined();
  });

  test("the order just scheduled takes the run's lorry and crew even when the run is the other company's", async () => {
    const f = db();
    await applyScheduleCrew(f, 't1', {}, 'stf-1', { id: 'do-x', companyId: 2 });
    expect(crewOf(f, 'do-x')).toMatchObject({ company_id: 2, driver_1_id: 'd1', helper_1_id: 'h1', lorry_plate: 'VAA1234' });
    expect(crewOf(f, 'do-a')).toMatchObject({ company_id: 1, driver_1_id: 'd1' });
  });

  test('a Service Case driver edit changes only the run carrying that leg', async () => {
    const f = db({
      trips: [
        { id: 'tp', company_id: 1, driver_id: null, helper_1_id: null, helper_2_id: null },
        { id: 'td', company_id: 1, driver_id: null, helper_1_id: null, helper_2_id: null },
      ],
      trip_stops: [
        { id: 'a', trip_id: 'tp', assr_case_id: 31, stop_type: 'PICKUP', created_at: '1' },
        { id: 'b', trip_id: 'td', assr_case_id: 31, stop_type: 'SERVICE', created_at: '1' },
      ],
    });
    expect(await setAssrLegCrew(f, 31, 'delivery', { driverId: 'd1' })).toBe('td');
    expect(f.tables.trips!.find((t) => t.id === 'td')!.driver_id).toBe('d1');
    expect(f.tables.trips!.find((t) => t.id === 'tp')!.driver_id).toBeNull();
    expect(await setAssrLegCrew(f, 31, 'inspection', { driverId: 'd1' })).toBeNull();
  });

  test('a date moved off the run day carries the lorry, and the crew only when that lorry has no run that day', async () => {
    expect(await staleRunOfDo(db(), 'do-a', '2026-10-08')).toBeNull();
    expect(await staleRunOfDo(db(), 'do-a', '2026-10-09')).toEqual({ lorryId: 'l1', driverId: 'd1', helper1Id: 'h1', helper2Id: null });
    const busy = db();
    busy.tables.trips!.push({ id: 't2', company_id: 1, trip_date: '2026-10-09', status: 'PLANNED', lorry_id: 'l1', driver_id: 'd2' });
    expect(await staleRunOfDo(busy, 'do-a', '2026-10-09')).toEqual({ lorryId: 'l1' });
  });
  /* ASSR/2611-056 (2026-12-10): lorry "— none —" on a Service Case row was refused
     as no_changes, so a failed pickup could not leave the run it was put on. */
  describe('a Service Case leg taken off its run (lorry none)', () => {
    const scope = { get: () => undefined };
    const offDb = (runStatus: string, progress: Row[] = []) => db({
      trips: [{ id: 'run', company_id: 1, trip_no: 'TRIP-2612-034', status: runStatus, lorry_id: 'l1', driver_id: 'd1', helper_1_id: 'h1', helper_2_id: null }],
      trip_stops: [
        { id: 'xfer', company_id: 1, trip_id: 'run', stop_type: 'TRANSFER', assr_case_id: null, assr_leg_id: null, created_at: '1' },
        { id: 'pick', company_id: 1, trip_id: 'run', stop_type: 'PICKUP', assr_case_id: 1682, assr_leg_id: null, created_at: '2' },
      ],
      job_progress: progress,
    });

    test('an unfinished run loses only that stop; the run, its crew and its other stops stay', async () => {
      const f = offDb('IN_PROGRESS', [{ id: 'jp', company_id: 1, source_type: 'assr', source_id: '1682', leg: 'customer_pickup', trip_id: 'run', departed_at: 'x', arrived_at: 'y', completed_at: null }]);
      expect(await takeAssrLegOffRun(f, scope, 1682, 'customer_pickup', null, 'customer_pickup')).toEqual({ state: 'removed', tripNos: ['TRIP-2612-034'] });
      expect(f.tables.trip_stops!.map((r) => r.id)).toEqual(['xfer']);
      expect(f.tables.trips![0]).toMatchObject({ status: 'IN_PROGRESS', lorry_id: 'l1', driver_id: 'd1', helper_1_id: 'h1' });
      expect(f.tables.job_progress![0]).toMatchObject({ departed_at: null, arrived_at: null });
    });

    test('a finished run is refused and nothing changes', async () => {
      const f = offDb('COMPLETED');
      expect(await takeAssrLegOffRun(f, scope, 1682, 'customer_pickup', null, 'customer_pickup')).toEqual({ state: 'run_finished', tripNo: 'TRIP-2612-034' });
      expect(f.tables.trip_stops!).toHaveLength(2);
    });

    test('a job whose POD is in is refused, so the POD is never wiped', async () => {
      const f = offDb('IN_PROGRESS', [{ id: 'jp', company_id: 1, source_type: 'assr', source_id: '1682', leg: 'customer_pickup', trip_id: 'run', completed_at: 'z', pod_photo_keys: ['k'] }]);
      expect(await takeAssrLegOffRun(f, scope, 1682, 'customer_pickup', null, 'customer_pickup')).toEqual({ state: 'job_done' });
      expect(f.tables.trip_stops!).toHaveLength(2);
      expect(f.tables.job_progress![0]).toMatchObject({ completed_at: 'z', pod_photo_keys: ['k'] });
    });

    test('a leg on no run, or another leg of the case, is left alone', async () => {
      const f = offDb('IN_PROGRESS');
      expect(await takeAssrLegOffRun(f, scope, 1682, 'delivery', null, 'delivery')).toEqual({ state: 'not_on_run' });
      expect(f.tables.trip_stops!).toHaveLength(2);
    });
  });
});
