import type { Context } from 'hono';
import { getSql, resolveDatabaseUrl } from '../../db/pg';
import type { Env, Variables } from '../env';
import { DELIVERY_DATE_JUMP_DAYS, isServiceLine } from '../shared';
import { doHasArrived } from '../shared/do-shipped-states';
import { SO_DELIVERED_OR_BEYOND, soCanRaiseDo } from '../shared/so-deliverable-states';
import { scopeToCompanyId } from './companyScope';
import { contactedHoldsStock, contactStatusOf, queueDateOf } from './contacted-orders';
import { deliverableDocNos } from './deliverable-docs-sql';
import { deliverableSoLines, type PickerLine } from './deliverable-so-lines';
import { isSmallGoods } from './delivery-invoice-flow';
import { lorryDosOnly } from './delivery-type';
import { isDocumentHeld } from './document-hold';
import { heldQtyOf } from './hard-bound-batch-binding';
import { DONE_POSTAGE } from './message-status-values';
import { mytDateOf, todayMyt } from './my-time';
import { chunkIn, paginateAll } from './paginate-all';
import type { PostageAddressStatus } from './postage-customer-reply';
import { openDosWithGoodsOf } from './postage-open-dos';
import type { ParcelAddress } from './postage-parcel-address';
import { asHouzs } from './postage-planning-rows';
import { applySoScope } from './salesScope';
import { leftToDeliver, takenByDos } from './tms-postage-taken';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

/** An SO locked for postage longer than this is overdue (Backend requirements section 6). */
export const LOCK_DAYS_MAX = 7;

/** Where the postage of a locked SO stands: no answer yet, the customer wants another address, the address is confirmed, or staff converted it without an answer. */
export type LockStage = 'NO_REPLY' | 'TO_UPDATE' | 'CONFIRMED' | 'CONVERTED';
/** Goods of one SO line on no DO yet. `held`: how many of them the last stock allocation set aside for this SO. */
export type LockedItem = { itemCode: string; description: string | null; qty: number; held: number };
/** One SO whose stock is locked for postage. `lockedDays` null = the start is not on record. `firm`: no other SO can take the stock now;
 *  before its last 5 days an SO due earlier still can (owner 2026-12-28), and an SO on hold or without a Processing Date gets no stock at all. `withLorry`: it has lorry goods to deliver or a lorry DO under way. */
export type PostageLock = {
  soNumber: string;
  version: number;
  customerName: string | null;
  phone: string | null;
  lockedAt: string | null;
  lockedDays: number | null;
  overdue: boolean;
  stage: LockStage;
  deliveryDate: string | null;
  firm: boolean;
  onHold: boolean;
  noProcessingDate: boolean;
  withLorry: boolean;
  draftParcels: string[];
  items: LockedItem[];
};
/** What the release changes, beside the row staff see. */
export type LockedHead = {
  doc_no: string; version: number | string | null; status: string | null; debtor_name: string | null; phone: string | null; on_hold: boolean | null;
  delivery_message_status: string | null; postage_converted_at: string | null; postage_address: ParcelAddress | null; postage_address_status: PostageAddressStatus | null;
  customer_delivery_date: string | null; amended_delivery_date: string | null; sales_exemption_expiry: string | null; processing_date: string | null;
};
type StoredStock = { id: string; stock_status: string | null; stock_qty_ready: number | null };
type Audit = { so_doc_no: string; created_at: string };
export type LocksResult = { ok: true; locks: Array<{ lock: PostageLock; head: LockedHead }> } | { ok: false; what: string };

const HEAD = 'doc_no, version, status, debtor_name, phone, on_hold, delivery_message_status, postage_converted_at, postage_address, postage_address_status, customer_delivery_date, amended_delivery_date, sales_exemption_expiry, processing_date';

/** PURE. Is this SO's stock locked for postage: Postage Confirm was sent, or it was sent on to Courier Shipment. */
export const lockedForPostage = (h: Pick<LockedHead, 'delivery_message_status' | 'postage_converted_at'>): boolean =>
  h.postage_converted_at !== null || h.delivery_message_status === DONE_POSTAGE;

/** PURE. Calendar days in Malaysia since the lock began. */
export function daysLocked(lockedAt: string | null, today: string): number | null {
  if (lockedAt === null) return null;
  return Math.max(0, Math.round((Date.parse(today) - Date.parse(mytDateOf(lockedAt))) / 86_400_000));
}

const stageOf = (h: LockedHead): LockStage =>
  h.postage_address_status === 'TO_UPDATE' ? 'TO_UPDATE' : h.postage_converted_at === null ? 'NO_REPLY' : h.postage_address_status === 'CONFIRMED' ? 'CONFIRMED' : 'CONVERTED';

const earliest = (days: ReadonlyArray<string | null | undefined>): string | null =>
  days.filter((d): d is string => !!d).sort((a, b) => Date.parse(a) - Date.parse(b))[0] ?? null;

/**
 * The SOs whose stock is locked for postage and that still have goods on no DO, longest locked first. `only`: just these SOs.
 * Goods on a DO are left out: the DO holds them, so releasing the SO does not free them.
 */
