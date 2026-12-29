import { fmtDate, fmtDateTime } from '../../../../../shared/src/vendor/shared/format';
import type { PickupSlot } from './courier-parcels';

/** One SO line of `GET /delivery-orders-mfg/postage-ready`: all of what is left of it goes by post. */
export type ReadyLine = {
  soItemId: string; itemCode: string; description: string | null; qty: number; valueSen: number; warehouseId: string | null; warehouseName: string | null;
};

/** An SO that can go by courier now. `address`: where its parcel goes, as one line. `problem`: what to correct on the SO first. */
export type ReadySo = {
  soNumber: string; customerName: string | null; phone: string | null; address: string | null; state: string | null; postcode: string | null; problem: string | null; lines: ReadyLine[];
};

/** The parcel's `details` in the TMS contract. */
export type ParcelDetails = {
  returnWarehouseId: string; weightG: number; lengthMm: number | null; widthMm: number | null; heightMm: number | null; declaredValueSen: number;
};

export type NewParcel = { warehouseId: string; lines: Array<{ soItemId: string; qty: number }>; details: ParcelDetails };

/** What staff key in for one parcel. */
export type Measures = { kg: string; size: readonly [string, string, string] };
export type ParcelPlan = Measures & { key: number; lineIds: readonly string[] };
export type SoPlan = { so: ReadySo; parcels: readonly ParcelPlan[] };

/** The order of `Measures.size`. */
export const SIDES = ['Length', 'Width', 'Height'] as const;
export const MOST_PARCELS = 100;
const OVER_G = 100;
const MOST_G = 30_000;
const MOST_MM = 1_250;
const EMPTY: Measures = { kg: '', size: ['', '', ''] };

const scaled = (text: string, by: number): number | null => {
  const t = text.trim().replace(',', '.');
  return /^\d+(\.\d+)?$/.test(t) ? Math.round(Number(t) * by) : null;
};

export type Measured = { weightG: number; lengthMm: number | null; widthMm: number | null; heightMm: number | null };

/** The weight and size in the contract's units, or what is wrong with them. The limits are SPX's own. */
export function measured({ kg, size }: Measures): Measured | { problem: string } {
  const weightG = scaled(kg, 1000);
  if (weightG === null || weightG <= OVER_G || weightG > MOST_G) return { problem: 'Weight required, over 0.1 and up to 30 kg' };
  if (size.every((s) => s.trim() === '')) return { weightG, lengthMm: null, widthMm: null, heightMm: null };
  if (size.some((s) => s.trim() === '')) return { problem: 'Fill in L, W and H, or leave all three empty' };
  const [lengthMm, widthMm, heightMm] = size.map((s) => scaled(s, 10));
  if (!lengthMm || !widthMm || !heightMm) return { problem: 'Size must be numbers over 0' };
  if (Math.max(lengthMm, widthMm, heightMm) > MOST_MM) return { problem: 'Each side at most 125 cm' };
  return { weightG, lengthMm, widthMm, heightMm };
}

export const linesOf = (so: ReadySo, p: Pick<ParcelPlan, 'lineIds'>): ReadyLine[] => so.lines.filter((l) => p.lineIds.includes(l.soItemId));
export const itemName = (l: Pick<ReadyLine, 'description' | 'itemCode'>): string => l.description?.trim() || l.itemCode;
export const itemsText = (lines: readonly Pick<ReadyLine, 'description' | 'itemCode' | 'qty'>[]): string => lines.map((l) => `${itemName(l)} x${l.qty}`).join(', ');
export const valueOf = (lines: readonly ReadyLine[]): number => lines.reduce((sum, l) => sum + l.valueSen, 0);
export const warehousesOf = (lines: readonly ReadyLine[]): string[] => [...new Set(lines.map((l) => l.warehouseName ?? '-'))];
export const shipToReady = (so: Pick<ReadySo, 'state' | 'postcode'>): string => [so.state, so.postcode].filter(Boolean).join(' ') || '-';

/** One parcel for each warehouse the SO's goods leave from. */
export function plansFor(sos: readonly ReadySo[]): SoPlan[] {
  return sos.map((so) => ({
    so,
    parcels: [...new Set(so.lines.map((l) => l.warehouseId))].map((w, key) => ({
      ...EMPTY, key, lineIds: so.lines.filter((l) => l.warehouseId === w).map((l) => l.soItemId),
    })),
  }));
}

