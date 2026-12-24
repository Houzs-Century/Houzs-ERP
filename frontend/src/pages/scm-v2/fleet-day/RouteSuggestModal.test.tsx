import { describe, expect, test, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { RouteSuggestModal, reorderableRuns, suggestionsByPlate } from './RouteSuggest';
import type { FleetDocRow, LorryRun } from './board-data';
import type { PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';

const approve = { mutate: vi.fn(), isPending: false };
const record = { mutate: vi.fn(), isPending: false };
vi.mock('../../../vendor/scm/lib/trips-queries', () => ({ useApproveStopOrder: () => approve, useRecordRouteDecision: () => record }));

const doc = (soDocNo: string, stopNo: number): FleetDocRow => ({
  soDocNo, stopNo, rowType: 'so', status: 'scheduled', customer: soDocNo, slotLabel: '9am-6pm', phone: null,
  order: { trip_id: 't1', time_range: '9am-6pm' } as unknown as PlanningOrder,
} as FleetDocRow);
const run = { trip: { id: 't1', planned_depart_at: null }, plate: 'VQE 9058', driverName: 'D', docs: [doc('FAR', 1), doc('NEAR', 2), doc('MID', 3)] } as unknown as LorryRun;
const points = new Map([['FAR', { lat: 3, lng: 101.8 }], ['NEAR', { lat: 3, lng: 101.6 }], ['MID', { lat: 3, lng: 101.7 }]]);
const suggestion = suggestionsByPlate(reorderableRuns([run], points, () => ({ lat: 3, lng: 101.5 })), new Map([['VQE9058', null]])).get('VQE9058')!;

describe('RouteSuggestModal', () => {
  beforeEach(() => { approve.mutate.mockReset(); record.mutate.mockReset(); approve.isPending = false; record.isPending = false; });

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

  test('hides the Driven column before any stop is reached and shows savings cards', () => {
    render(<RouteSuggestModal run={run} suggestion={suggestion} date="2026-12-08" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByText('Distance saved')).toBeTruthy();
    expect(screen.getByText('Driving saved')).toBeTruthy();
    expect(screen.getByText('Est. fuel saved')).toBeTruthy();
    expect(screen.queryByRole('columnheader', { name: 'Driven' })).toBeNull();
    expect(screen.getByText(/Not departed yet/)).toBeTruthy();
  });

  test('shows the Driven column once at least one stop has been reached', () => {
    const withDriven = {
      ...suggestion,
      driven: { order: ['FAR'], km: 20, atMin: new Map([['FAR', 10 * 60 + 15]]), lateRefs: new Set<string>() },
    };
    render(<RouteSuggestModal run={run} suggestion={withDriven} date="2026-12-08" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByRole('columnheader', { name: 'Driven' })).toBeTruthy();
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
    expect(screen.getByText('Estimate')).toBeTruthy();
    expect(screen.getByText(/No road distance for this run, so km is an estimate/)).toBeTruthy();
    rerender(<RouteSuggestModal run={run} suggestion={{ ...suggestion, byRoad: true }} date="2026-12-24" onClose={() => {}} onApplied={() => {}} />);
    expect(screen.getByText('Road distance')).toBeTruthy();
    expect(screen.getByText(/Road km from Google Maps/)).toBeTruthy();
  });
});
