import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NotifyProvider } from '../../../vendor/scm/components/NotifyDialog';
import { ToArrangeTab } from './ToArrange';
import type { PlanningOrder } from '../../../vendor/scm/lib/delivery-planning-queries';

const calls = vi.hoisted(() => ({
  sched: vi.fn(async (_v: unknown) => ({ ok: true })),
  dpCrew: vi.fn(async (_v: unknown): Promise<{ ok: true; trip_id: string | null; dp_no: string | null; tripStop: { id: string | null; failed: boolean; reason?: string } }> => ({ ok: true, trip_id: 't1', dp_no: 'DP-0007', tripStop: { id: 's1', failed: false } })),
  fields: vi.fn(async (_v: unknown) => ({})),
  projectCrew: vi.fn(async (_v: unknown) => ({ ok: true })),
}));

vi.mock('../../../vendor/scm/lib/project-phase-crew-queries', () => ({
  useProjectPhaseCrew: () => ({ mutateAsync: calls.projectCrew }),
}));

vi.mock('../../../vendor/scm/lib/delivery-planning-queries', async (orig) => ({
  ...(await orig<typeof import('../../../vendor/scm/lib/delivery-planning-queries')>()),
  useScheduleDelivery: () => ({ mutateAsync: calls.sched }),
  useDpCrew: () => ({ mutateAsync: calls.dpCrew }),
  useUpdateDeliveryFields: () => ({ mutateAsync: calls.fields }),
}));

const base = {
  debtor_name: 'Customer B', phone: null, address: null, region: 'KL', time_range: null,
  agent: null, salesperson_id: null, local_total_sen: 0, delivered_qty: 0, remaining_qty: 0,
  delivery_orders: [], crew: null, dp_job_type: null, dp_no: null, assr_id: null, job_kind: null,
};
const leg = { ...base, row_type: 'assr', so_doc_no: 'ASSR-9#customer_pickup', ref: 'ASSR-9', assr_id: 9, job_kind: 'customer_pickup' } as unknown as PlanningOrder;
const dp = { ...base, row_type: 'dp', so_doc_no: 'DP:7', ref: 'DP-0007', dp_no: 'DP-0007', dp_job_type: 'TRANSFER' } as unknown as PlanningOrder;
const setup = { ...base, row_type: 'project', so_doc_no: 'PRJ:10#SETUP', ref: 'PRJ-0010', dp_job_type: 'SETUP' } as unknown as PlanningOrder;
const DRIVERS = [{ id: 'driver-1', name: 'Driver A', phone: '000-0000001', active: true }] as unknown as Parameters<typeof ToArrangeTab>[0]['drivers'];

function mount(onAssigned = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = render(
    <QueryClientProvider client={qc}>
      <NotifyProvider>
        <ToArrangeTab orders={[leg, dp, setup]} load="ready" onRetry={vi.fn()} date="2026-12-11" drivers={DRIVERS} helpers={[]} lorries={[{ id: 'lorry-1', plate: 'VRH9058' }]} salespersonOf={() => '—'} onAssigned={onAssigned} />
      </NotifyProvider>
    </QueryClientProvider>,
  );
  return { ...ui, onAssigned };
}

describe('To arrange: assigning a service leg and a DP job to a lorry', () => {
  beforeEach(() => { calls.sched.mockClear(); calls.dpCrew.mockClear(); calls.fields.mockClear(); calls.projectCrew.mockClear(); });

  test('a project setup gains the picked lorry and driver, by plate and name', async () => {
    const { getByLabelText, getByRole, onAssigned } = mount();
    fireEvent.click(getByLabelText('Select PRJ-0010'));
    fireEvent.change(getByLabelText('Lorry'), { target: { value: 'lorry-1' } });
    fireEvent.change(getByLabelText('Driver'), { target: { value: 'driver-1' } });
    fireEvent.click(getByRole('button', { name: 'Assign to lorry' }));
    await waitFor(() => expect(onAssigned).toHaveBeenCalled());
    expect(calls.projectCrew).toHaveBeenCalledWith({
      id: '10', phase: 'SETUP', plate: 'VRH9058', drivers: [{ name: 'Driver A', phone: '000-0000001' }], helpers: [],
    });
    expect(calls.sched).not.toHaveBeenCalled();
  });

  test('a project refusal is shown to the user', async () => {
    calls.projectCrew.mockRejectedValueOnce(new Error('VRH9058 is already on this job.'));
    const { getByLabelText, getByRole, findByText } = mount();
    fireEvent.click(getByLabelText('Select PRJ-0010'));
    fireEvent.change(getByLabelText('Lorry'), { target: { value: 'lorry-1' } });
    fireEvent.change(getByLabelText('Driver'), { target: { value: 'driver-1' } });
    fireEvent.click(getByRole('button', { name: 'Assign to lorry' }));
    expect(await findByText(/VRH9058 is already on this job/)).toBeTruthy();
  });

  test('both jobs go onto the picked lorry with the picked driver', async () => {
    const { getByLabelText, getByRole, onAssigned } = mount();
    fireEvent.click(getByLabelText('Select ASSR-9'));
    fireEvent.click(getByLabelText('Select DP-0007'));
    fireEvent.change(getByLabelText('Lorry'), { target: { value: 'lorry-1' } });
    fireEvent.change(getByLabelText('Driver'), { target: { value: 'driver-1' } });
    fireEvent.click(getByRole('button', { name: 'Assign to lorry' }));
    await waitFor(() => expect(onAssigned).toHaveBeenCalled());
    expect(calls.sched).toHaveBeenCalledWith({
      type: 'assr', id: '9', jobKind: 'customer_pickup', assrSeq: 1, tripDate: '2026-12-11',
      lorryId: 'lorry-1', driverId: 'driver-1', helper1Id: null, helper2Id: null,
    });
    expect(calls.dpCrew).toHaveBeenCalledWith({ id: '7', lorryId: 'lorry-1', driverId: 'driver-1', helper1Id: null, helper2Id: null });
  });

  test('with no lorry picked nothing is written and the user is told why', async () => {
    const { getByLabelText, getByRole, findByText, onAssigned } = mount();
    fireEvent.click(getByLabelText('Select ASSR-9'));
    fireEvent.change(getByLabelText('Driver'), { target: { value: 'driver-1' } });
    fireEvent.click(getByRole('button', { name: 'Assign to lorry' }));
    expect(await findByText('Lorry required')).toBeTruthy();
    expect(calls.sched).not.toHaveBeenCalled();
    expect(calls.dpCrew).not.toHaveBeenCalled();
    expect(calls.projectCrew).not.toHaveBeenCalled();
    expect(onAssigned).not.toHaveBeenCalled();
  });

  test('a DP stop that did not attach to the run is reported as a failure', async () => {
    calls.dpCrew.mockResolvedValueOnce({ ok: true, trip_id: 't1', dp_no: 'DP-0007', tripStop: { id: null, failed: true, reason: 'Stop not attached' } });
    const { getByLabelText, getByRole, findByText } = mount();
    fireEvent.click(getByLabelText('Select DP-0007'));
    fireEvent.change(getByLabelText('Lorry'), { target: { value: 'lorry-1' } });
    fireEvent.change(getByLabelText('Driver'), { target: { value: 'driver-1' } });
    fireEvent.click(getByRole('button', { name: 'Assign to lorry' }));
    expect(await findByText('Assigned with some failures')).toBeTruthy();
    expect(await findByText(/Stop not attached/)).toBeTruthy();
  });
});
