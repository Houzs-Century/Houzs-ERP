import { beforeEach, describe, expect, it, vi } from 'vitest';

const send = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/tmsClient', () => ({ tms: { get: send } }));

import {
  courierTabOf, fetchAllParcels, lateBy, otherSos, parcelFee, parcelIsRed, parcelPill, parcelPlace, parcelsPath, parcelWeight, slotText, statusSummary,
  type ParcelList,
} from './courier-parcels';
import { parcel } from './courier-parcels.fixture';

const page = (n: number, total: number, ids: string[]): ParcelList => ({
  salesOrders: ids.map((id) => ({ soNumber: `SO-${id}`, parcels: [parcel({ doId: id })] })), page: n, pageSize: 2, totalSalesOrders: total, soNumbersComplete: true,
});

beforeEach(() => send.mockReset());

describe('parcelsPath', () => {
  it('asks for the statuses of the tab, in the words of the contract', () => {
    const q = new URLSearchParams(parcelsPath({ tab: 'created', search: ' HC-SO-1 ', page: 2 }).split('?')[1]);
    expect(q.get('status')).toBe('BOOKED,PACKED,IN_TRANSIT,DELIVERING,DELIVERED,PROBLEM');
    expect(q.get('search')).toBe('HC-SO-1');
    expect(q.get('page')).toBe('2');
  });
  it('asks for every parcel on the All tab, and leaves an empty search out', () => {
    expect(parcelsPath({ tab: 'all', search: '  ', page: 1 })).toBe('/parcels?page=1');
  });
  it('cuts a search the TMS would refuse', () => {
    expect(new URLSearchParams(parcelsPath({ tab: 'all', search: 'x'.repeat(150), page: 1 }).split('?')[1]).get('search')).toHaveLength(100);
  });
});

describe('courierTabOf', () => {
  it('opens the first tab for an unknown name', () => {
    expect(courierTabOf('nope')).toBe('ready');
    expect(courierTabOf('pickup-failed')).toBe('pickup-failed');
  });
});

describe('lateBy', () => {
  const now = Date.parse('2026-12-29T12:00:00Z');
  const slot = { start: '2026-12-26T06:00:00Z', end: '2026-12-26T10:00:00Z' };
  it('counts whole days from the end of the pickup slot, or from the packing when that is later', () => {
    expect(lateBy({ pickupSlot: slot, statusAt: '2026-12-26T01:00:00Z' }, now)).toBe('3 days');
    expect(lateBy({ pickupSlot: slot, statusAt: '2026-12-28T09:00:00Z' }, now)).toBe('1 day');
  });
  it('counts from the packing without a slot, and never shows less than a day', () => {
    expect(lateBy({ pickupSlot: null, statusAt: '2026-12-27T10:00:00Z' }, now)).toBe('2 days');
    expect(lateBy({ pickupSlot: null, statusAt: '2026-12-29T11:00:00Z' }, now)).toBe('1 day');
    expect(lateBy({ pickupSlot: null, statusAt: null }, now)).toBe('-');
  });
});

describe('parcelPill', () => {
  it('shows the words of the courier', () => {
    expect(parcelPill({ status: 'PROBLEM', statusLabel: 'Pickup Failed' })).toEqual({ text: 'Pickup Failed', tone: 'red' });
  });
  it('tells a draft without a courier order from a cancelled DO', () => {
    expect(parcelPill({ status: null, statusLabel: null }).text).toBe('Not booked');
    expect(parcelPill({ status: null, statusLabel: 'Cancelled' }).text).toBe('Cancelled');
  });
});

describe('parcelFee', () => {
  it('is red only above 20% over the estimate', () => {
    expect(parcelFee({ feeEstimateSen: 1000, feeActualSen: 1200 })).toMatchObject({ note: 'Within 20%', over: false });
    expect(parcelFee({ feeEstimateSen: 1000, feeActualSen: 1201 })).toMatchObject({ note: 'Over 20% - check (+20%)', over: true });
  });
  it('never judges a fee without an estimate or without a charge', () => {
    expect(parcelFee({ feeEstimateSen: null, feeActualSen: 900 })).toEqual({ text: '- / RM 9.00', note: null, over: false });
    expect(parcelFee({ feeEstimateSen: 0, feeActualSen: 900 }).over).toBe(false);
    expect(parcelFee({ feeEstimateSen: 950, feeActualSen: null })).toEqual({ text: 'RM 9.50 / -', note: 'Not billed yet', over: false });
  });
});

describe('a parcel row', () => {
  it('is red when the TMS says so, or for the fee', () => {
    expect(parcelIsRed(parcel({}))).toBe(false);
    expect(parcelIsRed(parcel({ needsAttention: true }))).toBe(true);
    expect(parcelIsRed(parcel({ feeEstimateSen: 500, feeActualSen: 900 }))).toBe(true);
  });
  it('names its place only among several parcels', () => {
    expect(parcelPlace({ parcelNo: 2, parcelCount: 3 })).toBe('Parcel 2 of 3');
    expect(parcelPlace({ parcelNo: 1, parcelCount: 1 })).toBeNull();
    expect(parcelPlace({ parcelNo: null, parcelCount: 2 })).toBeNull();
  });
  it('shows the billed weight only when it differs', () => {
    expect(parcelWeight({ weightG: 1500, billedWeightG: 1500 })).toEqual({ text: '1.50 kg', note: null });
    expect(parcelWeight({ weightG: 1500, billedWeightG: 2000 }).note).toBe('Billed 2.00 kg');
    expect(parcelWeight({ weightG: null, billedWeightG: null }).text).toBe('-');
  });
  it('shows the pickup slot in Malaysian time', () => {
    expect(slotText({ start: '2026-12-29T02:00:00.000Z', end: '2026-12-29T11:00:00.000Z' })).toBe('2026/12/29 10:00 - 19:00');
    expect(slotText({ start: '2026-12-29T02:00:00.000Z', end: '2026-12-29T17:00:00.000Z' })).toBe('2026/12/29 10:00 - 2026/12/30 01:00');
    expect(slotText(null)).toBe('-');
  });
  it('names the other SOs of the parcel', () => {
    expect(otherSos({ soNumbers: ['A', 'B'] }, 'A')).toEqual(['B']);
  });
});

describe('statusSummary', () => {
  it('counts the parcels of each status', () => {
    expect(statusSummary([parcel({}), parcel({}), parcel({ status: 'DELIVERED', statusLabel: 'Delivered' })])).toBe('2 Pending Pickup, 1 Delivered');
  });
});

describe('fetchAllParcels', () => {
  it('reads every page, and a parcel that moved between pages counts once', async () => {
    send.mockResolvedValueOnce(page(1, 3, ['a', 'b'])).mockResolvedValueOnce(page(2, 3, ['b', 'c']));
    expect((await fetchAllParcels('all', '', null)).map((p) => p.doId)).toEqual(['a', 'b', 'c']);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('stops at an empty page even when the total says there is more', async () => {
    send.mockResolvedValueOnce(page(1, 9, ['a', 'b'])).mockResolvedValueOnce(page(2, 9, []));
    expect(await fetchAllParcels('all', '', null)).toHaveLength(2);
  });
});
