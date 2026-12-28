import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { PlanningOrder, useScheduleDelivery } from '../../vendor/scm/lib/delivery-planning-queries';

const { authedFetch, notify } = vi.hoisted(() => ({ authedFetch: vi.fn(), notify: vi.fn() }));
vi.mock('../../vendor/scm/lib/authed-fetch', async (real) => ({ ...(await real<Record<string, unknown>>()), authedFetch }));
vi.mock('../../vendor/scm/components/NotifyDialog', () => ({ useNotify: () => notify }));

import { NextDayPlan } from './NextDayPlan';

const DAY = '2099-01-05';
const order = (doc: string, over: Partial<PlanningOrder>): PlanningOrder => ({
  row_type: 'so', so_doc_no: doc, delivery_state: 'PENDING_SCHEDULE', amended_delivery_date: DAY, split_part: null,
  warehouse_id: 'W1', warehouse_name: 'Balakong', warehouse_code: null, arrangement_stage: 'PENDING_TIME', trip_id: null,
  delivery_orders: [{ id: `do-${doc}`, do_number: `DO-${doc}`, status: 'LOADED' }], ...over,
}) as unknown as PlanningOrder;
const stop = (ref: string, n: number) => ({ ref, order: n, etaOffsetS: n * 600, legDistanceM: n * 1000, legDurationS: n * 300, arrivalTime: '09:10', finishTime: '09:40', earliestTime: null, latestTime: null, windowViolated: false });
const PLAN = {
  trips: [{
    key: 'k1', date: DAY, group: 'KLANG_VALLEY', lorryId: 'L1', plate: 'TST 1', driverId: 'D1', driverName: 'Driver One', driverNote: null, helperId: 'H1', helperName: 'Helper One',
    sets: 4, revenueSen: 0, ceilingSets: 10, ceilingRevenueSen: null, overCeiling: false, departTime: '09:00', routeReason: null, ungeocoded: [],
    stops: [{ ref: 'SO-1', debtorName: 'Test A' }, { ref: 'SO-2', debtorName: 'Test B' }],
    sequence: { sequence: [stop('SO-2', 1), stop('SO-1', 2)], returnTime: '12:00', endsNextDay: false, totalDistanceMetres: 3000, totalTravelMinutes: 15, windowViolations: 0, departTime: '09:00' },
  }],
  overflow: [{ key: 'o', date: DAY, group: 'PENANG', orders: ['SO-3'], sets: 9, revenueSen: 0, reason: 'own lorries are full on this day' }],
  unassigned: [], excludedLorries: [{ id: 'L2', plate: 'TST 2', status: 'Already has a run that day' }], carriers: [], excludedDrivers: [],
};
const ORDERS = [order('SO-1', {}), order('SO-2', {}), order('SO-3', {}), order('SO-4', { warehouse_id: null })];

function show(over: { orders?: PlanningOrder[]; date?: string; save?: ReturnType<typeof vi.fn>; loaded?: boolean; failed?: boolean }) {
  const save = over.save ?? vi.fn().mockResolvedValue({ ok: true, trip: { id: 'T1', trip_no: 'TRIP-1' } });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextDayPlan date={over.date ?? DAY} onDate={() => {}} onClose={() => {}} orders={over.orders ?? ORDERS} loaded={over.loaded ?? true} failed={over.failed ?? false}
        sched={{ mutateAsync: save } as unknown as ReturnType<typeof useScheduleDelivery>} drivers={[]} lorries={[{ id: 'L1', plate: 'TST 1' }, { id: 'L2', plate: 'TST 2' }, { id: 'L3', plate: 'TST 3' }]} />
    </QueryClientProvider>,
  );
  return save;
}
const planCalls = () => authedFetch.mock.calls.filter(([path]) => path === '/delivery-zones/sequence-assign');

beforeEach(() => {
  notify.mockReset();
  authedFetch.mockReset().mockImplementation((path: string) => Promise.resolve(
    path === '/delivery-zones/sequence-assign' ? PLAN : { locks: [], leave: [], helpers: [] },
  ));
});
afterEach(cleanup);

