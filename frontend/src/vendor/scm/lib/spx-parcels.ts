import { fmtDate, fmtDateTime } from '../../../../../shared/src/vendor/shared/format';
import type { PickupSlot } from './courier-parcels';
import { EMPTY, fillFor, measureNote, refilled, scaled, type ItemMeasures, type MeasureNote, type Measures } from './pack-measures';

export type { Measures } from './pack-measures';

/** One SO line of `GET /delivery-orders-mfg/postage-ready`: all of what is left of it goes by post. */
export type ReadyLine = ItemMeasures & {
  soItemId: string; itemCode: string; description: string | null; qty: number; valueSen: number; warehouseId: string | null; warehouseName: string | null;
};

/** The customer's answer on the address; null = none, staff converted the SO. */
export type PostageAddressStatus = 'CONFIRMED' | 'TO_UPDATE';
export const ADDRESS_TO_UPDATE = 'Address to update';
/** The Address Status of an SO in "Address confirmed". */
export const readyAddress = (s: Pick<ReadySo, 'addressStatus'>): { label: string; tone: 'green' | 'amber' | 'red' } =>
  (s.addressStatus === 'CONFIRMED' ? { label: 'Confirmed', tone: 'green' }
    : s.addressStatus === 'TO_UPDATE' ? { label: ADDRESS_TO_UPDATE, tone: 'red' } : { label: 'Not confirmed by customer', tone: 'amber' });

/** An SO with an address to update that is on no list: its postage DOs are already made (`doNumbers`), or for example it has goods for the lorry now (none). */
export type AddressUpdate = { soNumber: string; customerName: string | null; doNumbers: string[]; words: string };
/** Why the SO of a red notice is on no list. */
export const unlistedWhy = (u: Pick<AddressUpdate, 'doNumbers'>): string => (u.doNumbers.length === 0
  ? 'The customer replied, but this SO is on no postage list now, for example because it has goods for the lorry.'
  : `The customer replied after ${u.doNumbers.join(', ')} ${u.doNumbers.length === 1 ? 'was' : 'were'} made.`);

/** An SO that can go by courier now. SOs with the same `customer` may share a parcel. `address`: where its parcel goes, as one line. `problem`: what to correct on the SO first. */
export type ReadySo = {
  soNumber: string; customer: string; customerName: string | null; phone: string | null; address: string | null; state: string | null; postcode: string | null; addressStatus: PostageAddressStatus | null; problem: string | null; lines: ReadyLine[];
};

/** The parcel's `details` in the TMS contract. */
export type ParcelDetails = {
  returnWarehouseId: string; weightG: number; lengthMm: number | null; widthMm: number | null; heightMm: number | null; declaredValueSen: number;
};

export type NewParcel = { warehouseId: string; addressSoNumber?: string; lines: Array<{ soItemId: string; qty: number }>; details: ParcelDetails };

/** `key` is unique in the whole form. `lineIds` may hold goods of other SOs of the customer. `addressSo`: the SO staff picked when the addresses differ. */
export type ParcelPlan = Measures & { key: number; lineIds: readonly string[]; addressSo: string | null };
/** An SO with the parcels shown on it. It has none when all its goods go in other SOs' parcels. */
export type SoPlan = { so: ReadySo; parcels: readonly ParcelPlan[] };

/** The order of `Measures.size`. */
export const SIDES = ['Length', 'Width', 'Height'] as const;
export const MOST_PARCELS = 100;
/** `MAX_LINES` of backend/src/scm/lib/tms-postage-drafts-parse.ts: more are refused as a software fault, in words that send staff to IT. */
export const MOST_LINES = 200;
const OVER_G = 100;
const MOST_G = 30_000;
const MOST_MM = 1_250;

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

/** The goods in a parcel, SO by SO in number order. The first SO gives the address when all addresses are the same, as in the ERP. */
export const goodsIn = (plans: readonly SoPlan[], p: Pick<ParcelPlan, 'lineIds'>): Array<{ so: ReadySo; lines: ReadyLine[] }> =>
  plans.map(({ so }) => ({ so, lines: so.lines.filter((l) => p.lineIds.includes(l.soItemId)) })).filter((g) => g.lines.length > 0)
    .sort((a, b) => a.so.soNumber.localeCompare(b.so.soNumber));
