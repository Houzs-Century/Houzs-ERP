import { createElement, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/* Owner 2026-12-15: an upgrade price went up, and the commission of the orders
   sold before it moved with it. An order takes out the price of its own day. */
const api = vi.hoisted(() => ({ authedFetch: vi.fn(), data: {} as Record<string, unknown> }));
vi.mock('./apiClient', () => ({ authedFetch: api.authedFetch, bearerToken: vi.fn() }));
const loaded = (data: unknown) => ({ data, isLoading: false, error: null });
vi.mock('./commission-api', () => ({
  fetchDeliveryFeeDeductions: async () => api.data.deductions,
  useCommissionConfig: () => loaded(api.data.config),
  useCommissionProfiles: () => loaded(api.data.profiles),
  useCommissionKpiItems: () => loaded(api.data.rules),
  useCommissionOverrideLevels: () => loaded(api.data.none),
  useShowroomTargets: () => loaded(api.data.none),
  usePayoutPeriod: () => loaded(null),
  useLockedState: () => loaded(null),
  useKpiOrderCredits: () => loaded(api.data.credits),
}));
vi.mock('./queries', () => ({ useMfgCatalog: () => ({ ...loaded(api.data.catalog), dataUpdatedAt: api.data.catalogAt }) }));
vi.mock('./last-answer', () => ({ isLastAnswer: (at: unknown) => at === 'the last visit' }));
vi.mock('./kpi-rule-targets-queries', () => ({ useKpiTargets: () => api.data.targets }));

import { useCommissionReport } from './commission-engine';

Object.assign(api.data, {
  none: [], deductions: [], credits: [],
  config: {
    baseBps: 100, personalKpiThresholdCenti: 10_000_000, personalKpiBonusBps: 50,
    showroomKpiThresholdCenti: 40_000_000, showroomKpiBonusBps: 50,
    overrideBaseBps: 50, overrideKpiBonusBps: 50, overrideMode: 'showroom',
  },
  profiles: [{
    staffId: 'amy', staffName: 'Amy', staffCode: 'A', tier: 'sales', showroomId: 'r1', showroomName: 'Room',
    active: true, countsTowardGroup: true,
  }],
  rules: [
    { id: 'fabric', flagType: 'fabric', ref: 'EM', label: 'EMBRACE' },
    { id: 'latex', flagType: 'special', ref: 'Latex Seat', label: 'Latex Seat' },
  ].map((r) => ({ ...r, refs: [], bonusCenti: 1_000, qtyTiers: [], countsAsRevenue: false, active: true, effectiveFrom: null })),
  catalog: [{ code: 'ANNSA-1S', category: 'SOFA', modelId: 'm1' }],
  targets: { options: {}, ready: { product: false, category: false, fabric: false, special: false } },
});

const prices = (from: string, sofaTier2Delta: number, latexSen: number) => ({
  from,
  addonConfig: { sofaTier2Delta, sofaTier3Delta: 0, bedframeTier2Delta: 0, bedframeTier3Delta: 0 },
  fabrics: [{ id: 'EM', sofaTier: 'PRICE_2', bedframeTier: null }],
  modelOverrides: [], compartmentOverrides: [],
  specialAddons: [{ code: 'Latex Seat', sellingPriceSen: latexSen, optionGroups: [], compartmentPrices: [] }],
});
const PRICES = [prices('2000-01-01', 100, 40_000), prices('2026-11-20', 150, 45_000), prices('2026-12-01', 900, 90_000)];
const ORDERS = { A: '2026-11-19', B: '2026-11-20', C: '2026-11-30' };
const LINE = {
  item_code: 'ANNSA-1S', item_group: 'sofa', qty: 1, total_sen: 300_000,
  variants: { fabricId: 'EM', specials: ['Latex Seat'] },
};

const read = (path: string): unknown => {
  if (path.startsWith('/mfg-sales-orders/lines-batch')) {
    return { lines: Object.fromEntries(Object.keys(ORDERS).map((d) => [d, [LINE]])) };
  }
  if (path.startsWith('/mfg-sales-orders?')) {
    return {
      total: 3,
      salesOrders: Object.entries(ORDERS).map(([doc_no, so_date]) => ({
        doc_no, so_date, salesperson_id: 'amy', status: 'CONFIRMED', on_hold: false,
        mattress_sofa_sen: 300_000, bedframe_sen: 0, accessories_sen: 0, others_sen: 0, total_revenue_sen: 300_000,
      })),
    };
  }
  if (path === '/upgrade-prices') return { prices: PRICES, changes: [] };
  throw new Error(`unexpected read ${path}`);
};

const run = () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useCommissionReport('2026-11-16', '2026-12-15'), {
    wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children),
  });
};

beforeEach(() => { api.authedFetch.mockReset().mockImplementation(async (path: string) => read(path)); });

/* Owner 2026-12-23: commission and every target use the figure after a delivery
   fee not collected has been taken off, and a close records it. */
