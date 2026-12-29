import { isPostageDo, lorryDosOnly } from './delivery-type';
import { effectiveSoDelivery } from '../shared';
import { doHasArrived } from '../shared/do-shipped-states';
import { scopeToAllowedCompanies, type CompanyScopeCtx } from './companyScope';
import { doOnSoDate } from './delivery-board-split';
import { myDayOf } from './own-fleet-load';
import { paginateAll } from './paginate-all';
import { advanceSoGeneration, type SoGenerationResult } from './so-generation';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the scm PostgREST client, untyped like every route helper
type Sb = any;

export type LiveDo = { id: string; do_number: string | null; so_doc_no: string | null; company_id: number | null; status: string | null; amended_delivery_date: string | null; delivered_at: string | null; do_date: string | null; delivery_type: string | null };
const LIVE_DO_COLS = 'id, do_number, so_doc_no, company_id, status, amended_delivery_date, delivered_at, do_date, delivery_type';

/** One delivery order within the caller's granted companies, or null. */
export async function grantedDo(c: CompanyScopeCtx, sb: Sb, doId: string): Promise<LiveDo | null> {
  const { data, error } = await scopeToAllowedCompanies(sb.from('delivery_orders').select(LIVE_DO_COLS).eq('id', doId), c).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as LiveDo | null) ?? null;
}

/** An order's delivery orders that are not cancelled, oldest first: its lorry DOs, or its postage DOs too. */
export async function liveDosOfSo(c: CompanyScopeCtx, sb: Sb, soDocNo: string, kinds: 'lorry' | 'both'): Promise<LiveDo[]> {
  const { data, error } = await scopeToAllowedCompanies(sb.from('delivery_orders').select(LIVE_DO_COLS).eq('so_doc_no', soDocNo), c).order('created_at').order('id');
  if (error) throw new Error(error.message);
  return ((data ?? []) as LiveDo[]).filter((d) => String(d.status ?? '').toUpperCase() !== 'CANCELLED' && (kinds === 'both' || !isPostageDo(d)));
}

/** The sales order's delivery date (amended, else the customer's), or null. */
export async function soDateOf(c: CompanyScopeCtx, sb: Sb, soDocNo: string): Promise<string | null> {
  const { data, error } = await scopeToAllowedCompanies(sb.from('mfg_sales_orders').select('amended_delivery_date, customer_delivery_date').eq('doc_no', soDocNo), c).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? effectiveSoDelivery(data as { amended_delivery_date: string | null; customer_delivery_date: string | null }) : null;
}

/** The Delivery Date the order's row (or its Balance row) shows by now, null when it has none, undefined when the
 *  order is not in the caller's granted companies. Saving the order's date would replace it. */
export async function plannedDateOf(c: CompanyScopeCtx, sb: Sb, soDocNo: string, balanceOnly: boolean): Promise<string | null | undefined> {
  const [so, live] = await Promise.all([
    scopeToAllowedCompanies(sb.from('mfg_sales_orders').select('amended_delivery_date, customer_delivery_date').eq('doc_no', soDocNo), c).maybeSingle(),
    liveDosOfSo(c, sb, soDocNo, 'lorry'),
  ]);
  if (so.error) throw new Error(so.error.message);
  if (!so.data) return undefined;
  const order = so.data as { amended_delivery_date: string | null; customer_delivery_date: string | null };
  if (!balanceOnly) return order.amended_delivery_date ?? (live.length === 1 ? live[0]!.amended_delivery_date : null);
  const soDate = effectiveSoDelivery(order);
  const taken = soDate && live.some((d) => doOnSoDate({ ownDate: d.amended_delivery_date, status: d.status, deliveredAt: d.delivered_at, doDate: d.do_date }, soDate));
  return taken ? null : order.amended_delivery_date;
}

async function setOwnDate(c: CompanyScopeCtx, sb: Sb, id: string, date: string | null): Promise<void> {
  const { error } = await scopeToAllowedCompanies(sb.from('delivery_orders').update({ amended_delivery_date: date, updated_at: new Date().toISOString() }).eq('id', id), c);
  if (error) throw new Error(error.message);
}

function dayKept(d: LiveDo, newest: boolean, soDate: string | null): string | null {
  if (newest || !doHasArrived(d.status)) return soDate;
  return myDayOf(d.delivered_at) ?? d.do_date ?? soDate;
}

/** Before an order's date moves (owner 2026-12-22): keep on their present day the delivery orders that must not move
 *  with it - all of them when only the Balance moves, else the ones that already arrived. A sole delivery order
 *  drops its own date instead, so the order's new date shows. Returns the delivery orders that follow the new date. */
export async function settleDosBeforeSoDate(c: CompanyScopeCtx, sb: Sb, soDocNo: string, balanceOnly: boolean): Promise<LiveDo[]> {
  const live = await liveDosOfSo(c, sb, soDocNo, 'lorry');
  if (!balanceOnly && live.length === 1) {
    const sole = { ...live[0]! };
    if (sole.amended_delivery_date) await setOwnDate(c, sb, sole.id, null);
    return [sole];
  }
  const following = live.filter((d) => !d.amended_delivery_date);
  const stay = balanceOnly ? following : following.filter((d) => doHasArrived(d.status));
  if (stay.length > 0) {
    const soDate = await soDateOf(c, sb, soDocNo);
    for (const d of stay) {
      const day = dayKept(d, d.id === live.at(-1)!.id, soDate);
      if (day) await setOwnDate(c, sb, d.id, day);
    }
  }
  return following.filter((d) => !stay.includes(d));
}