export async function postageLocks(c: Ctx, companyId: number, salespeople: string[] | null, only: readonly string[] | null): Promise<LocksResult> {
  const sb = c.get('supabase');
  const houzs = asHouzs(c, companyId);
  const sql = () => getSql(resolveDatabaseUrl(c.env));
  const headsOf = (from: number, to: number) => applySoScope(scopeToCompanyId(sb.from('mfg_sales_orders').select<string, LockedHead>(HEAD), companyId), salespeople).order('doc_no').range(from, to);
  const found = only
    ? await chunkIn<LockedHead>([...only], (batch, from, to) => headsOf(from, to).in('doc_no', batch))
    : await paginateAll<LockedHead>((from, to) => headsOf(from, to).or(`postage_converted_at.not.is.null,delivery_message_status.eq."${DONE_POSTAGE}"`));
  if (found.error || found.truncated || !found.data) return { ok: false, what: 'the SOs' };
  const open = await deliverableDocNos(houzs, sb, sql);
  if ('error' in open) return { ok: false, what: 'the open SOs' };
  const isOpen = new Set(open.docNos);
  const heads = found.data.filter((h) => lockedForPostage(h) && isOpen.has(h.doc_no) && soCanRaiseDo(h.status, null) && !SO_DELIVERED_OR_BEYOND.has(String(h.status ?? '').toUpperCase()));
  if (heads.length === 0) return { ok: true, locks: [] };

  const docNos = heads.map((h) => h.doc_no);
  const [lines, stock, history, lorryNamed, lorryCarrying] = await Promise.all([
    deliverableSoLines(sb, houzs, sql, docNos),
    chunkIn<StoredStock>(docNos, (batch, from, to) =>
      scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, stock_status, stock_qty_ready'), companyId).in('doc_no', batch).eq('cancelled', false).order('id').range(from, to)),
    chunkIn<Audit>(heads.filter((h) => h.delivery_message_status === DONE_POSTAGE).map((h) => h.doc_no), (batch, from, to) =>
      scopeToCompanyId(sb.from('mfg_so_audit_log').select('id, so_doc_no, created_at'), companyId).in('so_doc_no', batch)
        .filter('field_changes', 'cs', JSON.stringify([{ field: 'deliveryMessageStatus', to: DONE_POSTAGE }])).order('id').range(from, to)),
    chunkIn<{ so_doc_no: string; status: string | null }>(docNos, (batch, from, to) =>
      lorryDosOnly(scopeToCompanyId(sb.from('delivery_orders').select('id, so_doc_no, status'), companyId).in('so_doc_no', batch).neq('status', 'CANCELLED')).order('id').range(from, to)),
    openDosWithGoodsOf(sb, companyId, docNos, 'LORRY'),
  ]);
  if (stock.error || stock.truncated) return { ok: false, what: 'the stock of the SO lines' };
  if (history.error || history.truncated) return { ok: false, what: 'the SO history' };
  if (lorryNamed.error || lorryNamed.truncated || !lorryCarrying) return { ok: false, what: 'the DOs of these SOs' };
  const goods = lines.filter((l) => l.remaining > 0 && !isServiceLine(l));
  const taken = await takenByDos(sb, companyId, goods.map((l) => l.soItemId), []);
  if (!taken) return { ok: false, what: 'the DOs of these SOs' };

  const linesOf = new Map<string, PickerLine[]>();
  for (const l of goods) linesOf.set(l.docNo, [...(linesOf.get(l.docNo) ?? []), l]);
  const stockOf = new Map(stock.data.map((s) => [s.id, s]));
  const confirmSent = new Map<string, string>();
  for (const a of history.data) if (Date.parse(a.created_at) > Date.parse(confirmSent.get(a.so_doc_no) ?? '1970-01-01')) confirmSent.set(a.so_doc_no, a.created_at);
  const lorryUnderWay = new Set([...lorryCarrying.keys(), ...lorryNamed.data.filter((d) => !doHasArrived(d.status)).map((d) => d.so_doc_no)]);
  const today = todayMyt();
  const jumpUntil = todayMyt(DELIVERY_DATE_JUMP_DAYS);

  const locks = heads.flatMap((head) => {
    const own = linesOf.get(head.doc_no) ?? [];
    const left = own.map((l) => ({ l, ...leftToDeliver(l.soItemId, l.remaining, taken, taken) }));
    const items = left.filter((x) => x.left > 0).map(({ l, left: qty, drafts }): LockedItem => {
      const s = stockOf.get(l.soItemId);
      const ready = heldQtyOf(s?.stock_status ?? null, s?.stock_qty_ready ?? null, true);
      return { itemCode: l.itemCode, description: l.description, qty, held: Math.min(qty, Math.max(0, ready - drafts.reduce((sum, d) => sum + d.qty, 0))) };
    });
    if (items.length === 0) return [];
    const onHold = isDocumentHeld(head);
    const lockedAt = earliest([confirmSent.get(head.doc_no), head.postage_converted_at]);
    const lockedDays = daysLocked(lockedAt, today);
    const lock: PostageLock = {
      soNumber: head.doc_no, version: Number(head.version ?? 1), customerName: head.debtor_name, phone: head.phone,
      lockedAt, lockedDays, overdue: lockedDays !== null && lockedDays > LOCK_DAYS_MAX, stage: stageOf(head),
      deliveryDate: queueDateOf(head), onHold, noProcessingDate: !head.processing_date,
      firm: !onHold && !!head.processing_date && contactedHoldsStock(companyId, contactStatusOf(head), queueDateOf(head), jumpUntil, true),
      withLorry: lorryUnderWay.has(head.doc_no) || own.some((l) => !isSmallGoods(l)),
      draftParcels: [...new Set(left.flatMap((x) => x.drafts.filter((d) => d.deliveryType === 'POSTAGE').map((d) => d.doNumber)))].sort(), items,
    };
    return [{ lock, head }];
  });
  const rank = (l: PostageLock) => l.lockedDays ?? Number.MAX_SAFE_INTEGER;
  return { ok: true, locks: locks.sort((a, b) => rank(b.lock) - rank(a.lock) || a.lock.soNumber.localeCompare(b.lock.soNumber)) };
}
