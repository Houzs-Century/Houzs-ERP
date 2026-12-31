import { describe, expect, test, vi } from 'vitest';
import type { ReactElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NotifyProvider } from '../../../vendor/scm/components/NotifyDialog';
import { FleetDayStats } from './Stats';
import { FleetDayFilterRow } from './FilterRow';
import { AllOrdersTab } from './AllOrders';
import { HistoryTab } from './History';
import { ToArrangeTab, toArrangeJobLabel, toArrangeDocNo } from './ToArrange';
import type { PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';
import { OrderDrawer } from './OrderDrawer';
import { CrewModal } from './CrewModal';
import { EMPTY_FILTERS } from './board-data';
import type { DayStats } from '../../../vendor/scm/lib/fleet-day-cards';
import { AttentionList, AvailableList, BoardPanel, FleetRing, LorryProgressList } from './Panels';
import type { FleetDocRow } from './board-data';
import type { DayLoad, ListRead } from './useLastMileDay';

vi.mock('../../../auth/AuthContext', async (orig) => ({
  ...(await orig<typeof import('../../../auth/AuthContext')>()),
  useAuth: () => ({ can: () => false, canAny: () => false, canAll: () => false, pageAccess: () => 'none' }),
}));

function wrap(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <NotifyProvider>
        <MemoryRouter>{ui}</MemoryRouter>
      </NotifyProvider>
    </QueryClientProvider>,
  );
}

const ZERO_STATS: DayStats = { lorries: 0, drops: 0, delivered: 0, onTheWay: 0, late: 0, totalSen: 0, withPod: 0, podRatePct: null };

const listsRead = (over: Partial<Record<'drivers' | 'helpers' | 'lorries', ListRead>>) => {
  const ready: ListRead = { load: 'ready', retry: vi.fn() };
  return { drivers: ready, helpers: ready, lorries: ready, ...over };
};

const freeCrew = (load: DayLoad, leaveLoad: DayLoad, onRetry: () => void, onRetryLeave: () => void, lists = listsRead({})) => (
  <AvailableList
    data={{ idlePlates: ['OWN 1'], freeDrivers: ['Driver Two'], onLeave: leaveLoad === 'ready' ? [{ key: 'd:1', name: 'Driver Three', role: 'Driver', note: 'on leave — MC' }] : [] }}
    load={load} onRetry={onRetry} leaveLoad={leaveLoad} onRetryLeave={onRetryLeave} lists={lists}
  />
);

const noCrew = (lists: ReturnType<typeof listsRead>) => (
  <AvailableList data={{ idlePlates: [], freeDrivers: [], onLeave: [] }} load="ready" onRetry={vi.fn()} leaveLoad="ready" onRetryLeave={vi.fn()} lists={lists} />
);

