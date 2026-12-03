import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within, fireEvent, waitFor } from '@testing-library/react';
import type { PackingListRow, PackingListsResponse, PackingRegionRow, PackingRegionsResponse } from '../lib/packing-list-queries';

const seenScopes: string[] = [];
const state: { data: PackingListsResponse | undefined; isLoading: boolean; error: unknown } = {
  data: undefined, isLoading: false, error: null,
};

vi.mock('../lib/packing-list-queries', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/packing-list-queries')>()),
  usePackingLists: (opts: { scope: string }) => { seenScopes.push(opts.scope); return state; },
  usePackingScanStatus: () => ({ data: undefined }),
  usePackingRegions: (opts: { unassignedOnly: boolean; enabled: boolean; scope: string }) => {
    seenScopes.push(opts.scope);
    regionState.lastUnassigned = opts.unassignedOnly;
    regionState.lastEnabled = opts.enabled;
    return regionState;
  },
}));

const regionState: {
  data: PackingRegionsResponse | undefined; isLoading: boolean; error: unknown;
  lastUnassigned: boolean | null; lastEnabled: boolean | null;
} = { data: undefined, isLoading: false, error: null, lastUnassigned: null, lastEnabled: null };

const printAll = vi.fn(async () => {});
const printOne = vi.fn(async () => {});
const printRegions = vi.fn(async () => {});
vi.mock('../lib/packing-list-pdf', () => ({ generatePackingListsPdf: printAll, generatePackingListPdf: printOne, generatePackingRegionsPdf: printRegions }));

const { PackingListsSection } = await import('./PackingListsSection');

const handlers = { onDateChange: vi.fn(), onByRegionChange: vi.fn(), onNoLorryOnlyChange: vi.fn() };
function renderSection(opts: { byRegion?: boolean; noLorryOnly?: boolean } = {}) {
  return render(
    <PackingListsSection
      date="2026-08-26"
      warehouseId={null}
      byRegion={opts.byRegion ?? false}
      noLorryOnly={opts.noLorryOnly ?? false}
      {...handlers}
    />,
  );
}

afterEach(() => {
  cleanup();
  state.data = undefined; state.isLoading = false; state.error = null;
  printAll.mockClear(); printOne.mockClear(); printRegions.mockClear();
  regionState.data = undefined; regionState.isLoading = false; regionState.error = null;
  Object.values(handlers).forEach((h) => h.mockClear());
});

const row = (over: Partial<PackingListRow>): PackingListRow => ({
  trip_id: 'trip-1',
  source: 'trip',
  trip_no: 'TRIP-2608-001',
  trip_date: '2026-08-26',
  trip_status: 'PLANNED',
  lorry_plate: 'WXY 1234',
  driver_name: 'Ah Meng',
  driver_phone: null,
  helper_1_name: null,
  helper_2_name: null,
  warehouse_name: 'Main Depot',
  stop_count: 3,
  do_count: 3,
  units: 6,
  m3_milli: 3400,
  stops: [
    { stop_no: 1, stop_type: 'DELIVERY', customer_name: 'Alpha', address: null, do_id: 'a', do_number: 'DO-1', do_status: 'DISPATCHED', do_missing: false, so_doc_no: null, phone: null, time_range: null, company_code: null, company_label: null, units: 2, items: [] },
    { stop_no: 2, stop_type: 'DELIVERY', customer_name: 'Bravo', address: null, do_id: 'b', do_number: 'DO-2', do_status: 'DISPATCHED', do_missing: false, so_doc_no: null, phone: null, time_range: null, company_code: null, company_label: null, units: 2, items: [] },
    { stop_no: 3, stop_type: 'DELIVERY', customer_name: 'Charlie', address: null, do_id: 'c', do_number: 'DO-3', do_status: 'LOADED', do_missing: false, so_doc_no: null, phone: null, time_range: null, company_code: null, company_label: null, units: 2, items: [] },
  ],
  ...over,
});