const linesIn = (plans: readonly SoPlan[], p: Pick<ParcelPlan, 'lineIds'>): ReadyLine[] => goodsIn(plans, p).flatMap((g) => g.lines);
export const itemName = (l: Pick<ReadyLine, 'description' | 'itemCode'>): string => l.description?.trim() || l.itemCode;
export const itemsText = (lines: readonly Pick<ReadyLine, 'description' | 'itemCode' | 'qty'>[]): string => lines.map((l) => `${itemName(l)} x${l.qty}`).join(', ');
export const valueOf = (lines: readonly ReadyLine[]): number => lines.reduce((sum, l) => sum + l.valueSen, 0);
export const warehousesOf = (lines: readonly ReadyLine[]): string[] => [...new Set(lines.map((l) => l.warehouseName ?? '-'))];
export const shipToReady = (so: Pick<ReadySo, 'state' | 'postcode'>): string => [so.state, so.postcode].filter(Boolean).join(' ') || '-';

const emptyParcel = (key: number): ParcelPlan => ({ ...EMPTY, key, lineIds: [], addressSo: null });
const parcelWith = (key: number, lines: readonly ReadyLine[]): ParcelPlan => {
  const { kg, size } = fillFor(lines);
  return { kg, size, key, lineIds: lines.map((l) => l.soItemId), addressSo: null };
};
const nextKey = (plans: readonly SoPlan[]): number => Math.max(-1, ...plans.flatMap((p) => p.parcels.map((x) => x.key))) + 1;
const eachParcel = (plans: readonly SoPlan[], change: (p: ParcelPlan) => ParcelPlan): SoPlan[] =>
  plans.map((plan) => ({ ...plan, parcels: plan.parcels.map(change) }));
const withParcel = (plans: readonly SoPlan[], soNumber: string, parcel: ParcelPlan): SoPlan[] =>
  plans.map((plan) => (plan.so.soNumber === soNumber ? { ...plan, parcels: [...plan.parcels, parcel] } : plan));

/** One parcel for each warehouse the SO's goods leave from. */
export function plansFor(sos: readonly ReadySo[]): SoPlan[] {
  let key = 0;
  return sos.map((so) => ({
    so,
    parcels: [...new Set(so.lines.map((l) => l.warehouseId))]
      .map((w) => parcelWith(key++, so.lines.filter((l) => l.warehouseId === w))),
  }));
}

/** `to` of a move into a new parcel of the item's own SO. */
export const OWN_PARCEL = -1;

/** What staff can change in step 1. */
export type PlanEdit =
  | { t: 'move'; soItemId: string; to: number }
  | { t: 'add'; soNumber: string }
  | { t: 'remove'; key: number }
  | { t: 'measure'; key: number; to: Partial<Measures> };

function onAnSoInIt(plans: readonly SoPlan[]): SoPlan[] {
  const away = plans.flatMap(({ so, parcels }) => parcels.flatMap((p) => {
    const inIt = goodsIn(plans, p);
    return inIt.length === 0 || inIt.some((g) => g.so.soNumber === so.soNumber) ? [] : [{ parcel: p, home: inIt[0]!.so.soNumber }];
  }));
  const stay = plans.map((plan) => ({ ...plan, parcels: plan.parcels.filter((p) => away.every((a) => a.parcel !== p)) }));
  return away.reduce<SoPlan[]>((now, { parcel, home }) => withParcel(now, home, parcel), stay);
}

function moved(plans: readonly SoPlan[], soItemId: string, to: number): SoPlan[] {
  const own = plans.find(({ so }) => so.lines.some((l) => l.soItemId === soItemId))!;
  const target = to === OWN_PARCEL ? nextKey(plans) : to;
  const start = to === OWN_PARCEL ? withParcel(plans, own.so.soNumber, emptyParcel(target)) : plans;
  const changed = eachParcel(start, (p) => {
    const rest = p.lineIds.filter((id) => id !== soItemId);
    if (p.key !== target && rest.length === p.lineIds.length) return p;
    const lineIds = p.key === target ? [...rest, soItemId] : rest;
    const isShared = [p.lineIds, lineIds].some((ids) => goodsIn(plans, { lineIds: ids }).length > 1);
    const before = linesIn(plans, p);
    return { ...p, ...refilled(isShared ? fillFor(before) : p, before, linesIn(plans, { lineIds })), lineIds, addressSo: null };
  });
  const leftItsSo = own.parcels.every((p) => p.key !== target);
  return onAnSoInIt(leftItsSo ? changed.map((plan) => ({ ...plan, parcels: plan.parcels.filter((p) => p.lineIds.length > 0) })) : changed);
}

