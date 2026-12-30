import type { getSupabaseService } from '../../db/supabase';
import type { Env } from '../../types';
import { isServiceLine } from '../shared/service-sku';
import { SO_DELIVERED_OR_BEYOND } from '../shared/so-deliverable-states';
import { scopeToCompanyId } from './companyScope';
import { deliveredDayOf, deliveriesWithDriver, isLocalDeliveryGeography, markedDelivered, plannedDayOf } from './delivery-arrival';
import { isPostageDo, lorryDosOnly } from './delivery-type';
import { mytDateOf } from './my-time';
import { chunkIn, paginateAll } from './paginate-all';
import { readSoParcels, type SoParcel } from './so-parcels';
import { doIdsOfSo, soNumbersOfDos } from './tms-do-so-membership';
import type { CourierStatus } from './tms-parcel-steps';

type Sb = ReturnType<typeof getSupabaseService>;
type SoRow = { status: string | null; customer_state: string | null; customer_country: string | null; amended_delivery_date: string | null; customer_delivery_date: string | null };
type SoLine = { id: string; item_group: string | null; item_code: string; description: string | null; qty: number };
type DoRow = {
  id: string; so_doc_no: string | null; status: string; delivery_type: string | null; created_at: string; time_range: string | null; amended_delivery_date: string | null;
  departure_at: string | null; arrival_at: string | null; delivered_at: string | null; customer_delivered_date: string | null;
  do_date: string | null; customer_delivery_date: string | null; driver_id: string | null;
};
type DoLine = { id: string; delivery_order_id: string; so_item_id: string | null; item_group: string | null; item_code: string; description: string | null; qty: number };

export type TrackedItem = { name: string; qty: number };
export type LorryStep = 'scheduled' | 'on_the_way' | 'arrived' | 'delivered';
/** `date` is the planned day, or the day it was delivered; null when no day may be promised. `at`: when the lorry left or arrived. */
export type TrackedLorry = { step: LorryStep; at: string | null; date: string | null; timeRange: string | null; items: TrackedItem[] };
export type ParcelStage = 'preparing' | 'on_the_way' | 'out_for_delivery' | 'delivered' | 'delayed';
export type TrackedParcel = {
  courier: 'SPX' | null; trackingNo: string | null; trackingUrl: string | null; stage: ParcelStage; at: string | null;
  expectedDelivery: { from: string; to: string } | null;
  steps: Array<{ stage: Exclude<ParcelStage, 'delayed'>; at: string }>;
  items: Array<TrackedItem & { otherSo: string | null }>;
};
/** What the customer's tracking page of one SO shows. `waiting`: goods on no delivery yet. */
export type CustomerTracking = { soNumber: string; allDelivered: boolean; lorries: TrackedLorry[]; parcels: TrackedParcel[]; waiting: TrackedItem[] };

/** Days a link still works after everything on the SO is delivered (owner 2026-12-28, Houzs-TMS D21). */
export const LINK_DAYS_AFTER_DELIVERY = 30;

const STAGE: Record<CourierStatus, ParcelStage | null> = {
  BOOKED: 'preparing', PACKED: 'preparing', IN_TRANSIT: 'on_the_way', DELIVERING: 'out_for_delivery', DELIVERED: 'delivered', PROBLEM: 'delayed', CANCELLED: null,
};

const SO_WITHOUT_PAGE: ReadonlySet<string> = new Set(['DRAFT', 'CANCELLED']);
const nameOf = (l: { description: string | null; item_code: string }): string => l.description?.trim() || l.item_code;
const isGoods = (l: { item_group: string | null; item_code: string }): boolean => !isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code });
const dayOf = (v: string | null): string | null => v?.slice(0, 10) || null;
const daysAfter = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** How far the lorry is today. A tap of another day, or from before a failed visit, belongs to a trip that did not finish. PURE. */
export function lorryStep(d: Pick<DoRow, 'status' | 'departure_at' | 'arrival_at'>, today: string, failedAt: string | null): Exclude<LorryStep, 'delivered'> {
  const ofThisTrip = (tap: string | null): boolean => !!tap && mytDateOf(tap) === today && (!failedAt || Date.parse(tap) > Date.parse(failedAt));
  if (ofThisTrip(d.arrival_at)) return 'arrived';
  if (d.status === 'IN_TRANSIT' && ofThisTrip(d.departure_at)) return 'on_the_way';
  return 'scheduled';
}

type Trip = { step: LorryStep; day: string | null };

