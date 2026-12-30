import { chunkIn } from './paginate-all';
import { scopeToCompanyId } from './companyScope';
import { withParcelAddress, type ParcelAddress } from './postage-parcel-address';
import { draftAddressRow } from './tms-postage-draft-rows';
import { normalizePhone } from '../shared/phone';
import { soDoAddress2, type AfterDoTarget } from '../shared/so-after-do-edit';

/* eslint-disable @typescript-eslint/no-explicit-any -- PostgREST client, untyped throughout the SCM libs */
type Db = any;
type Row = Record<string, unknown>;

export type ParcelRecipient = {
  name: string | null; phone: string | null; address1: string | null; address2: string | null;
  city: string | null; postcode: string | null; state: string | null;
};
export type SharedParcelQuestion = { doId: string; doNumber: string | null; otherSos: string[]; keep: ParcelRecipient; move: ParcelRecipient };

/** What an SO save does to a postage DO that also carries another SO's goods: `row` is written whole, null leaves its recipient alone. `note` goes to the DO history. */
export type SharedParcelPlan = { row: Row | null; note: string | null };
export type SharedParcelAnswers = Readonly<Partial<Record<string, 'keep' | 'move'>>>;

export type SharedParcelResult =
  | { ok: true; plans: ReadonlyMap<string, SharedParcelPlan> }
  | { ok: false; body: Row & { error: string; message: string } };

type PostageDo = Row & { id: string; do_number: string | null; courier_order_ref: string | null; courier_tracking_no: string | null; courier_status: string | null };

/** The DO columns that say who a parcel goes to and where. */
export const PARCEL_ROW_COLS: readonly string[] = Object.keys(draftAddressRow({}));

const PLACE = ['address1', 'address2', 'city', 'postcode'] as const;
const SHOWN = ['debtor_name', 'phone', ...PLACE] as const;
const MISSING_COLUMN = '42703';
const NONE: SharedParcelResult = { ok: true, plans: new Map() };
const UNREAD: SharedParcelResult = {
  ok: false,
  body: { error: 'downstream_check_failed', message: 'Could not check the postage Delivery Orders of this order, so nothing was changed. Try again.' },
};

const text = (v: unknown): string => String(v ?? '').replace(/\s+/g, ' ').trim();
const sameRecipient = (a: Row, b: Row): boolean => SHOWN.every((col) => text(a[col]) === text(b[col]));
const sameRecipientButLine2 = (d: Row, so: Row): boolean => ['debtor_name', 'phone', 'address1', 'postcode'].every((col) => text(d[col]) === text(so[col]));
const samePlace = (a: Row, b: Row): boolean => PLACE.every((col) => text(a[col]) === text(b[col]));
const changedOnly = (was: Row, now: Row): Row => Object.fromEntries(Object.entries(now).filter(([col, v]) => text(v) !== text(was[col])));
const shown = (row: Row): ParcelRecipient => {
  const part = (col: string) => text(row[col]) || null;
  return {
    name: part('debtor_name'), phone: part('phone'), address1: part('address1'), address2: part('address2'),
    city: part('city'), postcode: part('postcode'), state: part('customer_state') ?? part('state'),
  };
};

/** The answers a request carries (`parcelAddress`), by DO id. Anything else counts as not answered. */
export function sharedParcelAnswers(body: Row): SharedParcelAnswers {
  const given = body.parcelAddress;
  if (!given || typeof given !== 'object' || Array.isArray(given)) return {};
  return Object.fromEntries(Object.entries(given).filter(([, v]) => v === 'keep' || v === 'move')) as SharedParcelAnswers;
}

const DRAFT_COLS: ReadonlyArray<readonly [string, string]> = [
  ['debtorName', 'debtor_name'], ['phone', 'phone'], ['address1', 'address1'], ['address2', 'address2'], ['address3', 'address3'],
  ['address4', 'address4'], ['postcode', 'postcode'], ['city', 'city'], ['customerState', 'customer_state'],
];

/** The recipient a save will write once its line changes are in (`addressDraft`), as SO columns; empty when it sends none. */
export function recipientDraftOf(body: Row): Row {
  const draft = body.addressDraft;
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) return {};
  const out = Object.fromEntries(DRAFT_COLS.filter(([key]) => key in draft).map(([key, col]) => [col, (draft as Row)[key]]));
  return typeof out.phone === 'string' ? { ...out, phone: normalizePhone(out.phone) ?? out.phone } : out;
}

