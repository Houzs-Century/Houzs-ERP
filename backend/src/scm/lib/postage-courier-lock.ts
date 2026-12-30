import { VARIANT_SPEC_FIELDS, canonicalizeVariants, computeVariantKey, isServiceLine, normaliseTypographicQuotes, type VariantAttrs } from '../shared';
import { courierLockedHeaderChanges, postageStatusReason } from '../shared/do-header-lock';
import { isSmallGoods } from './delivery-invoice-flow';
import { chunkIn } from './paginate-all';
import { scopeToCompanyId } from './companyScope';
import { STOCK_TX_ROLLED_BACK, stockTxFor, type StockTxFailure } from './stock-post-tx';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
export type Db = any;

const MISSING_COLUMN = '42703';

type PostageDo = {
  id: string; do_number: string | null; status: string | null;
  courier_order_ref: string | null; courier_tracking_no: string | null; courier_status: string | null;
};

export type CourierLockRefusal = { status: 409 | 503; body: { error: string; message: string; reason: string } };

const NOT_READ: CourierLockRefusal = {
  status: 503,
  body: {
    error: 'courier_check_unavailable',
    message: 'Could not check the courier order of this delivery. Nothing was changed. Please try again.',
    reason: 'Could not check the courier order of this delivery. Nothing was changed. Please try again.',
  },
};

const isCancelled = (d: PostageDo): boolean => (d.status ?? '').toUpperCase() === 'CANCELLED';
const isLocked = (d: PostageDo): boolean => !isCancelled(d) && Boolean(d.courier_order_ref || d.courier_tracking_no) && d.courier_status !== 'CANCELLED';
const hasLeft = (d: PostageDo): boolean => !['DRAFT', 'LOADED'].includes((d.status ?? '').toUpperCase());

type Change = 'edit' | 'cancel';

const isRefused = (d: PostageDo, change: Change): boolean =>
  isLocked(d) || (change === 'cancel' && !isCancelled(d) && ((d.status ?? '').toUpperCase() !== 'DRAFT' || Boolean(d.courier_order_ref || d.courier_tracking_no)));

function lockMessage(d: PostageDo, change: Change): string {
  const name = d.do_number ?? 'This delivery order';
  if (!isLocked(d) && !hasLeft(d)) {
    return d.courier_status === 'CANCELLED'
      ? `The courier order of ${name} is cancelled, so ${name} is cancelled by itself soon. Nothing to do here.`
      : `${name} goes by courier, so it cannot be cancelled here. Cancel the parcel on Courier Shipment.`;
  }
  if (hasLeft(d)) {
    return change === 'cancel'
      ? `${name} has left with the courier, so it can no longer be cancelled.`
      : `${name} has left with the courier, so its customer, address, goods and warehouse can no longer change.`;
  }
  if (!d.courier_tracking_no) {
    return change === 'cancel'
      ? `${name} is being booked with the courier, so it cannot be cancelled now. Wait for the courier's answer, then cancel the courier order.`
      : `${name} is being booked with the courier, so its customer, address, goods and warehouse cannot change. Wait for the courier's answer, then cancel the courier order first.`;
  }
  return change === 'cancel'
    ? `${name} has a courier order (${d.courier_tracking_no}), so it cannot be cancelled here. Cancel the courier order first; that cancels this delivery order too.`
    : `${name} has a courier order (${d.courier_tracking_no}), so its customer, address, goods and warehouse cannot change. Cancel the courier order first, then make a new postage DO.`;
}

const refuse = (d: PostageDo, change: Change): CourierLockRefusal => {
  const message = lockMessage(d, change);
  return { status: 409, body: { error: 'courier_order_exists', message, reason: message } };
};

type Read = { ok: true; dos: PostageDo[]; hasColumns: boolean } | { ok: false };