async function lorryTrips(sb: Sb, companyId: number, head: SoRow, dos: readonly DoRow[], today: string): Promise<Map<string, Trip>> {
  const open = dos.filter((d) => !markedDelivered(d));
  const [failures, driven] = await Promise.all([
    chunkIn<{ delivery_order_id: string; reported_at: string }>(open.map((d) => d.id), (batch, from, to) =>
      scopeToCompanyId(sb.from('delivery_issues').select('delivery_order_id, reported_at'), companyId)
        .in('delivery_order_id', batch).eq('not_delivered', true).order('id').range(from, to)),
    deliveriesWithDriver(sb, companyId, open),
  ]);
  if (!driven.ok) throw new Error(driven.reason);
  const failedAtOf = new Map(whole(failures, 'the failed visits').sort((a, b) => Date.parse(a.reported_at) - Date.parse(b.reported_at)).map((f) => [f.delivery_order_id, f.reported_at]));
  const local = isLocalDeliveryGeography(head.customer_state, head.customer_country);
  const soDay = dayOf(head.amended_delivery_date) ?? dayOf(head.customer_delivery_date);
  const soSaysDelivered = SO_DELIVERED_OR_BEYOND.has(head.status ?? '') && open.length === dos.length;

  return new Map(dos.map((d): [string, Trip] => {
    if (markedDelivered(d)) return [d.id, { step: 'delivered', day: deliveredDayOf(d) }];
    const planned = dayOf(d.amended_delivery_date) ?? soDay;
    const failedAt = failedAtOf.get(d.id) ?? null;
    const failed = failedAt !== null && (planned === null || mytDateOf(failedAt) >= planned);
    const due = [planned, plannedDayOf(d)].filter((v): v is string => v !== null).sort().at(-1);
    const dayPassed = d.status !== 'DRAFT' && !failed && due !== undefined && due < today;
    if (dayPassed && (soSaysDelivered || (local && driven.ids.has(d.id)))) return [d.id, { step: 'delivered', day: local ? planned ?? due : null }];
    return [d.id, { step: lorryStep(d, today, failedAt), day: local && !failed && planned && planned >= today ? planned : null }];
  }));
}

const httpsOrNull = (url: string | null): string | null => (url?.startsWith('https://') ? url : null);

/** One parcel in the customer's words, without what went wrong; null for a cancelled one. A delayed one gets no link to the courier's page, which names the trouble (owner 2026-12-30). PURE. */
export function parcelForCustomer(p: SoParcel): TrackedParcel | null {
  const stage = STAGE[p.status];
  if (!stage) return null;
  const steps = p.steps.flatMap((s) => {
    const reached = STAGE[s.status];
    return reached && reached !== 'delayed' ? [{ stage: reached, at: s.at }] : [];
  });
  const coming = stage !== 'delivered' && stage !== 'delayed';
  return { courier: p.courier, trackingNo: p.trackingNo, trackingUrl: stage === 'delayed' ? null : httpsOrNull(p.trackingUrl), stage, at: stage === 'delayed' ? null : p.statusAt, expectedDelivery: coming ? p.expectedDelivery : null, steps, items: p.items };
}

/** True once the link of an SO whose goods all arrived by `lastDay` has stopped working. PURE. */
export const linkIsOver = (lastDay: string | null, today: string): boolean => lastDay !== null && today > daysAfter(lastDay, LINK_DAYS_AFTER_DELIVERY);

function whole<T>(r: { data: T[] | null; error: unknown; truncated: boolean }, what: string): T[] {
  if (r.error || r.truncated || !r.data) throw new Error(`Could not read ${what}`);
  return r.data;
}

/**
 * The tracking page of one SO: its lorry DOs, its SPX parcels and the goods still on neither. Null when the SO is gone
 * or cancelled, or everything was delivered more than 30 days ago. A lorry DO in draft shows as scheduled, because
 * lorries deliver on drafts, with only the goods no other DO took. A lorry DO nobody marked counts as delivered by the
 * ERP's own rule (`delivery-arrival.ts`), but not after a failed visit, until it gets a later day. Every read carries company_id.
 * Throws when the ERP's own reads fail; without the TMS the parcels show what their DOs say.
 */
