import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import type { CommissionTabView } from '../../vendor/pos2990/components/opex/CommissionTab';
import type { EcSection, EcSheet } from './eventCommissionExport';
import type { HrScheme } from './hrCompany';

afterEach(cleanup);

const state = vi.hoisted(() => ({
  perms: new Set<string>(),
  scheme: { scheme: null as HrScheme | null, error: null as string | null },
  view: null as CommissionTabView | null,
}));
const writers = vi.hoisted(() => ({
  xlsx: vi.fn(async (..._a: unknown[]) => undefined), pdf: vi.fn(async (..._a: unknown[]) => undefined), letterhead: vi.fn(async () => undefined),
}));
vi.mock('./eventCommissionXlsx', () => ({ downloadEcXlsx: (...a: unknown[]) => writers.xlsx(...a) }));
vi.mock('./eventCommissionPdf', () => ({ generateEcPdf: (...a: unknown[]) => writers.pdf(...a) }));
vi.mock('../../hooks/useBranding', () => ({ ensureBrandingForActiveCompany: () => writers.letterhead() }));

vi.mock('../../auth/AuthContext', () => ({
  useAuth: () => ({ can: (p: string) => state.perms.has('*') || state.perms.has(p) }),
}));
vi.mock('./hrCompany', () => ({ useHrScheme: () => state.scheme }));
vi.mock('../../vendor/pos2990/components/opex/CommissionTab', () => ({
  CommissionTab: ({ canManage, toolbar }: { canManage: boolean; toolbar?: (view: CommissionTabView) => ReactNode }) => (
    <div>2990 report, manage {String(canManage)}{state.view && toolbar?.(state.view)}</div>
  ),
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

const VIEW: CommissionTabView = {
  report: {
    from: '2026-11-16', to: '2026-12-15',
    config: { baseBps: 300, personalKpiThresholdCenti: 0, personalKpiBonusBps: 0, showroomKpiThresholdCenti: 0, showroomKpiBonusBps: 0, overrideBaseBps: 0, overrideKpiBonusBps: 0, overrideMode: 'showroom' },
    showrooms: [{
      showroomId: 's1', showroomName: 'Showroom A', showroomGoodsCenti: 1_000_00, targetCenti: 2_000_00, showroomKpiHit: false,
      rows: [{
        staffId: 'a', staffName: 'Staff A', tier: 'sales', personalGoodsCenti: 1_000_00, personalRateBps: 300, personalCommissionCenti: 30_00,
        overrideRateBps: null, overrideCommissionCenti: 0, itemKpiCenti: 0, totalCenti: 30_00, kpiDetail: [], countsTowardGroup: true, carried: null,
        orders: [{ docNo: 'SO-001', soDate: '2026-11-20', productsCenti: 1_000_00, serviceCenti: 0, kpiItemCenti: 0, totalCenti: 1_000_00, kpiUnits: 0, kpiEarnedCenti: 0, commissionCenti: 30_00, carried: null }],
      }],
    }],
    warnings: [], totalCenti: 30_00, carry: null, baselines: [],
  },
  closed: null,
  splits: new Map([['a', { productsCenti: 1_000_00, serviceCenti: 0, kpiCenti: 0, totalCenti: 1_000_00, mismatch: false }]]),
  totals: {
    productsCenti: 1_000_00, carriedCenti: 0, serviceCenti: 0, kpiRevenueCenti: 0, totalRevenueCenti: 1_000_00, splitComplete: true, totalComplete: true,
    commissionCenti: 30_00, overrideCenti: 0, kpiEarnedCenti: 0, payoutCenti: 30_00, people: 1, mismatches: 0,
  },
  revenueLoading: false,
};

beforeEach(() => {
  state.perms = new Set(['scm.hr.read']);
  state.scheme = { scheme: null, error: null };
  state.view = null;
  writers.xlsx.mockClear();
  writers.pdf.mockClear();
  writers.letterhead.mockClear();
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

describe("2990's Commission export in the ERP", () => {
  const exportVia = async (button: 'Excel' | 'PDF' | 'Print', pick: 'Summary + details' | 'Summary only' | null) => {
    fireEvent.click(screen.getByRole('button', { name: button }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('radio', { name: /Summary \+ details/ })).toBeChecked();
    if (pick) fireEvent.click(within(dialog).getByRole('radio', { name: new RegExp(pick.replace('+', '\\+')) }));
    fireEvent.click(within(dialog).getByRole('button', { name: button === 'Print' ? 'Print' : 'Export' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };

  it('exports the period on screen to Excel: the summary with the details, or the summary alone', async () => {
    state.view = VIEW;
    render(<Pos2990Commission />, { wrapper: shell });
    await exportVia('Excel', null);
    const [sheets, name] = writers.xlsx.mock.calls[0] as [EcSheet[], string];
    expect(sheets.map((s) => s.name)).toEqual(['Summary', 'Orders']);
    expect(name).toBe('2990-commission-2026-11-16-to-2026-12-15.xlsx');
    await exportVia('Excel', 'Summary only');
    const [only, onlyName] = writers.xlsx.mock.calls[1] as [EcSheet[], string];
    expect(only.map((s) => s.name)).toEqual(['Summary']);
    expect(onlyName).toBe('2990-commission-2026-11-16-to-2026-12-15-summary.xlsx');
  });

  it('prints the PDF under the COMMISSION title, the summary then a page per salesperson', async () => {
    state.view = VIEW;
    render(<Pos2990Commission />, { wrapper: shell });
    await exportVia('PDF', null);
    const [sections, opts] = writers.pdf.mock.calls[0] as [EcSection[], Record<string, unknown>];
    expect(sections.map((s) => s.heading)).toEqual([null, 'Staff A · Showroom A · Sales']);
    expect(opts).toMatchObject({ title: 'COMMISSION', fileName: '2990-commission-2026-11-16-to-2026-12-15.pdf', action: 'preview' });
    await exportVia('Print', 'Summary only');
    expect(writers.pdf.mock.calls[1]![1]).toMatchObject({ action: 'print', fileName: '2990-commission-2026-11-16-to-2026-12-15-summary.pdf' });
  });

  it("makes no PDF until this tab's company letterhead is loaded, and says so when it cannot be", async () => {
    state.view = VIEW;
    render(<Pos2990Commission />, { wrapper: shell });
    writers.letterhead.mockRejectedValueOnce(new Error('Could not load the company letterhead. Please try again.'));
    fireEvent.click(screen.getByRole('button', { name: 'PDF' }));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load the company letterhead. Please try again.');
    expect(writers.pdf).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    await waitFor(() => expect(writers.pdf).toHaveBeenCalledTimes(1));
  });

  it('waits for the revenue split, and says so when the file cannot be made', async () => {
    state.view = { ...VIEW, revenueLoading: true };
    const { rerender } = render(<Pos2990Commission />, { wrapper: shell });
    fireEvent.click(screen.getByRole('button', { name: 'Excel' }));
    expect(screen.getByText(/still loading/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export' })).toBeDisabled();
    state.view = VIEW;
    rerender(<Pos2990Commission />);
    writers.xlsx.mockRejectedValueOnce(new Error('disk full'));
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The file could not be made — disk full');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