describe('PackingListsSection', () => {
  it('renders one row per trip of the day', () => {
    state.data = {
      date: '2026-08-26',
      lists: [
        row({}),
        row({ trip_id: 't2', trip_no: 'TRIP-2608-002', lorry_plate: 'ABC 999' }),
        row({ trip_id: 't3', trip_no: 'TRIP-2608-003', lorry_plate: 'DEF 111' }),
      ],
    };
    renderSection();
    expect(screen.getByText('TRIP-2608-001')).toBeTruthy();
    expect(screen.getByText('ABC 999')).toBeTruthy();
    expect(screen.getByText('DEF 111')).toBeTruthy();
    expect(screen.getAllByRole('row').length).toBe(4);
  });

  it('rolls the member delivery orders up into the owner ladder', () => {
    state.data = { date: '2026-08-26', lists: [row({})] };
    renderSection();
    expect(screen.getByText('Loaded 2/3')).toBeTruthy();
  });

  it('shows a dash — never a confident zero — when no delivery order could be read', () => {
    state.data = {
      date: '2026-08-26',
      lists: [row({
        do_count: 0,
        units: 0,
        m3_milli: null,
        stops: [{ stop_no: 1, stop_type: 'DELIVERY', customer_name: 'Alpha', address: null, do_id: 'a', do_number: null, do_status: null, do_missing: true, so_doc_no: null, phone: null, time_range: null, company_code: null, company_label: null, units: 0, items: [] }],
      })],
    };
    renderSection();
    const body = screen.getAllByRole('row')[1];
    expect(within(body).queryByText(/Delivered 0\/0/)).toBeNull();
    expect(within(body).queryByText(/0\.00 m³/)).toBeNull();
    expect(within(body).getAllByText('—').length).toBeGreaterThanOrEqual(2);
  });

  it('reports what it looked for when the day has no lorries, and claims nothing about the business', () => {
    state.data = { date: '2026-08-26', lists: [] };
    renderSection();
    expect(screen.getByText(/No lorry has delivery orders on this day yet\./)).toBeTruthy();
  });

  it('a lorry from the board crew (no trip) is listed but offers no scan QR', () => {
    state.data = { date: '2026-08-26', lists: [row({}), row({ trip_id: 'crew:BNM 5520', trip_no: null, lorry_plate: 'BNM 5520', source: 'crew' })] };
    renderSection();
    expect(screen.getByText('BNM 5520')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'QR' })).toHaveLength(1);
  });

  it('surfaces a failed read as a failure rather than as an empty day', () => {
    state.error = new Error('load_failed');
    renderSection();
    expect(screen.getByText(/Could not load the packing lists/)).toBeTruthy();
    expect(screen.queryByText(/This day has no trips\./)).toBeNull();
  });

  it('prints every lorry of the day into one file from one button', async () => {
    const lists = [row({}), row({ trip_id: 't2', lorry_plate: 'ABC 999' })];
    state.data = { date: '2026-08-26', lists };
    renderSection();
    fireEvent.click(screen.getByRole('button', { name: /Print all for 2026\/08\/26/ }));
    await waitFor(() => expect(printAll).toHaveBeenCalledTimes(1));
    expect(printAll).toHaveBeenCalledWith(lists, { date: '2026-08-26', action: 'print', scope: 'tms' });
    expect(new Set(seenScopes)).toEqual(new Set(['tms']));
  });

  it('offers no print-all when the day has no lorries', () => {
    state.data = { date: '2026-08-26', lists: [] };
    renderSection();
    expect((screen.getByRole('button', { name: /Print all for/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('By region lists every DO of the day across companies and prints all regions in one file', async () => {
    const region = (over: Partial<PackingRegionRow>): PackingRegionRow => ({
      region: 'KL', label: 'KL', do_count: 3, customer_count: 3, units: 7, lorry_plates: ['W1591T'], not_arranged: 1, dos: [], ...over,
    });
    const regions = [region({}), region({ region: 'JB', label: 'JB', lorry_plates: [], not_arranged: 2, do_count: 2 })];
    regionState.data = { date: '2026-08-26', unassigned_only: false, regions };
    renderSection({ byRegion: true });
    expect(regionState.lastEnabled).toBe(true);
    expect(regionState.lastUnassigned).toBe(false);
    expect(screen.getByText('JB')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Print all 2 regions for 2026\/08\/26/ }));
    await waitFor(() => expect(printRegions).toHaveBeenCalledTimes(1));
    expect(printRegions).toHaveBeenCalledWith(regions, { date: '2026-08-26', action: 'print', scope: 'tms' });
    expect(new Set(seenScopes)).toEqual(new Set(['tms']));
  });

  it('the switch, the date and the no-lorry filter report to the page that owns the URL', () => {
    state.data = { date: '2026-08-26', lists: [] };
    renderSection();
    expect(regionState.lastEnabled).toBe(false);
    expect(screen.queryByLabelText(/Only delivery orders without a lorry/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /By region/ }));
    expect(handlers.onByRegionChange).toHaveBeenCalledWith(true);
    cleanup();
    renderSection({ byRegion: true, noLorryOnly: true });
    expect(regionState.lastUnassigned).toBe(true);
    fireEvent.click(screen.getByLabelText(/Only delivery orders without a lorry/));
    expect(handlers.onNoLorryOnlyChange).toHaveBeenCalledWith(false);
  });
});