export async function readCustomerTracking(sb: Sb, env: Env, companyId: number, soNumber: string, today: string): Promise<CustomerTracking | null> {
  const so = await scopeToCompanyId(sb.from('mfg_sales_orders').select('status, customer_state, customer_country, amended_delivery_date, customer_delivery_date'), companyId)
    .eq('doc_no', soNumber).maybeSingle();
  if (so.error) throw new Error('Could not read the SO');
  const head = so.data as SoRow | null;
  if (!head || SO_WITHOUT_PAGE.has(head.status ?? '')) return null;

  const [soParcels, members, byHeader, ordered] = await Promise.all([
    readSoParcels(sb, env, companyId, soNumber),
    doIdsOfSo(sb, companyId, soNumber),
    paginateAll<{ id: string }>((from, to) =>
      lorryDosOnly(scopeToCompanyId(sb.from('delivery_orders').select('id'), companyId).eq('so_doc_no', soNumber)).order('id').range(from, to)),
    paginateAll<SoLine>((from, to) =>
      scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, item_group, item_code, description, qty'), companyId)
        .eq('doc_no', soNumber).eq('cancelled', false).order('line_no', { ascending: true, nullsFirst: false }).order('id').range(from, to)),
  ]);
  if (!members.ok) throw new Error(members.message);
  const goods = whole(ordered, 'the SO lines').filter(isGoods);
  const ids = [...new Set([...members.doIds, ...whole(byHeader, 'the DOs').map((d) => d.id)])];
  const [doRows, lineRows] = await Promise.all([
    chunkIn<DoRow>(ids, (batch, from, to) =>
      scopeToCompanyId(sb.from('delivery_orders').select('id, so_doc_no, status, delivery_type, created_at, time_range, amended_delivery_date, departure_at, arrival_at, delivered_at, customer_delivered_date, do_date, customer_delivery_date, driver_id'), companyId)
        .in('id', batch).neq('status', 'CANCELLED').order('id').range(from, to)),
    chunkIn<DoLine>(ids, (batch, from, to) =>
      scopeToCompanyId(sb.from('delivery_order_items').select('id, delivery_order_id, so_item_id, item_group, item_code, description, qty'), companyId)
        .in('delivery_order_id', batch).order('line_no', { ascending: true, nullsFirst: false }).order('id').range(from, to)),
  ]);
  const dos = whole(doRows, 'the DOs');
  const lines = whole(lineRows, 'the DO lines').filter(isGoods);
  const sos = await soNumbersOfDos(sb, companyId, dos, lines);
  if (!sos.ok) throw new Error(sos.message);

  const ofThisSo = new Map(dos.map((d) => [d.id, lines.filter((l) =>
    l.delivery_order_id === d.id && (l.so_item_id === null ? sos.byDo.get(d.id)?.includes(soNumber) : sos.bySoItem.get(l.so_item_id) === soNumber))]));
  const shownParcels = soParcels.flatMap((p) => {
    const parcel = parcelForCustomer(p);
    return parcel ? [{ doId: p.doId, parcel }] : [];
  });
  const parcelIds = new Set(shownParcels.map((p) => p.doId));

  const left = new Map(goods.map((l) => [l.id, Number(l.qty)]));
  const take = (d: DoRow): TrackedItem[] => (ofThisSo.get(d.id) ?? []).flatMap((l) => {
    let toTake = Number(l.qty);
    for (const at of l.so_item_id !== null ? [l.so_item_id] : goods.filter((g) => g.item_code === l.item_code).map((g) => g.id)) {
      const took = Math.min(toTake, left.get(at) ?? 0);
      if (took <= 0) continue;
      left.set(at, left.get(at)! - took);
      toTake -= took;
    }
    const qty = Number(l.qty) - toTake;
    return qty > 0 ? [{ name: nameOf(l), qty }] : [];
  });
  const lorryDos = dos.filter((d) => !isPostageDo(d) && (ofThisSo.get(d.id)?.length ?? 0) > 0)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id.localeCompare(b.id));
  dos.filter((d) => parcelIds.has(d.id)).forEach(take);
  const isPlan = (d: DoRow): boolean => d.status === 'DRAFT' && !markedDelivered(d);
  lorryDos.filter((d) => !isPlan(d)).forEach(take);
  const planItems = new Map(lorryDos.filter(isPlan).map((d) => [d.id, take(d)]));
  const shownLorries = lorryDos.filter((d) => planItems.get(d.id)?.length !== 0);
  const trips = await lorryTrips(sb, companyId, head, shownLorries, today);

  const waiting = head.status === 'CLOSED' ? [] : goods.flatMap((l) => {
    const qty = left.get(l.id) ?? 0;
    return qty > 0 ? [{ name: nameOf(l), qty }] : [];
  });
  const allDelivered = waiting.length === 0 && shownLorries.length + shownParcels.length > 0
    && shownLorries.every((d) => trips.get(d.id)!.step === 'delivered') && shownParcels.every((p) => p.parcel.stage === 'delivered');
  if (allDelivered) {
    const atOf = new Map(shownParcels.map((p) => [p.doId, p.parcel.at]));
    const days = [...shownLorries.map((d) => trips.get(d.id)!.day), ...dos.filter((d) => parcelIds.has(d.id)).map((d) => {
      const at = atOf.get(d.id);
      return deliveredDayOf(d) ?? (at ? mytDateOf(at) : null);
    })];
    const known = days.filter((d): d is string => d !== null).sort();
    if (linkIsOver(known.at(-1) ?? null, today)) return null;
  }

  return {
    soNumber, allDelivered, waiting,
    parcels: shownParcels.map((p) => p.parcel),
    lorries: shownLorries.map((d) => {
      const { step, day: date } = trips.get(d.id)!;
      return {
        step, at: step === 'on_the_way' ? d.departure_at : step === 'arrived' ? d.arrival_at : null, date, timeRange: step === 'scheduled' && date ? d.time_range?.trim() || null : null,
        items: planItems.get(d.id) ?? (ofThisSo.get(d.id) ?? []).map((l) => ({ name: nameOf(l), qty: Number(l.qty) })),
      };
    }),
  };
}
