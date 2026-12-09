import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { HrScheme } from './hrCompany';

afterEach(cleanup);

const state = vi.hoisted(() => ({
  perms: new Set<string>(),
  scheme: { scheme: null as HrScheme | null, error: null as string | null },
}));

vi.mock('../../auth/AuthContext', () => ({
  useAuth: () => ({ can: (p: string) => state.perms.has('*') || state.perms.has(p) }),
}));
vi.mock('./hrCompany', () => ({ useHrScheme: () => state.scheme }));
vi.mock('../../vendor/pos2990/components/opex/CommissionTab', () => ({
  CommissionTab: ({ canManage }: { canManage: boolean }) => <div>2990 report, manage {String(canManage)}</div>,
}));
vi.mock('../../vendor/pos2990/components/opex/SetupRates', () => ({
  SetupRates: ({ canManage }: { canManage: boolean }) => <div>2990 rates, manage {String(canManage)}</div>,
}));
vi.mock('../../vendor/pos2990/components/opex/SetupKpiItems', () => ({
  SetupKpiItems: () => <div>2990 KPI items</div>,
}));
vi.mock('../../vendor/pos2990/components/opex/SetupSalespeople', () => ({
  SetupSalespeople: () => <div>2990 salespeople</div>,
}));

import { Pos2990Commission, Pos2990Settings } from './Pos2990Commission';
import { HrCommission } from './HrCommission';
import { HrSettings } from './HrSettings';

const shell = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter>{children}</MemoryRouter>
  </QueryClientProvider>
);

beforeEach(() => {
  state.perms = new Set(['scm.hr.read']);
  state.scheme = { scheme: null, error: null };
});

describe("2990's commission pages in the ERP", () => {
  it('show the POS report read-only to an HR reader', () => {
    render(<Pos2990Commission />, { wrapper: shell });
    expect(screen.getByText('2990 report, manage false')).toBeInTheDocument();
    expect(screen.getByText(/the same one the POS shows · view only/)).toBeInTheDocument();
  });

  it('let an HR manager edit the POS settings', () => {
    state.perms = new Set(['scm.hr.manage']);
    render(<Pos2990Settings />, { wrapper: shell });
    expect(screen.getByText('2990 rates, manage true')).toBeInTheDocument();
    expect(screen.getByText('2990 KPI items')).toBeInTheDocument();
    expect(screen.getByText('2990 salespeople')).toBeInTheDocument();
    expect(screen.queryByText(/view only/)).toBeNull();
  });

  it('open the POS screens when the ERP is acting as 2990', async () => {
    state.scheme = { scheme: 'pos2990', error: null };
    render(<HrCommission />, { wrapper: shell });
    expect(await screen.findByText('2990 report, manage false')).toBeInTheDocument();
    cleanup();
    render(<HrSettings />, { wrapper: shell });
    expect(await screen.findByText('2990 salespeople')).toBeInTheDocument();
  });

  it('wait for the company, and say so when it cannot be read', () => {
    render(<HrCommission />, { wrapper: shell });
    expect(screen.queryByText(/2990 report/)).toBeNull();
    cleanup();
    state.scheme = { scheme: null, error: 'Network down' };
    render(<HrSettings />, { wrapper: shell });
    expect(screen.getByText(/Network down/)).toBeInTheDocument();
  });
});
