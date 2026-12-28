import { afterEach, describe, expect, test, vi, beforeEach } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render as renderBare, screen, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import { RouteSuggestModal, reorderableRuns, suggestionsByPlate } from './RouteSuggest';
import type { FleetDocRow, LorryRun } from './board-data';
import type { PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';

const approve = { mutate: vi.fn(), isPending: false };
const record = { mutate: vi.fn(), isPending: false };
vi.mock('../../../vendor/scm/lib/trips-queries', () => ({ useApproveStopOrder: () => approve, useRecordRouteDecision: () => record }));

const { authedFetch } = vi.hoisted(() => ({ authedFetch: vi.fn() }));
vi.mock('../../../vendor/scm/lib/authed-fetch', async (original) => ({ ...await original<object>(), authedFetch }));

const doc = (soDocNo: string, stopNo: number): FleetDocRow => ({
  soDocNo, stopNo, rowType: 'so', status: 'scheduled', customer: soDocNo, slotLabel: '9am-6pm', phone: null,
  order: { trip_id: 't1', time_range: '9am-6pm' } as unknown as PlanningOrder,
} as FleetDocRow);
const run = { trip: { id: 't1', planned_depart_at: null }, plate: 'VQE 9058', driverName: 'D', docs: [doc('FAR', 1), doc('NEAR', 2), doc('MID', 3)] } as unknown as LorryRun;
const points = new Map([['FAR', { lat: 3, lng: 101.8 }], ['NEAR', { lat: 3, lng: 101.6 }], ['MID', { lat: 3, lng: 101.7 }]]);
const suggestion = suggestionsByPlate(reorderableRuns([run], points, () => ({ lat: 3, lng: 101.5 })), new Map([['VQE9058', 'no road data']])).get('VQE9058')!;

const render = (ui: ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderBare(ui, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
};

describe('sending a customer their new time', () => {
  const crew = { driver_1_name: 'Driver A', driver_1_contact: '+60120000000', driver_1_ic: null, lorry_plate: 'VQE 9058' };
  const sentTo = () => authedFetch.mock.calls.filter(([url]) => url === '/delivery-messages/send').map(([, init]) => JSON.parse(init.body));
  const server = (on: boolean, reply: () => unknown) => authedFetch.mockImplementation(async (url: string) => (url === '/delivery-messages/route-change' ? { on } : reply()));
  const approved = async (withCrew: object | null) => {
    const crewed = { ...run, docs: run.docs.map((d) => ({ ...d, order: { ...d.order, so_doc_no: d.soDocNo, crew: withCrew } })) } as unknown as LorryRun;
    render(<RouteSuggestModal run={crewed} suggestion={suggestion} date="2026-12-08" onClose={() => {}} onApplied={() => {}} />);
    await waitFor(() => expect(authedFetch).toHaveBeenCalled());
    fireEvent.click(screen.getByText('Approve new order'));
    await act(async () => { approve.mutate.mock.calls[0]![1].onSuccess(); });
  };
  const ok = (docNo: string) => ({ sent: [{ phone: 'x', docNos: [docNo], httpCode: 200 }], failed: [], skipped: [] });
  beforeEach(() => { approve.mutate.mockReset(); authedFetch.mockReset(); vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T00:00:00Z') }); });
  afterEach(() => { vi.useRealTimers(); });

  test.each([false, true])('before Approve the messages are a preview: no Copy, no Send, nothing sent (sending on: %s)', async (on) => {
    server(on, () => { throw new Error('must not send'); });
    render(<RouteSuggestModal run={run} suggestion={suggestion} date="2026-12-08" onClose={() => {}} onApplied={() => {}} />);
    await waitFor(() => expect(authedFetch).toHaveBeenCalled());
    expect(screen.getByText('Preview the customer messages (2): nothing is sent')).toBeTruthy();
    expect(screen.getAllByText(/^Hi .+, this is Houzs delivery\. Your order/)).toHaveLength(suggestion.changes.length);
    expect(screen.queryByText('Copy message')).toBeNull();
    expect(screen.getAllByText(/^Hi .+, this is Houzs delivery/).some((p) => p.className.includes('select-all'))).toBe(false);
    expect(screen.queryByText('Send WhatsApp')).toBeNull();
    expect(sentTo()).toEqual([]);
  });

  test('when the setting cannot be read, the preview does not claim it is off', async () => {
    authedFetch.mockRejectedValue(new Error('500'));
    render(<RouteSuggestModal run={run} suggestion={suggestion} date="2026-12-08" onClose={() => {}} onApplied={() => {}} />);
    await waitFor(() => expect(authedFetch).toHaveBeenCalled());
    expect(screen.queryByText(/switched off/)).toBeNull();
    expect(screen.getByText('Approving sends nothing. After you approve, you can copy a message.')).toBeTruthy();
  });

  test('switched off: drafts to copy, no Send button', async () => {
    server(false, () => { throw new Error('must not send'); });
    await approved(crew);
    expect(screen.getByText('Customer messages: drafted, not sent')).toBeTruthy();
    expect(screen.getAllByText('Copy message')).toHaveLength(suggestion.changes.length);
    expect(screen.queryByText('Send WhatsApp')).toBeNull();
    expect(sentTo()).toEqual([]);
  });

  test('switched on: approving sends nothing, and one press sends one customer their new time', async () => {
    server(true, () => ok('NEAR'));
    await approved(crew);
    const near = await screen.findByRole('button', { name: 'Send WhatsApp to NEAR' });
    expect(sentTo()).toEqual([]);
    fireEvent.click(near);
    await waitFor(() => expect(near.textContent).toBe('Sent'));
    expect((near as HTMLButtonElement).disabled).toBe(true);
    expect(sentTo()).toHaveLength(1);
    expect(sentTo()[0]).toMatchObject({ docNos: ['NEAR'], kind: 'driver_info', routeChangeDate: '2026-12-08', driverInfo: { driverName: 'Driver A', deliveryTime: expect.stringMatching(/^about \d+:\d\d [AP]M$/) } });
  });

  test('a refused send says why and can be pressed again', async () => {
    server(true, () => ({ sent: [], failed: [{ phone: 'x', docNos: ['NEAR'], error: 'Connect has no enabled automation' }], skipped: [] }));
    await approved(crew);
    const near = await screen.findByRole('button', { name: 'Send WhatsApp to NEAR' });
    fireEvent.click(near);
    expect(await screen.findByText('Not sent: Connect has no enabled automation')).toBeTruthy();
    expect((near as HTMLButtonElement).disabled).toBe(false);
  });

  test('a send with no answer is locked and says to check first', async () => {
    server(true, () => { throw Object.assign(new Error('Network error'), { transient: true }); });
    await approved(crew);
    const near = await screen.findByRole('button', { name: 'Send WhatsApp to NEAR' });
    fireEvent.click(near);
    expect(await screen.findByText(/It may have been sent/)).toBeTruthy();
    expect((near as HTMLButtonElement).disabled).toBe(true);
  });

  test('a time that has passed cannot be sent', async () => {
    vi.setSystemTime(new Date('2026-12-09T00:00:00Z'));
    server(true, () => ok('NEAR'));
    await approved(crew);
    expect((await screen.findAllByText('Cannot send: that time has already passed.')).length).toBeGreaterThan(0);
    expect(screen.queryByText('Send WhatsApp')).toBeNull();
  });

  test('an order with no driver cannot be sent', async () => {
    server(true, () => ok('NEAR'));
    await approved(null);
    expect((await screen.findAllByText('Cannot send: No driver on these orders — set the Driver column on the row first.')).length).toBe(suggestion.changes.length);
    expect(screen.queryByText('Send WhatsApp')).toBeNull();
  });
});

describe('RouteSuggestModal', () => {
  beforeEach(() => { authedFetch.mockResolvedValue({ on: false }); approve.mutate.mockReset(); record.mutate.mockReset(); approve.isPending = false; record.isPending = false; });

  test('Approve sends only the moved stops plus the estimate of both orders', () => {
    render(<RouteSuggestModal run={run} suggestion={suggestion} date="2026-12-08" onClose={() => {}} onApplied={() => {}} />);
    fireEvent.click(screen.getByText('Approve new order'));
    const [vars] = approve.mutate.mock.calls[0]!;
    expect(vars.tripId).toBe('t1');
    expect(vars.stops).toEqual(suggestion.changes.map((c) => ({ soDocNo: c.ref, stopNo: c.stopNo })));
    expect(vars.record).toMatchObject({ beforeOrder: ['FAR', 'NEAR', 'MID'], afterOrder: suggestion.suggested.order });
    expect(record.mutate).not.toHaveBeenCalled();
  });

  test('Decline records the declined suggestion and closes once saved; Approve is not sent', () => {
    const onClose = vi.fn();
    render(<RouteSuggestModal run={run} suggestion={suggestion} date="2026-12-08" onClose={onClose} onApplied={() => {}} />);
    fireEvent.click(screen.getByText('Decline'));
    const [vars, opts] = record.mutate.mock.calls[0]!;
    expect(vars).toMatchObject({ tripId: 't1', kmBefore: suggestion.current.km });
    expect(approve.mutate).not.toHaveBeenCalled();
    opts.onSuccess();
    expect(onClose).toHaveBeenCalled();
  });

  test('before any stop is reached there is no driven line, and the savings cards show', () => {
    render(<RouteSuggestModal run={run} suggestion={suggestion} date="2026-12-08" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByText('Distance saved')).toBeTruthy();
    expect(screen.getByText('Driving saved')).toBeTruthy();
    expect(screen.getByText('Est. fuel saved')).toBeTruthy();
    expect(screen.queryByText(/Reached/)).toBeNull();
  });

  test('a stop the lorry has reached says when, and as which stop', () => {
    const withDriven = {
      ...suggestion,
      driven: { order: ['FAR'], km: 20, atMin: new Map([['FAR', 10 * 60 + 15]]), lateRefs: new Set<string>() },
    };
    render(<RouteSuggestModal run={run} suggestion={withDriven} date="2026-12-08" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByText('Reached 10:15 AM as stop 1')).toBeTruthy();
    expect(screen.getByText(/Driven so far: 1 reached/)).toBeTruthy();
  });

  test('while one is saving, Approve, Decline and Escape do nothing', () => {
    record.isPending = true;
    const onClose = vi.fn();
    render(<RouteSuggestModal run={run} suggestion={suggestion} date="2026-12-08" onClose={onClose} onApplied={() => {}} />);
    expect((screen.getByText('Approve new order').closest('button') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByText('Decline').closest('button') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  test('opening moves the keyboard into the window, Tab stays inside, closing gives it back', () => {
    const visible = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body);
    const opener = document.body.appendChild(document.createElement('button'));
    opener.focus();
    const { unmount } = render(<RouteSuggestModal run={run} suggestion={suggestion} date="2026-12-08" onClose={() => {}} onApplied={() => {}} />);
    const closeButton = screen.getByRole('button', { name: 'Close' });
    expect(document.activeElement).toBe(closeButton);
    const approveButton = screen.getByRole('button', { name: 'Approve new order' });
    fireEvent.keyDown(closeButton, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(approveButton);
    fireEvent.keyDown(approveButton, { key: 'Tab' });
    expect(document.activeElement).toBe(closeButton);
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
    visible.mockRestore();
  });

  test('a saving is shown as a plain number, not a minus', () => {
    render(<RouteSuggestModal run={run} suggestion={suggestion} date="2026-12-08" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByText('Distance saved').nextElementSibling!.textContent).toMatch(/^\d/);
    expect(screen.getByText('Driving saved').nextElementSibling!.textContent).not.toMatch(/^-/);
  });

  test('says whether the km are road km or an estimate', () => {
    const { rerender } = render(<RouteSuggestModal run={run} suggestion={suggestion} date="2026-12-24" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByText('Estimate: no road data')).toBeTruthy();
    expect(screen.getByText(/No road distance for this run, so km is an estimate/)).toBeTruthy();
    rerender(<RouteSuggestModal run={run} suggestion={{ ...suggestion, byRoad: true }} date="2026-12-24" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByText('Road distance')).toBeTruthy();
    expect(screen.getByText(/Road km from Google Maps/)).toBeTruthy();
  });

  test('each stop says its number, order, km to drive there and arrival, against now', () => {
    const byKm = suggestionsByPlate(reorderableRuns([run], points, () => ({ lat: 3, lng: 101.5 })), new Map([['VQE9058', (a: { lng: number }, b: { lng: number }) => Math.abs(a.lng - b.lng) * 100]])).get('VQE9058')!;
    render(<RouteSuggestModal run={{ ...run, docs: run.docs.map((d) => ({ ...d, customer: `Customer ${d.soDocNo}` })) }} suggestion={byKm} date="2026-12-24" onClose={() => {}} onApplied={() => {}} />);
    const stops = screen.getAllByRole('listitem').map((li) => li.textContent);
    expect(stops).toEqual([
      'Stop 1was stop 2NEARCustomer NEARSlot 9am-6pm10.0 km driveArrive 8:47 AMwas 10:26 AMSlot opens 9:00 AM',
      'Stop 2was stop 1FARCustomer FARSlot 9am-6pm20.0 km driveArrive 10:04 AMwas 9:21 AM',
      'Stop 3same as nowMIDCustomer MIDSlot 9am-6pm10.0 km driveArrive 10:51 AMwas 11:13 AM',
    ]);
  });

  test('a DP job shows its own number, not the internal key', () => {
    const dp = { ...doc('FAR', 1), rowType: 'dp', codeLine: 'DP-2612-001' } as FleetDocRow;
    render(<RouteSuggestModal run={{ ...run, docs: [dp, ...run.docs.slice(1)] }} suggestion={suggestion} date="2026-12-24" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByText('DP-2612-001')).toBeTruthy();
  });

  test.each([
    [0, 0, 'No stop is late for its slot'],
    [1, 1, '1 stop late for its slot (same as now)'],
    [2, 1, '1 stop late for its slot (was 2)'],
  ])('late now %i, late after %i: %s', (now, after, text) => {
    render(<RouteSuggestModal run={run} suggestion={{ ...suggestion, current: { ...suggestion.current, late: now }, suggested: { ...suggestion.suggested, late: after } }} date="2026-12-24" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByText(text)).toBeTruthy();
  });

  test('an estimate says why there is no road distance', () => {
    render(<RouteSuggestModal run={run} suggestion={{ ...suggestion, estimateWhy: 'road data paused: free Google limit reached' }} date="2026-12-24" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByText('Estimate: road data paused: free Google limit reached')).toBeTruthy();
  });
});