describe('a delivery fee not collected', () => {
  it('lowers the person, the group, the commission and the record of a close', async () => {
    const { result: before } = run();
    await waitFor(() => expect(before.current.report).not.toBeNull());
    api.data.deductions = [{ docNo: 'A', amountCenti: 25_000, reason: 'Delivery fee not collected' }];
    const { result: after } = run();
    await waitFor(() => expect(after.current.report).not.toBeNull());
    api.data.deductions = [];
    const [b, a] = [before, after].map((r) => r.current.report!.showrooms[0]!);
    expect(b!.showroomGoodsCenti - a!.showroomGoodsCenti).toBe(25_000);
    expect(b!.rows[0]!.personalGoodsCenti - a!.rows[0]!.personalGoodsCenti).toBe(25_000);
    expect(b!.rows[0]!.personalCommissionCenti - a!.rows[0]!.personalCommissionCenti).toBe(250);
    // The fixed KPI amounts and the KPI exclusion are not touched.
    expect(a!.rows[0]!.itemKpiCenti).toBe(b!.rows[0]!.itemKpiCenti);
    const order = a!.rows[0]!.orders.find((o) => o.docNo === 'A')!;
    expect(order).toMatchObject({ productsCenti: 225_000, serviceCenti: 25_000, totalCenti: 300_000, deliveryFee: { centi: 25_000 } });
    expect(after.current.report!.baselines.find((x) => x.docNo === 'A')!.goodsCenti).toBe(275_000);
  });
});

/* Owner 2026-12-25: 2990-SO-2608-046, placed before EMBRACE's start date and
   upgraded to it in November. That order only. */
describe('an item KPI credited to one named order', () => {
  const credit = (over = {}) => ({
    docNo: 'OLD', kpiItemId: 'fabric', staffId: 'amy', creditedOn: '2026-11-25', reason: 'Upgraded', ...over,
  });
  const rowWith = async (credits: unknown[]) => {
    api.data.credits = credits;
    const { result } = run();
    await waitFor(() => expect(result.current.report).not.toBeNull());
    api.data.credits = [];
    return { row: result.current.report!.showrooms[0]!.rows[0]!, report: result.current.report! };
  };

  it('adds the KPI amount and nothing else, and is not recorded by a lock', async () => {
    const before = await rowWith([]);
    const after = await rowWith([credit()]);
    expect(after.row.itemKpiCenti - before.row.itemKpiCenti).toBe(1_000);
    expect(after.row.totalCenti - before.row.totalCenti).toBe(1_000);
    expect(after.row.personalGoodsCenti).toBe(before.row.personalGoodsCenti);
    expect(after.report.baselines).toEqual(before.report.baselines);
    expect(after.row.orders.find((o) => o.docNo === 'OLD'))
      .toMatchObject({ productsCenti: 0, kpiEarnedCenti: 1_000, kpiCredit: 'Upgraded' });
  });

  it.each([
    ['its date is in another period', { creditedOn: '2026-12-16' }],
    ['its rule already counted the order', { docNo: 'A' }],
  ])('pays nothing when %s', async (_why, over) => {
    const before = await rowWith([]);
    const after = await rowWith([credit(over)]);
    expect(after.row.itemKpiCenti).toBe(before.row.itemKpiCenti);
    expect(after.row.orders).toEqual(before.row.orders);
  });
});

describe('upgrade prices in the commission', () => {
  it('takes out of each order the prices of its own day', async () => {
    const { result } = run();
    await waitFor(() => expect(result.current.report).not.toBeNull());
    const [row] = result.current.report!.showrooms[0]!.rows;
    expect(Object.fromEntries(row!.orders.map((o) => [o.docNo, o.kpiItemCenti]))).toEqual({
      A: 10_000 + 40_000, B: 15_000 + 45_000, C: 15_000 + 45_000,
    });
    expect(row!.personalGoodsCenti).toBe(900_000 - 170_000);
  });

  it.each([
    ['fails', () => { throw new Error('prices down'); }, /prices down/],
    ['comes back empty', () => ({ prices: [], changes: [] }), /came back empty/],
  ])('pays nobody when the read of the prices %s', async (_how, answer, message) => {
    api.authedFetch.mockImplementation(async (path: string) => (path === '/upgrade-prices' ? answer() : read(path)));
    const { result } = run();
    await waitFor(() => expect(result.current.error).not.toBeNull());
    expect(String(result.current.error)).toMatch(message);
    expect(result.current.report).toBeNull();
  });
});

// The POS opens with the catalogue of the last visit (last-answer.ts). A payout is not worked out by it.
it('waits for today’s catalogue', async () => {
  api.data.catalogAt = 'the last visit';
  const { result, rerender } = run();
  await waitFor(() => expect(api.authedFetch.mock.calls.some(([path]) => path.startsWith('/mfg-sales-orders/lines-batch'))).toBe(true));
  await new Promise((r) => setTimeout(r, 50));
  expect(result.current).toMatchObject({ isLoading: true, report: null, error: null });
  api.data.catalogAt = 'just now';
  rerender();
  await waitFor(() => expect(result.current.report).not.toBeNull());
});