/**
 * What an SO save means for each draft postage DO that also carries goods of another SO. One parcel has one
 * recipient, so the save never copies single fields there (owner 2026-12-30): staff say whether the parcel
 * keeps its recipient or takes all of this SO's. Without an answer the save is refused with the question.
 * When only the contact changes nobody is asked: it follows onto a parcel that has this SO's recipient, and
 * stays off any other.
 * A DO with a courier order is left out: `courierLockRefusal` stops that save.
 */
export async function planSharedParcels(
  sb: Db, companyId: number, docNo: string, before: Row, after: Row,
  targets: ReadonlyArray<AfterDoTarget>, answers: SharedParcelAnswers,
): Promise<SharedParcelResult> {
  const doCols = ['id', 'do_number', 'courier_order_ref', 'courier_tracking_no', 'courier_status', ...PARCEL_ROW_COLS].join(', ');
  const drafts = await chunkIn<PostageDo>(targets.map((t) => t.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select(doCols), companyId)
      .eq('delivery_type', 'POSTAGE').eq('status', 'DRAFT').in('id', batch).order('id').range(from, to));
  if (drafts.error?.code === MISSING_COLUMN) return NONE;
  if (drafts.error || drafts.truncated) return UNREAD;
  const open = drafts.data.filter((d) => !(d.courier_order_ref || d.courier_tracking_no) || d.courier_status === 'CANCELLED');
  if (open.length === 0) return NONE;

  const lines = await chunkIn<{ delivery_order_id: string; so_item_id: string | null }>(open.map((d) => d.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id, so_item_id'), companyId).in('delivery_order_id', batch).order('id').range(from, to));
  if (lines.error || lines.truncated) return UNREAD;
  const itemIds = [...new Set(lines.data.map((l) => l.so_item_id).filter((id): id is string => !!id))];
  const items = await chunkIn<{ id: string; doc_no: string }>(itemIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no'), companyId).in('id', batch).order('id').range(from, to));
  if (items.error || items.truncated) return UNREAD;
  const docOf = new Map(items.data.map((i) => [i.id, i.doc_no]));
  const othersOf = (doId: string): string[] => [...new Set(lines.data
    .filter((l) => l.delivery_order_id === doId && l.so_item_id)
    .map((l) => docOf.get(l.so_item_id!)).filter((d): d is string => !!d && d !== docNo))].sort();
  const shared = open.map((d) => ({ d, otherSos: othersOf(d.id) })).filter((s) => s.otherSos.length > 0);
  if (shared.length === 0) return NONE;

  const { data: extra, error: extraErr } = await scopeToCompanyId(
    sb.from('mfg_sales_orders').select('postage_address, customer_country').eq('doc_no', docNo), companyId,
  ).maybeSingle();
  if (extraErr || !extra) return UNREAD;
  const own = (extra.postage_address as ParcelAddress | null | undefined) ?? null;
  const rowOf = (so: Row): Row => {
    const head = withParcelAddress({ ...so, customer_country: extra.customer_country }, own);
    return { ...draftAddressRow(head), address2: soDoAddress2(head) };
  };
  const [was, now] = [rowOf(before), rowOf(after)];

  const plans = new Map<string, SharedParcelPlan>();
  const questions: SharedParcelQuestion[] = [];
  for (const { d, otherSos } of shared) {
    if (samePlace(was, now) || sameRecipient(d, now)) {
      plans.set(d.id, { row: sameRecipientButLine2(d, was) || sameRecipient(d, now) ? changedOnly(was, now) : null, note: null });
      continue;
    }
    const answer = answers[d.id];
    if (answer === 'move') plans.set(d.id, { row: now, note: `Staff sent the whole parcel to the address of ${docNo}, with the goods of ${otherSos.join(', ')}` });
    else if (answer === 'keep') plans.set(d.id, { row: null, note: `Staff kept the parcel's address when ${docNo} changed` });
    else questions.push({ doId: d.id, doNumber: d.do_number, otherSos, keep: shown(d), move: shown(now) });
  }
  if (questions.length === 0) return { ok: true, plans };
  return {
    ok: false,
    body: {
      error: 'parcel_address_choice',
      message: `${questions.map((q) => q.doNumber ?? q.doId).join(', ')} also carries goods of ${[...new Set(questions.flatMap((q) => q.otherSos))].join(', ')}. Choose whether the parcel keeps its address or goes to the address of ${docNo}.`,
      docNo, parcels: questions,
    },
  };
}