describe('Last Mile board — render smoke', () => {
  test('stat strip mounts', () => {
    const { getByText } = wrap(<FleetDayStats stats={ZERO_STATS} live={null} atRisk={null} />);
    expect(getByText('Drops')).toBeTruthy();
  });

  test('stat tiles keep the day figures; the lorry count moved to the fleet ring', () => {
    const { getByText } = wrap(<FleetDayStats stats={ZERO_STATS} live={null} atRisk={null} />);
    for (const label of ['Drops', 'Drops on the way', 'Delivered', 'Late', 'Moving', 'On time', 'At risk', 'Total value', 'POD rate']) {
      expect(getByText(label)).toBeTruthy();
    }
  });

  test('fleet ring names how many lorries carry a job', () => {
    const { getByRole, getByText } = wrap(<FleetRing split={{ onTheWay: 1, completed: 1, notDeparted: 0, noJobs: 1, total: 3 }} />);
    expect(getByRole('img', { name: '2 of 3 lorries have jobs' })).toBeTruthy();
    expect(getByText('No jobs')).toBeTruthy();
  });

  test('needs-attention opens the drop that was clicked, and says so when nothing is late', () => {
    const doc = { key: 'so:A', soDocNo: 'SO-0001', doNumber: null, customer: 'Customer A', slotLabel: 'AM' } as unknown as FleetDocRow;
    const onOpen = vi.fn();
    const { getByText, rerender } = wrap(<AttentionList rows={[{ doc, plate: 'ABC 1', kind: 'late', why: 'Past its slot' }]} load="ready" onRetry={vi.fn()} onOpen={onOpen} />);
    fireEvent.click(getByText('SO-0001'));
    expect(onOpen).toHaveBeenCalledWith(doc);
    rerender(<AttentionList rows={[]} load="ready" onRetry={vi.fn()} onOpen={onOpen} />);
    expect(getByText('Nothing is late or at risk.')).toBeTruthy();
  });

  test('a day that did not load shows a dash for each figure, never a zero', () => {
    const { container, getByRole, getAllByText } = wrap(
      <BoardPanel title="Today" count="—" tone="err" right={null}>
        <FleetDayStats stats={null} live={{ moving: 0, onTime: 0 }} atRisk={0} />
        <FleetRing split={null} />
      </BoardPanel>,
    );
    expect(container.textContent).not.toMatch(/\d/);
    expect(getAllByText('—')).toHaveLength(15);
    expect(getByRole('img', { name: 'Lorries with jobs: not known' })).toBeTruthy();
  });

  test.each([
    ['needs attention', (load: DayLoad, onRetry: () => void) => <AttentionList rows={[]} load={load} onRetry={onRetry} onOpen={vi.fn()} />, "Couldn't load this list.", 'Nothing is late or at risk.'],
    ['lorry progress', (load: DayLoad, onRetry: () => void) => <LorryProgressList rows={[]} load={load} onRetry={onRetry} focusedKey={null} onPick={vi.fn()} />, "Couldn't load the lorries.", 'No lorry has a job on this day.'],
    ['to arrange', (load: DayLoad, onRetry: () => void) => (
      <ToArrangeTab orders={[]} load={load} onRetry={onRetry} date="2026-11-01" drivers={[]} helpers={[]} lorries={[]} salespersonOf={() => '—'} onAssigned={vi.fn()} />
    ), "Couldn't load this day's orders. Some may still need a lorry.", 'Every order due this day is on a lorry.'],
  ])('%s says it could not load and offers a retry; only a loaded day may say there is nothing', (_name, list, failed, nothing) => {
    const onRetry = vi.fn();
    const first = wrap(list('failed', onRetry));
    expect(first.getByRole('alert').textContent).toContain(failed);
    expect(first.queryByText(nothing)).toBeNull();
    fireEvent.click(first.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    first.unmount();

    const waiting = wrap(list('loading', onRetry));
    expect(waiting.getByText('Loading the day…')).toBeTruthy();
    expect(waiting.queryByText(nothing)).toBeNull();
    waiting.unmount();

    const ready = wrap(list('ready', onRetry));
    expect(ready.getByText(nothing)).toBeTruthy();
    expect(ready.queryByRole('alert')).toBeNull();
  });

  test('free lorries and crew panel lists idle plates, free drivers and leave', () => {
    const { getByText } = wrap(
      <BoardPanel title="Lorries and crew free" count={null} tone="default" right={null}>
        <AvailableList data={{ idlePlates: ['OWN 1'], freeDrivers: [], onLeave: [{ key: 'd:1', name: 'Driver Three', role: 'Driver', note: 'on leave — MC' }] }} load="ready" onRetry={vi.fn()} leaveLoad="ready" onRetryLeave={vi.fn()} lists={listsRead({})} />
      </BoardPanel>,
    );
    expect(getByText('OWN 1')).toBeTruthy();
    expect(getByText('Every driver is on a trip.')).toBeTruthy();
    expect(getByText('on leave — MC')).toBeTruthy();
  });

  test("when the day's jobs did not load, no lorry and no driver is called free, and the crew on leave still show", () => {
    const onRetry = vi.fn();
    const { getByText, getByRole, queryByText, container } = wrap(freeCrew('failed', 'ready', onRetry, vi.fn()));
    expect(getByRole('alert').textContent).toContain("Couldn't load this day's jobs. Some lorries may be busy.");
    expect(getByText('Not known until the jobs load.')).toBeTruthy();
    for (const free of ['OWN 1', 'Driver Two', 'Every own lorry has a job.', 'Every driver is on a trip.']) expect(queryByText(free)).toBeNull();
    expect(container.textContent).toContain('Lorries with no job · —');
    expect(container.textContent).toContain('Drivers free · —');
    expect(getByText('on leave — MC')).toBeTruthy();
    fireEvent.click(getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test('when the leave list did not load, nobody is said to be in, and its own retry is offered', () => {
    const onRetryLeave = vi.fn();
    const { getByText, getByRole, queryByText, container } = wrap(freeCrew('ready', 'failed', vi.fn(), onRetryLeave));
    expect(getByRole('alert').textContent).toContain("Couldn't load who is on leave. Some drivers above may be on leave.");
    expect(queryByText('Nobody is on leave.')).toBeNull();
    expect(container.textContent).toContain('On leave · —');
    expect(getByText('Driver Two')).toBeTruthy();
    fireEvent.click(getByRole('button', { name: 'Try again' }));
    expect(onRetryLeave).toHaveBeenCalledTimes(1);
  });

  test('when both did not load, the leave line does not point at drivers that are not shown', () => {
    const { getAllByRole } = wrap(freeCrew('failed', 'failed', vi.fn(), vi.fn()));
    expect(getAllByRole('alert').map((a) => a.textContent)).toEqual([
      "Couldn't load this day's jobs. Some lorries may be busy.Try again",
      "Couldn't load who is on leave.Try again",
    ]);
  });

  test('while they are still loading, nothing is called free and nobody is said to be in', () => {
    const { queryByRole, queryByText, getByText } = wrap(freeCrew('loading', 'loading', vi.fn(), vi.fn()));
    expect(getByText('Loading the day…')).toBeTruthy();
    expect(queryByRole('alert')).toBeNull();
    for (const free of ['OWN 1', 'Driver Two', 'Nobody is on leave.']) expect(queryByText(free)).toBeNull();
  });

  test.each([
    ['drivers', ['Drivers free · —', 'On leave · —'], ['Every driver is on a trip.', 'Nobody is on leave.'],
      ["Couldn't load the driver list.Try again", "Couldn't load the driver list. Some drivers on leave may be missing.Try again"]],
    ['helpers', ['On leave · —'], ['Nobody is on leave.'],
      ["Couldn't load the helper list. Some helpers on leave may be missing.Try again"]],
    ['lorries', ['Lorries with no job · —'], ['Every own lorry has a job.'],
      ["Couldn't load the lorry list.Try again"]],
  ] as const)('when the %s list did not load, the panel says so and never says there is nobody or nothing', (name, unknown, wrong, said) => {
    const retry = vi.fn();
    const { container, getAllByRole, queryByText } = wrap(noCrew(listsRead({ [name]: { load: 'failed', retry } })));
    expect(getAllByRole('alert').map((a) => a.textContent)).toEqual(said);
    for (const t of unknown) expect(container.textContent).toContain(t);
    for (const t of wrong) expect(queryByText(t)).toBeNull();
    const buttons = getAllByRole('button', { name: 'Try again' });
    for (const b of buttons) fireEvent.click(b);
    expect(retry).toHaveBeenCalledTimes(buttons.length);
  });

  test('when the driver and helper lists both did not load, one line covers the leave and retries both', () => {
    const drivers = vi.fn();
    const helpers = vi.fn();
    const { getByText, getAllByRole } = wrap(noCrew(listsRead({ drivers: { load: 'failed', retry: drivers }, helpers: { load: 'failed', retry: helpers } })));
    expect(getByText("Couldn't load the driver and helper lists. Some crew on leave may be missing.")).toBeTruthy();
    fireEvent.click(getAllByRole('button', { name: 'Try again' }).at(-1)!);
    expect(drivers).toHaveBeenCalledTimes(1);
    expect(helpers).toHaveBeenCalledTimes(1);
  });

  test('the crew on leave that are known stay listed when the other list did not load', () => {
    const { getByText } = wrap(freeCrew('ready', 'ready', vi.fn(), vi.fn(), listsRead({ helpers: { load: 'failed', retry: vi.fn() } })));
    expect(getByText('on leave — MC')).toBeTruthy();
    expect(getByText('OWN 1')).toBeTruthy();
    expect(getByText('Driver Two')).toBeTruthy();
  });

  test('while the lists are still loading, nothing is counted and nobody is said to be busy or in', () => {
    const waiting: ListRead = { load: 'loading', retry: vi.fn() };
    const { container, queryByRole, getAllByText } = wrap(noCrew({ drivers: waiting, helpers: waiting, lorries: waiting }));
    expect(getAllByText('Loading…')).toHaveLength(3);
    expect(container.textContent).not.toMatch(/\d|Every|Nobody/);
    expect(queryByRole('alert')).toBeNull();
  });

  test('when neither the leave nor the drivers loaded, the leave line does not point at drivers that are not shown', () => {
    const { getByText } = wrap(freeCrew('ready', 'failed', vi.fn(), vi.fn(), listsRead({ drivers: { load: 'failed', retry: vi.fn() } })));
    expect(getByText("Couldn't load who is on leave.")).toBeTruthy();
  });

  test('filter row mounts', () => {
    const { getByText } = wrap(
      <FleetDayFilterRow filters={EMPTY_FILTERS} onChange={vi.fn()} regionTabs={[]} salespeople={[]} lateCount={0} />,
    );
    expect(getByText(/Late only/)).toBeTruthy();
  });

  test('filter row shows one All chip when the region list already carries one', () => {
    const { getAllByRole } = wrap(
      <FleetDayFilterRow
        filters={EMPTY_FILTERS}
        onChange={vi.fn()}
        regionTabs={[{ key: 'ALL', label: 'All' }, { key: 'KL', label: 'KL/SEL' }]}
        salespeople={[]}
        lateCount={0}
      />,
    );
    expect(getAllByRole('button', { name: /^All$/i })).toHaveLength(1);
    expect(getAllByRole('button', { name: 'KL/SEL' })).toHaveLength(1);
  });

  test('all-orders empty state mounts', () => {
    const { getByText } = wrap(<AllOrdersTab rows={[]} onOpen={vi.fn()} />);
    expect(getByText(/No orders match/)).toBeTruthy();
  });

  test('history tab mounts with its range controls', () => {
    const { getByText } = wrap(<HistoryTab />);
    expect(getByText('7 days')).toBeTruthy();
  });

  test('to-arrange empty state mounts', () => {
    const { getByText } = wrap(
      <ToArrangeTab orders={[]} load="ready" onRetry={vi.fn()} date="2026-11-01" drivers={[]} helpers={[]} lorries={[]} salespersonOf={() => '—'} onAssigned={vi.fn()} />,
    );
    expect(getByText(/Every order due this day is on a lorry/)).toBeTruthy();
  });

  test('to-arrange lists a setup with no lorry beside the sales orders, both tickable', () => {
    const base = {
      debtor_name: 'Hall 3', phone: null, address: 'Hall 3, KLCC', region: 'KL', time_range: null,
      agent: null, salesperson_id: null, local_total_sen: 0, delivered_qty: 0, remaining_qty: 0,
      delivery_orders: [], crew: null, dp_job_type: null, dp_no: null, assr_id: null, job_kind: null,
    };
    const setup = { ...base, row_type: 'project', so_doc_no: 'PRJ:10#SETUP', ref: 'PRJ-1', dp_job_type: 'SETUP' } as unknown as PlanningOrder;
    const so = { ...base, row_type: 'so', so_doc_no: 'SO-0001', ref: null, debtor_name: 'Customer A' } as unknown as PlanningOrder;
    const { getByText, getByLabelText } = wrap(
      <ToArrangeTab orders={[so, setup]} load="ready" onRetry={vi.fn()} date="2026-11-01" drivers={[]} helpers={[]} lorries={[]} salespersonOf={() => 'Sales A'} onAssigned={vi.fn()} />,
    );
    expect(getByText('PRJ-1')).toBeTruthy();
    expect(getByText('Setup')).toBeTruthy();
    expect((getByLabelText('Select PRJ-1') as HTMLInputElement).disabled).toBe(false);
    expect((getByLabelText('Select SO-0001') as HTMLInputElement).disabled).toBe(false);
  });

  test('to-arrange lets a service-case leg and a DP job be ticked for a lorry', () => {
    const base = {
      debtor_name: 'Customer B', phone: null, address: null, region: 'KL', time_range: null,
      agent: null, salesperson_id: null, local_total_sen: 0, delivered_qty: 0, remaining_qty: 0,
      delivery_orders: [], crew: null, dp_job_type: null, dp_no: null, assr_id: null, job_kind: null,
    };
    const leg = { ...base, row_type: 'assr', so_doc_no: 'ASSR-9#customer_pickup', ref: 'ASSR-9', assr_id: 9, job_kind: 'customer_pickup' } as unknown as PlanningOrder;
    const dp = { ...base, row_type: 'dp', so_doc_no: 'DP:7', ref: 'DP-0007', dp_no: 'DP-0007', dp_job_type: 'TRANSFER' } as unknown as PlanningOrder;
    const { getByLabelText } = wrap(
      <ToArrangeTab orders={[leg, dp]} load="ready" onRetry={vi.fn()} date="2026-11-01" drivers={[]} helpers={[]} lorries={[]} salespersonOf={() => '—'} onAssigned={vi.fn()} />,
    );
    expect((getByLabelText('Select ASSR-9') as HTMLInputElement).disabled).toBe(false);
    expect((getByLabelText('Select DP-0007') as HTMLInputElement).disabled).toBe(false);
  });

  test('to-arrange names each job type and its own document', () => {
    const j = (over: Record<string, unknown>) => ({ row_type: 'dp', so_doc_no: 'DP:7', dp_job_type: null, assr_id: null, job_kind: null, ref: null, dp_no: null, ...over }) as unknown as PlanningOrder;
    expect(toArrangeJobLabel(j({ row_type: 'so', so_doc_no: 'SO-0001' }))).toBe('Delivery');
    expect(toArrangeJobLabel(j({ row_type: 'project', so_doc_no: 'PRJ:10#DISMANTLE', dp_job_type: 'DISMANTLE' }))).toBe('Dismantle');
    expect(toArrangeJobLabel(j({ row_type: 'assr', so_doc_no: 'ASSR-9#customer_pickup', assr_id: 9, job_kind: 'customer_pickup' }))).toBe('Service pickup');
    expect(toArrangeJobLabel(j({ row_type: 'assr', so_doc_no: 'ASSR-9#customer_pickup#2', assr_id: 9, job_kind: 'customer_pickup' }))).toBe('Service pickup #2');
    expect(toArrangeJobLabel(j({ dp_job_type: 'SUPPLIER_PICKUP' }))).toBe('Supplier pickup');
    expect(toArrangeDocNo(j({ dp_no: 'DP-0007' }))).toBe('DP-0007');
    expect(toArrangeDocNo(j({ row_type: 'so', so_doc_no: 'SO-0001' }))).toBe('SO-0001');
  });

  test('order drawer mounts closed (no doc)', () => {
    const { container } = wrap(<OrderDrawer doc={null} run={null} runs={[]} gpsArrival={null} salespersonName="—" onClose={vi.fn()} />);
    expect(container).toBeTruthy();
  });

  test('order drawer shows the GPS hint as a suggestion, never as the Arrived record', () => {
    const doc = {
      key: 'so:A', rowType: 'so', soDocNo: 'A', customer: 'Ada', status: 'scheduled', arrivedAt: null, deliveredAt: null,
      latestLiveDoId: null, order: { row_type: 'so' },
    } as unknown as Parameters<typeof OrderDrawer>[0]['doc'];
    const { getByTestId } = wrap(<OrderDrawer doc={doc} run={null} runs={[]} gpsArrival={{ from: '2026-11-01T04:40:00Z', to: '2026-11-01T05:05:00Z', minutes: 25 }} salespersonName="—" onClose={vi.fn()} />);
    const box = getByTestId('gps-arrival-hint').textContent;
    expect(box).toContain('GPS hint, not saved');
    expect(box).toContain('from 12:40 PM to 1:05 PM (25 min)');
    expect(box).toContain('Suggested Arrived time: about 12:40 PM');
  });

  test('crew modal mounts closed (no run)', () => {
    const { container } = wrap(
      <CrewModal run={null} trips={[]} drivers={[]} helpers={[]} lorries={[]} leave={undefined} date="2026-11-01" onClose={vi.fn()} onApplied={vi.fn()} />,
    );
    expect(container).toBeTruthy();
  });
});