export function editPlans(plans: readonly SoPlan[], e: PlanEdit): SoPlan[] {
  switch (e.t) {
    case 'move':
      return moved(plans, e.soItemId, e.to);
    case 'add':
      return withParcel(plans, e.soNumber, emptyParcel(nextKey(plans)));
    case 'remove':
      return plans.map((plan) => ({ ...plan, parcels: plan.parcels.filter((p) => p.key !== e.key || p.lineIds.length > 0) }));
    case 'measure':
      return eachParcel(plans, (p) => (p.key === e.key ? { ...p, ...e.to } : p));
  }
}

/** The parcels an item can go in: its SO's own, and those of the customer's other SOs that leave from the same warehouse. */
export function parcelChoices(plans: readonly SoPlan[], { so, parcels }: SoPlan, line: ReadyLine): Array<{ to: number; label: string }> {
  const own = parcels.length === 0 ? [{ to: OWN_PARCEL, label: 'Own parcel' }] : parcels.map((p, i) => ({ to: p.key, label: String(i + 1) }));
  const shared = plans.filter((o) => o.so.soNumber !== so.soNumber && o.so.customer === so.customer).flatMap((o) => o.parcels.flatMap((p, i) => {
    const lines = linesIn(plans, p);
    const fits = line.warehouseId !== null && lines.length > 0 && lines.every((l) => l.warehouseId === line.warehouseId);
    return fits || p.lineIds.includes(line.soItemId) ? [{ to: p.key, label: `With ${o.so.soNumber}, parcel ${i + 1}` }] : [];
  }));
  return [...own, ...shared];
}
/** The key of the parcel an item is in. */
export const parcelOf = (plans: readonly SoPlan[], soItemId: string): number | undefined =>
  plans.flatMap((p) => p.parcels).find((p) => p.lineIds.includes(soItemId))?.key;
/** Whose parcel an item is in, when it is not one shown on its own SO. */
export const sharedWith = (plans: readonly SoPlan[], plan: SoPlan, line: ReadyLine): string | undefined =>
  plan.parcels.some((p) => p.lineIds.includes(line.soItemId)) ? undefined : parcelChoices(plans, plan, line).find((c) => c.to === parcelOf(plans, line.soItemId))?.label;
export const canShare = (plans: readonly SoPlan[]): boolean => new Set(plans.map((p) => p.so.customer)).size < plans.length;
export const SHARE_HINT = 'Only SOs of the same customer, from the same warehouse, can share a parcel.';

/** Why this parcel cannot be made yet, or null. */
export function parcelProblem(plans: readonly SoPlan[], p: ParcelPlan): string | null {
  const lines = linesIn(plans, p);
  if (lines.length === 0) return 'No items - remove this parcel';
  if (new Set(lines.map((l) => l.warehouseId)).size > 1) return 'Items from 2 warehouses - one parcel must come from one warehouse';
  const m = measured(p);
  return 'problem' in m ? m.problem : null;
}

/** What to show under a parcel's weight and size: its problem, and where the numbers come from. */
export function parcelWords(plans: readonly SoPlan[], p: ParcelPlan): { problem: string | null; badWeight: boolean; note: MeasureNote | null } {
  const problem = parcelProblem(plans, p);
  const note = measureNote(p, linesIn(plans, p));
  const badWeight = problem?.startsWith('Weight') === true;
  return { problem: badWeight && note?.tone === 'missing' ? null : problem, badWeight, note };
}

/** True when staff typed a weight themselves; a filled one comes back by itself. */
export const hasTypedWeight = (plans: readonly SoPlan[]): boolean =>
  plans.some(({ parcels }) => parcels.some((p) => p.kg !== '' && p.kg !== fillFor(linesIn(plans, p)).kg));

/** `sos`: every SO with goods in it. `shipTo`: the SO whose address the parcel uses. */
export type PlannedParcel = { plan: ParcelPlan; place: string; sos: ReadySo[]; lines: ReadyLine[]; shipTo: ReadySo };

