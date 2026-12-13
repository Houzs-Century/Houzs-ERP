import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { CommissionConfigWire, CommissionProfile } from '../../lib/commission-api';

afterEach(cleanup);

const api = vi.hoisted(() => {
  const mutation = (fn: (...args: unknown[]) => Promise<unknown>) => ({ mutateAsync: fn, isPending: false });
  return {
    mutation,
    config: null as CommissionConfigWire | null,
    profiles: [] as CommissionProfile[],
    updateProfile: vi.fn(async (..._args: unknown[]) => ({})),
    saveTarget: vi.fn(async (..._args: unknown[]) => ({})),
    noop: vi.fn(async (..._args: unknown[]) => ({})),
  };
});

vi.mock('../../lib/commission-api', () => ({
  useCommissionConfig: () => ({ data: api.config, isLoading: false, error: null }),
  useUpdateCommissionConfig: () => api.mutation(api.noop),
  useCommissionOverrideLevels: () => ({ data: [], isLoading: false, error: null }),
  useCreateCommissionOverrideLevel: () => api.mutation(api.noop),
  useDeleteCommissionOverrideLevel: () => api.mutation(api.noop),
  useCommissionProfiles: () => ({ data: api.profiles, isLoading: false, error: null }),
  useCreateCommissionProfile: () => api.mutation(api.noop),
  useUpdateCommissionProfile: () => api.mutation(api.updateProfile),
  useDeleteCommissionProfile: () => api.mutation(api.noop),
  useShowroomTargets: () => ({ data: [], isLoading: false, error: null }),
  useSaveShowroomTarget: () => api.mutation(api.saveTarget),
  useClearShowroomTarget: () => api.mutation(api.noop),
}));
vi.mock('../../lib/staff', () => ({
  useAllStaff: () => ({ data: [{ id: 'staff-1', name: 'Demo Seller' }], isLoading: false }),
}));
vi.mock('../../lib/so-maintenance/venues-queries', () => ({
  useVenues: () => ({
    data: [{ id: 'venue-1', name: 'Demo Showroom', address: null, active: true, created_at: '2026-01-01' }],
    isLoading: false,
  }),
}));

import { SetupRates } from './SetupRates';
import { SetupSalespeople } from './SetupSalespeople';

const PROFILE: CommissionProfile = {
  id: 'p1', staffId: 'staff-1', staffName: 'Demo Seller', staffCode: 'D1', tier: 'sales',
  showroomId: 'venue-1', showroomName: 'Demo Showroom', active: true, countsTowardGroup: true,
};

beforeEach(() => {
  api.config = {
    baseBps: 100, personalKpiThresholdCenti: 1_000_000, personalKpiBonusBps: 50,
    showroomKpiThresholdCenti: 3_000_000, showroomKpiBonusBps: 50,
    overrideBaseBps: 0, overrideKpiBonusBps: 0, overrideMode: 'showroom',
  };
  api.profiles = [PROFILE];
  api.updateProfile.mockClear();
  api.saveTarget.mockClear();
});

describe("2990's settings screens inside the ERP", () => {
  it('show the rates, each showroom group target and the manager override', () => {
    render(<SetupRates canManage />);
    expect(screen.getByText('Revenue commission')).toBeInTheDocument();
    expect(screen.getByText('Group target per showroom')).toBeInTheDocument();
    expect(screen.getByText('Demo Showroom')).toBeInTheDocument();
    expect(screen.getByText('Manager override')).toBeInTheDocument();
  });

  it('save a salesperson switched out of group sales', async () => {
    render(<SetupSalespeople canManage />);
    expect(screen.getByText('Salespeople on the scheme')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Counts' }));
    await waitFor(() => expect(api.updateProfile).toHaveBeenCalledWith({ id: 'p1', countsTowardGroup: false }));
  });

  it('show the group switch as text to a view-only holder', () => {
    render(<SetupSalespeople canManage={false} />);
    expect(screen.queryByRole('checkbox', { name: 'Counts' })).toBeNull();
    expect(screen.getByText('Counts')).toBeInTheDocument();
  });
});