/** What staff can change in step 1. */
export type PlanEdit =
  | { t: 'move'; soNumber: string; soItemId: string; to: number }
  | { t: 'add'; soNumber: string }
  | { t: 'remove'; soNumber: string; key: number }
  | { t: 'measure'; soNumber: string; key: number; to: Partial<Measures> };

function editSo(plan: SoPlan, e: PlanEdit): SoPlan {
  const { parcels } = plan;
  switch (e.t) {
    case 'move':
      return { ...plan, parcels: parcels.map((p) => ({ ...p, lineIds: [...p.lineIds.filter((id) => id !== e.soItemId), ...(p.key === e.to ? [e.soItemId] : [])] })) };
    case 'add':
      return { ...plan, parcels: [...parcels, { ...EMPTY, key: Math.max(...parcels.map((p) => p.key)) + 1, lineIds: [] }] };
    case 'remove':
      return { ...plan, parcels: parcels.filter((p) => p.key !== e.key || p.lineIds.length > 0) };
    case 'measure':
      return { ...plan, parcels: parcels.map((p) => (p.key === e.key ? { ...p, ...e.to } : p)) };
  }
}

export const editPlans = (plans: readonly SoPlan[], e: PlanEdit): SoPlan[] => plans.map((p) => (p.so.soNumber === e.soNumber ? editSo(p, e) : p));

/** Why this parcel cannot be made yet, or null. */
export function parcelProblem(so: ReadySo, p: ParcelPlan): string | null {
  const lines = linesOf(so, p);
  if (lines.length === 0) return 'No items - remove this parcel';
  if (new Set(lines.map((l) => l.warehouseId)).size > 1) return 'Items from 2 warehouses - one parcel must come from one warehouse';
  const m = measured(p);
  return 'problem' in m ? m.problem : null;
}

export type PlannedParcel = { so: ReadySo; plan: ParcelPlan; place: string };

/** Every parcel of the plans, with its place in its SO. */
export const plannedParcels = (plans: readonly SoPlan[]): PlannedParcel[] =>
  plans.flatMap(({ so, parcels }) => parcels.map((plan, i) => ({ so, plan, place: `Parcel ${i + 1} of ${parcels.length}` })));

/** Why step 1 is not finished for the whole list, or null. A parcel's own problem is shown on the parcel. */
export function plansProblem(plans: readonly SoPlan[]): string | null {
  const parcels = plannedParcels(plans);
  if (parcels.length > MOST_PARCELS) return `At most ${MOST_PARCELS} parcels at a time. Untick some SOs.`;
  return parcels.some(({ so, plan }) => parcelProblem(so, plan) !== null) ? 'Check every parcel first.' : null;
}

/** The body lines of `POST /parcels`. A failed delivery comes back to the warehouse it left from. */
export function newParcels(plans: readonly SoPlan[]): NewParcel[] {
  return plannedParcels(plans).map(({ so, plan }) => {
    const lines = linesOf(so, plan);
    const m = measured(plan);
    const warehouseId = lines[0]?.warehouseId ?? null;
    if ('problem' in m || warehouseId === null) throw new Error(`${so.soNumber}: ${'problem' in m ? m.problem : 'no warehouse'}`);
    return {
      warehouseId,
      lines: lines.map((l) => ({ soItemId: l.soItemId, qty: l.qty })),
      details: { returnWarehouseId: warehouseId, ...m, declaredValueSen: valueOf(lines) },
    };
  });
}

export const slotKey = (s: PickupSlot): string => `${s.start}|${s.end}`;
export const slotDay = (s: PickupSlot): string => fmtDate(s.start);
export const slotHours = (s: PickupSlot): string => `${fmtDateTime(s.start).split(' ')[1]} - ${fmtDateTime(s.end).split(' ')[1]}`;
export const slotDays = (slots: readonly PickupSlot[]): string[] => [...new Set(slots.map(slotDay))];
export const slotsOn = (slots: readonly PickupSlot[], day: string): PickupSlot[] => slots.filter((s) => slotDay(s) === day);

/** The ready SOs a search finds: SO number, customer, phone or item. */
export function findReady(sos: readonly ReadySo[], search: string): ReadySo[] {
  const term = search.trim().toLowerCase();
  if (term === '') return [...sos];
  return sos.filter((s) => [s.soNumber, s.customerName, s.phone, ...s.lines.flatMap((l) => [l.itemCode, l.description])].some((v) => v?.toLowerCase().includes(term)));
}