/** Every parcel of the plans, with its place in the SO it is shown on. */
export const plannedParcels = (plans: readonly SoPlan[]): PlannedParcel[] =>
  plans.flatMap(({ so, parcels }) => parcels.map((plan, i) => {
    const goods = goodsIn(plans, plan);
    const sos = goods.map((g) => g.so);
    return {
      plan, place: `Parcel ${i + 1} of ${parcels.length}`, sos, lines: goods.flatMap((g) => g.lines),
      shipTo: sos.find((s) => s.soNumber === plan.addressSo) ?? sos.at(0) ?? so,
    };
  }));

/** Why step 1 is not finished for the whole list, or null. A parcel's own problem is shown on the parcel. */
export function plansProblem(plans: readonly SoPlan[]): string | null {
  const parcels = plans.flatMap((p) => p.parcels);
  if (parcels.length > MOST_PARCELS) return `At most ${MOST_PARCELS} parcels at a time. Untick some SOs.`;
  if (parcels.reduce((n, p) => n + p.lineIds.length, 0) > MOST_LINES) return `At most ${MOST_LINES} items at a time. Untick some SOs.`;
  return parcels.some((p) => parcelProblem(plans, p) !== null) ? 'Check every parcel first.' : null;
}

/** The body lines of `POST /parcels`. A failed delivery comes back to the warehouse it left from. */
export function newParcels(plans: readonly SoPlan[]): NewParcel[] {
  return plannedParcels(plans).map(({ plan, lines, shipTo }) => {
    const m = measured(plan);
    const warehouseId = lines[0]?.warehouseId ?? null;
    if ('problem' in m || warehouseId === null) throw new Error(`${shipTo.soNumber}: ${'problem' in m ? m.problem : 'no warehouse'}`);
    return {
      warehouseId,
      ...(plan.addressSo === null ? {} : { addressSoNumber: plan.addressSo }),
      lines: lines.map((l) => ({ soItemId: l.soItemId, qty: l.qty })),
      details: { returnWarehouseId: warehouseId, ...m, declaredValueSen: valueOf(lines) },
    };
  });
}

export const ONE_PLACE = {
  title: 'Is this one place?',
  why: 'The SOs in this parcel have different addresses. Check that they are the same place.',
  ask: 'Which address should the parcel use?',
  effect: 'Name, phone and address of the picked SO go on the postage DO and the label. The SOs are not changed.',
  no: 'Not the same place',
  yes: 'Same place, use this address',
} as const;

/** One SO's address as the ERP lists it when the SOs of a parcel have different ones. */
export type SoAddress = Record<'customerName' | 'phone' | 'address1' | 'address2' | 'city' | 'state' | 'postcode', string | null> & { soNumber: string };
export type AddressQuestion = { key: number; items: string; addresses: SoAddress[] };

/** The parcel a refusal of `POST /parcels` asks about, or null when it was refused for another reason. */
export function addressQuestion(refusal: unknown, plans: readonly SoPlan[]): AddressQuestion | null {
  const asked = (refusal as { answer?: { addressesDiffer?: { index: number; addresses: SoAddress[] } | null } | null } | null)?.answer?.addressesDiffer;
  const parcel = asked ? plannedParcels(plans)[asked.index] : undefined;
  return asked && parcel ? { key: parcel.plan.key, items: itemsText(parcel.lines), addresses: asked.addresses } : null;
}
export const addressLines = (a: SoAddress): string[] =>
  [[a.address1, a.address2], [[a.postcode, a.city].filter(Boolean).join(' '), a.state]].map((l) => l.filter(Boolean).join(', ')).filter(Boolean);

export const withAddressOf = (plans: readonly SoPlan[], key: number, soNumber: string): SoPlan[] =>
  eachParcel(plans, (p) => (p.key === key ? { ...p, addressSo: soNumber } : p));
export const withoutAddresses = (plans: readonly SoPlan[]): SoPlan[] => eachParcel(plans, (p) => ({ ...p, addressSo: null }));

/** Gives each SO of a parcel its own parcel. The weight was for all the goods, so it is filled in or asked again. */
export function splitBySo(plans: readonly SoPlan[], key: number): SoPlan[] {
  const parcel = plans.flatMap((p) => p.parcels).find((p) => p.key === key);
  if (!parcel) return [...plans];
  const without = plans.map((plan) => ({ ...plan, parcels: plan.parcels.filter((p) => p.key !== key) }));
  const first = nextKey(plans);
  return goodsIn(plans, parcel).reduce<SoPlan[]>((now, { so, lines }, i) => withParcel(now, so.soNumber, parcelWith(first + i, lines)), without);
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
