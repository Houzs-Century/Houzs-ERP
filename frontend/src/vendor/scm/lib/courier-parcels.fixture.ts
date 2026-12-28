import type { Parcel } from './courier-parcels';

/** A booked parcel for tests. */
export const parcel = (over: Partial<Parcel>): Parcel => ({
  doId: '6f1c2a3e-0000-4000-8000-000000000001', doNumber: 'HC-DO-2612-042', doStatus: 'LOADED', soNumbers: ['HC-SO-2612-107'],
  parcelNo: 1, parcelCount: 1, customerName: 'Tan Mei Ling', state: 'Selangor', postcode: '40000', courier: 'SPX',
  trackingNo: 'SPXMY000000000001', status: 'BOOKED', statusLabel: 'Pending Pickup', statusAt: '2026-12-28T03:15:00.000Z',
  needsAttention: false, bookedAt: '2026-12-28T03:15:00.000Z',
  pickupSlot: { start: '2026-12-29T02:00:00.000Z', end: '2026-12-29T11:00:00.000Z' },
  weightG: 1500, billedWeightG: null, feeEstimateSen: 950, feeActualSen: null, lastError: null, ...over,
});