async function readPostageDos(sb: Db, companyId: number, doIds: readonly string[]): Promise<Read> {
  const read = await chunkIn<PostageDo>([...new Set(doIds)], (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, status, courier_order_ref, courier_tracking_no, courier_status'), companyId)
      .eq('delivery_type', 'POSTAGE').in('id', batch).order('id').range(from, to));
  if ((read.error as { code?: string } | null)?.code === MISSING_COLUMN) return { ok: true, dos: [], hasColumns: false };
  if (read.error || read.truncated) {
    console.error('[postage-courier-lock] could not read the courier orders:', read.error);
    return { ok: false };
  }
  return { ok: true, dos: read.data, hasColumns: true };
}

type Eqs<Q> = { is: (column: string, value: null) => Q; eq: (column: string, value: string) => Q };

/**
 * What one DO allows, read before a write.
 * - `postage`: false on a lorry DO, where nothing here applies.
 * - `refusal`: why the change cannot happen; null when the DO is free.
 * - `whileUnlocked`: keeps an UPDATE of `delivery_orders` off a DO that got a courier order since the read.
 * - `missed`: the refusal for such an UPDATE that hit no row; null when the courier order is not the cause.
 */
export type CourierGuard = {
  postage: boolean;
  refusal: CourierLockRefusal | null;
  whileUnlocked: <Q extends Eqs<Q>>(q: Q) => Q;
  missed: () => Promise<CourierLockRefusal | null>;
};

/**
 * A postage DO with a courier order keeps the goods, quantities, warehouse and
 * recipient the courier was given (Houzs-TMS decision D17). Locked from
 * `courier_order_ref`, which the TMS sets just before it asks the courier and
 * empties when the courier has no order, until `courier_status` is CANCELLED.
 * The TMS's own endpoints write through their own libs and never ask this.
 */
export async function courierGuard(sb: Db, companyId: number, doId: string, change: Change): Promise<CourierGuard> {
  const free: CourierGuard = { postage: false, refusal: null, whileUnlocked: (q) => q, missed: async () => null };
  const read = await readPostageDos(sb, companyId, [doId]);
  if (!read.ok) return { ...free, refusal: NOT_READ };
  const d = read.dos.at(0);
  if (!d) return free;
  return {
    postage: true,
    refusal: isRefused(d, change) ? refuse(d, change) : null,
    whileUnlocked: (q) => {
      if (isCancelled(d)) return q.eq('status', 'CANCELLED');
      return d.courier_status === 'CANCELLED' ? q.eq('courier_status', 'CANCELLED') : q.is('courier_order_ref', null).is('courier_tracking_no', null);
    },
    missed: () => courierLockRefusal(sb, companyId, [doId], change),
  };
}

/** The refusal for the first of these DOs that has a courier order; null when none has. */
export async function courierLockRefusal(sb: Db, companyId: number, doIds: readonly string[], change: Change): Promise<CourierLockRefusal | null> {
  if (doIds.length === 0) return null;
  const read = await readPostageDos(sb, companyId, doIds);
  if (!read.ok) return NOT_READ;
  const locked = read.dos.find((d) => isRefused(d, change));
  return locked ? refuse(locked, change) : null;
}

/**
 * The refusal for a status change by staff other than a cancel: only the courier moves a postage DO (D17).
 * `delivery_type` never changes after the DO is made, so no second check is needed in the write.
 */
export function courierMovesStatus(d: { delivery_type?: string | null; status?: string | null }): CourierLockRefusal | null {
  const message = postageStatusReason(d);
  return message ? { status: 409, body: { error: 'postage_waits_for_courier', message, reason: message } } : null;
}

/**
 * The refusal for goods that cannot go by post: a postage DO carries accessories and charge lines, on a later
 * line change as at its creation. It also keeps a postage DO from ever being drop-ship, which only a sofa line can start.
 */
export function postageGoodsRefusal(line: { itemCode: string | null; itemGroup: string | null }): CourierLockRefusal | null {
  if (isServiceLine(line) || isSmallGoods(line)) return null;
  const message = `${line.itemCode ?? 'This item'} is not an accessory, so it cannot go by post. Put it on a lorry DO.`;
  return { status: 409, body: { error: 'not_accessory', message, reason: message } };
}

/** The sentence the DO screens show; null when the DO can be edited. An unreadable state shows nothing: the server still refuses the save. */
export async function courierLockNotice(sb: Db, companyId: number, doId: string): Promise<string | null> {
  const refusal = await courierLockRefusal(sb, companyId, [doId], 'edit');
  return refusal?.status === 409 ? refusal.body.message : null;
}

type Written<T> = { data: T | null; error: { message: string; code?: string } | null };
type LineWrite<T> = { refusal: CourierLockRefusal } | (Written<T> & { refusal: null });

/**
 * Write one goods line of a DO. On a postage DO the DO's row is taken first, in the
 * same transaction and only while it has no courier order, so the TMS's booking and
 * this write cannot pass each other. Lorry DOs write as they always did.
 */
export async function writeDoGoodsLine<T>(
  env: Parameters<typeof stockTxFor>[0], sb: Db, companyId: number, doId: string,
  write: (db: Db) => PromiseLike<Written<T>>,
): Promise<LineWrite<T>> {
  const guard = await courierGuard(sb, companyId, doId, 'edit');
  if (guard.refusal) return { refusal: guard.refusal };
  if (!guard.postage) return { ...(await write(sb)), refusal: null };
  type Out = { ok: true; written: Written<T> } | { ok: false; reason: 'missed' } | { ok: false; reason: 'write'; written: Written<T> };
  const work = async (db: Db): Promise<Out> => {
    const held = await guard.whileUnlocked(scopeToCompanyId(db.from('delivery_orders').update({ updated_at: new Date().toISOString() }).eq('id', doId), companyId) as any).select('id');
    if (held.error) return { ok: false, reason: 'write', written: { data: null, error: held.error } };
    if ((held.data ?? []).length === 0) return { ok: false, reason: 'missed' };
    const written = await write(db).then((r) => r, (e: { message: string; code?: string }): Written<T> => ({ data: null, error: e }));
    return written.error ? { ok: false, reason: 'write', written } : { ok: true, written };
  };
  const tx = stockTxFor(env, 'DO_SHIP_MODE');
  const out: Out | StockTxFailure = tx ? await tx(work) : await work(sb);
  if ('written' in out) return { ...out.written, refusal: null };
  if (out.reason === 'missed') return { refusal: (await guard.missed()) ?? NOT_READ };
  return { data: null, error: { message: ('detail' in out ? out.detail : null) ?? STOCK_TX_ROLLED_BACK }, refusal: null };
}

/** The parts of a line the courier's order was made from. */
export type ParcelLine = {
  itemCode: string | null; itemGroup: string | null; description: string | null; uom: string | null;
  variants: unknown; qty: number; warehouseId: string | null;
};

const text = (v: string | null): string => (v ?? '').trim();
const isGoods = (l: ParcelLine): boolean => !isServiceLine({ itemGroup: l.itemGroup, itemCode: l.itemCode });
const specOf = (l: ParcelLine): string => {
  const variants = canonicalizeVariants(l.itemGroup, (l.variants ?? {}) as Record<string, unknown>);
  const fields = VARIANT_SPEC_FIELDS.filter((f) => f !== 'specials').map((f) => normaliseTypographicQuotes(String(variants[f] ?? '')).trim().toLowerCase());
  return [computeVariantKey(l.itemGroup, variants as VariantAttrs), ...fields].join('|');
};

/** True when the edit changes what is in the parcel or where it leaves from. A charge line is not in the parcel; price, notes and dates do not reach it. */
export function changesParcelLine(before: ParcelLine, after: ParcelLine): boolean {
  if (!isGoods(before) && !isGoods(after)) return false;
  return isGoods(before) !== isGoods(after)
    || text(before.itemCode) !== text(after.itemCode)
    || before.qty !== after.qty
    || text(before.description) !== text(after.description)
    || (text(before.uom) || 'UNIT') !== (text(after.uom) || 'UNIT')
    || before.warehouseId !== after.warehouseId
    || specOf(before) !== specOf(after);
}

/** True when a DO header write changes what the courier was told about the customer. */
export const changesRecipient = (updates: Record<string, unknown>, before: Record<string, unknown>): boolean =>
  courierLockedHeaderChanges(updates, before).length > 0;