describe('NextDayPlan', () => {
  it('asks for a one-day plan of the orders dated for it, and explains it', async () => {
    const save = show({});
    await screen.findByText(/has no run that day and can go out/);
    expect(JSON.parse(planCalls()[0]![1].body)).toEqual({ soDocNos: ['SO-1', 'SO-2', 'SO-3'], depotWarehouseId: 'W1', startDate: DAY, dayPlan: true });
    expect(screen.getByText('No warehouse on the order (1)')).toBeTruthy();
    expect(screen.getByText('Left over: own lorries are full on this day (1)')).toBeTruthy();
    expect(screen.getByText('TST 2 (Already has a run that day)')).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
  });

  it('saves the run stop by stop in the suggested order, without touching the date', async () => {
    const save = show({});
    fireEvent.click(await screen.findByRole('button', { name: 'Apply this run' }));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(save.mock.calls.map(([v]) => v)).toEqual([
      { type: 'so', id: 'SO-2', tripDate: DAY, lorryId: 'L1', driverId: 'D1', helper1Id: 'H1', stopNo: 1, etaOffsetS: 600, legDistanceM: 1000, legDurationS: 300, newRun: true },
      { type: 'so', id: 'SO-1', tripDate: DAY, lorryId: 'L1', driverId: 'D1', helper1Id: 'H1', stopNo: 2, etaOffsetS: 1200, legDistanceM: 2000, legDurationS: 600, tripId: 'T1' },
    ]);
    expect(notify.mock.calls[0]![0]).toMatchObject({ title: 'Run saved', tone: 'info' });
    await waitFor(() => expect(planCalls()).toHaveLength(2));
    expect(JSON.parse(planCalls()[1]![1].body).soDocNos).toEqual(['SO-3']);
  });

  it('puts a stop whose address is not on the map last on the lorry, instead of leaving it off', async () => {
    const trip = { ...PLAN.trips[0]!, ungeocoded: ['SO-1'], sequence: { ...PLAN.trips[0]!.sequence, sequence: [stop('SO-2', 1)] } };
    authedFetch.mockImplementation((path: string) => Promise.resolve(
      path === '/delivery-zones/sequence-assign' ? { ...PLAN, trips: [trip] } : { locks: [], leave: [], helpers: [] },
    ));
    const save = show({});
    fireEvent.click(await screen.findByRole('button', { name: 'Apply this run' }));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(save.mock.calls.map(([v]) => [v.id, v.stopNo])).toEqual([['SO-2', 1], ['SO-1', 2]]);
    expect(notify.mock.calls[0]![0].body).toContain('2 of 2 stops');
  });

  it('plans an order with no delivery order, but its run cannot be applied yet', async () => {
    const save = show({ orders: [order('SO-1', { delivery_orders: [] }), order('SO-2', {})] });
    const button = await screen.findByRole('button', { name: 'Apply this run' });
    expect(JSON.parse(planCalls()[0]![1].body).soDocNos).toEqual(['SO-1', 'SO-2']);
    expect(screen.getByText(/once these have a delivery order: SO-1\./)).toBeTruthy();
    fireEvent.click(button);
    expect(save).not.toHaveBeenCalled();
  });

  it('names a stop that did not save, and still saves the rest', async () => {
    const save = vi.fn().mockResolvedValueOnce({ ok: true, tripWiring: { failed: true, reason: 'trip locked' } }).mockResolvedValueOnce({ ok: true });
    show({ save });
    fireEvent.click(await screen.findByRole('button', { name: 'Apply this run' }));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(notify.mock.calls[0]![0]).toMatchObject({ title: 'Some stops were not saved', tone: 'error' });
    expect(notify.mock.calls[0]![0].body).toContain('1 of 2 stops');
    expect(notify.mock.calls[0]![0].body).toContain('SO-2: trip locked');
  });

  it('puts a stop that failed on the run already saved, in its own place', async () => {
    const ok = { ok: true, trip: { id: 'T1', trip_no: 'TRIP-1' } };
    const save = vi.fn().mockResolvedValueOnce(ok).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(ok);
    show({ save });
    fireEvent.click(await screen.findByRole('button', { name: 'Apply this run' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Try these again' }));
    await waitFor(() => expect(notify).toHaveBeenCalledTimes(2));
    expect(save.mock.calls[2]![0]).toMatchObject({ id: 'SO-1', stopNo: 2, tripId: 'T1' });
    expect(save.mock.calls[2]![0]).not.toHaveProperty('newRun');
    expect(screen.queryByRole('button', { name: 'Try these again' })).toBeNull();
  });

  it('another lorry does not keep the first one\'s crew or reasons, and a busy lorry is not offered', async () => {
    const save = show({});
    const pick = await screen.findByLabelText('Lorry');
    expect([...pick.querySelectorAll('option')].map((o) => o.textContent)).toEqual(['— pick a lorry —', 'TST 1', 'TST 3']);
    fireEvent.change(pick, { target: { value: 'L3' } });
    expect(screen.queryByText(/has no run that day and can go out/)).toBeNull();
    expect(screen.getByText(/You changed the lorry/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Apply this run' }));
    await waitFor(() => expect(notify).toHaveBeenCalled());
    expect(save.mock.calls[0]![0]).toMatchObject({ lorryId: 'L3', driverId: undefined, helper1Id: undefined });
  });

  it('says so when part of the board could not be loaded', () => {
    show({ loaded: false, failed: true });
    expect(screen.getByRole('alert').textContent).toContain('could not be loaded');
  });

  it('asks for no plan on a past day, before the board has loaded, or with nothing to plan', () => {
    show({ date: '2020-01-01' }); show({ loaded: false }); show({ orders: [] });
    expect(planCalls()).toHaveLength(0);
    expect(screen.getByText(/This date has passed/)).toBeTruthy();
    expect(screen.getByText(/is waiting for a lorry/)).toBeTruthy();
  });

  it('shows a failed plan with a way to try again', async () => {
    authedFetch.mockImplementation((path: string) => (path === '/delivery-zones/sequence-assign' ? Promise.reject(new Error('no answer')) : Promise.resolve({ locks: [], leave: [], helpers: [] })));
    show({});
    expect((await screen.findByRole('alert')).textContent).toContain('no answer');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});