/** The order's date was refused after `settleDosBeforeSoDate`: the sole delivery order that dropped its own date gets it back. */
export async function restoreSoleDoDate(c: CompanyScopeCtx, sb: Sb, following: readonly LiveDo[]): Promise<void> {
  for (const d of following) if (d.amended_delivery_date) await setOwnDate(c, sb, d.id, d.amended_delivery_date);
}

async function soHoldsDate(c: CompanyScopeCtx, sb: Sb, soDocNo: string, date: string | null): Promise<boolean | null> {
  const { data, error } = await scopeToAllowedCompanies(sb.from('mfg_sales_orders').select('amended_delivery_date').eq('doc_no', soDocNo), c).maybeSingle();
  if (error || !data) return null;
  return ((data as { amended_delivery_date: string | null }).amended_delivery_date ?? null) === date;
}

/** Writes the order header after `settleDosBeforeSoDate`. When the order did not take the write, the delivery order
 *  gets its own date back; when it did, or nobody can tell, the delivery order keeps following the order. */
export async function writeSoOrRestoreDo(c: CompanyScopeCtx, sb: Sb, soDocNo: string, patch: Record<string, unknown>, following: readonly LiveDo[]): Promise<SoGenerationResult> {
  const generation = await advanceSoGeneration(sb, soDocNo, patch).catch(async (e: unknown) => {
    if (following.some((d) => d.amended_delivery_date) && (await soHoldsDate(c, sb, soDocNo, (patch.amended_delivery_date as string | null | undefined) ?? null)) === false) await restoreSoleDoDate(c, sb, following);
    throw e instanceof Error ? e : new Error(String((e as { message?: unknown } | null)?.message ?? 'The order could not be saved.'));
  });
  if (!generation.applied) await restoreSoleDoDate(c, sb, following);
  return generation;
}

/** Live delivery orders with their own date that `keep` accepts, across the granted companies: their order numbers. */
export async function soDocsByDoOwnDate(c: CompanyScopeCtx, sb: Sb, narrow: (q: Sb) => Sb, keep: (date: string) => boolean): Promise<{ docs: string[]; error: { message: string } | null }> {
  const { data, error } = await paginateAll<{ so_doc_no: string | null; amended_delivery_date: string | null }>((from, to) =>
    narrow(lorryDosOnly<Sb>(scopeToAllowedCompanies(sb.from('delivery_orders').select('so_doc_no, amended_delivery_date').neq('status', 'CANCELLED').not('amended_delivery_date', 'is', null), c))).order('id').range(from, to));
  if (error) return { docs: [], error };
  return { docs: [...new Set((data ?? []).filter((d) => d.so_doc_no && keep(String(d.amended_delivery_date).slice(0, 10))).map((d) => String(d.so_doc_no)))], error: null };
}

/** The board head's `deliveredDoDates` over PostgREST: each live DO's own date, for the orders with several DOs or an own date. */
export async function ownDatesByDoc(c: CompanyScopeCtx, sb: Sb, docs: readonly string[]): Promise<{ dates: Map<string, Array<string | null>>; error: { message: string } | null }> {
  const dates = new Map<string, Array<string | null>>();
  if (docs.length === 0) return { dates, error: null };
  const wanted = new Set(docs);
  const { data, error } = await paginateAll<{ so_doc_no: string | null; amended_delivery_date: string | null }>((from, to) =>
    lorryDosOnly<Sb>(scopeToAllowedCompanies(sb.from('delivery_orders').select('id, so_doc_no, amended_delivery_date').neq('status', 'CANCELLED'), c)).order('created_at').order('id').range(from, to));
  if (error) return { dates, error };
  for (const d of data ?? []) {
    const doc = d.so_doc_no ?? '';
    if (wanted.has(doc)) dates.set(doc, [...(dates.get(doc) ?? []), d.amended_delivery_date]);
  }
  for (const [doc, own] of dates) if (own.length < 2 && !own[0]) dates.delete(doc);
  return { dates, error: null };
}

/** What a WhatsApp send quotes for the ticked delivery orders: each order's date when they have their own, and the
 *  orders ticked on two different dates (one message can quote only one). */
export async function pickedDoDates(c: CompanyScopeCtx, sb: Sb, doIds: readonly string[]): Promise<{ dates: Map<string, string>; twoDates: Set<string> }> {
  const dates = new Map<string, string>();
  const twoDates = new Set<string>();
  if (doIds.length === 0) return { dates, twoDates };
  const { data, error } = await scopeToAllowedCompanies(sb.from('delivery_orders').select('id, so_doc_no, amended_delivery_date').in('id', doIds), c);
  if (error) throw new Error(error.message);
  const seen = new Map<string, string>();
  for (const d of (data ?? []) as Array<{ so_doc_no: string | null; amended_delivery_date: string | null }>) {
    const doc = d.so_doc_no;
    if (!doc) continue;
    const own = String(d.amended_delivery_date ?? '').slice(0, 10);
    if (seen.has(doc) && seen.get(doc) !== own) twoDates.add(doc);
    seen.set(doc, own);
    if (own) dates.set(doc, own);
  }
  return { dates, twoDates };
}

/** PostgREST `or` arm naming these orders, or '' for none. */
export const orDocs = (docs: readonly string[]): string => (docs.length ? `,doc_no.in.(${docs.map((d) => `"${d}"`).join(',')})` : '');
