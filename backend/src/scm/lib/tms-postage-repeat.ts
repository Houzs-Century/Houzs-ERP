import { scopeToCompanyId } from './companyScope';
import { mapBounded } from './concurrency';
import { compactChanges, fieldChange, recordEntityAudit } from './entity-audit';
import { chunkIn } from './paginate-all';
import { addressToUpdate, convertedSos } from './postage-converted';
import { withParcelAddress } from './postage-parcel-address';
import { addressHeadOf } from './tms-postage-address';
import { draftAddressRow } from './tms-postage-draft-rows';
import type { PostageDraftDeps, PostageDraftResult } from './tms-postage-drafts';
import type { PostageParcel } from './tms-postage-drafts-parse';
import { refuse, unread, type PostageDraftRefusal } from './tms-postage-refusal';

type MadeDo = { id: string; do_number: string; status: string; warehouse_id: string | null; so_doc_no: string | null };
type CourierState = { id: string; courier_code: string | null; courier_order_ref: string | null; courier_tracking_no: string | null };
type AddressChange = { made: MadeDo; from: string; docNo: string; row: ReturnType<typeof draftAddressRow> };

/** The history field that says whose address a postage DO uses. */
export const ADDRESS_SO = 'addressSoDocNo';

const MISSING_COLUMN = '42703';
const READS_AT_ONCE = 6;

/**
 * The DO id of one parcel, worked out from the company, the Idempotency-Key and
 * the parcel's place. A retry whose first answer was lost makes the same ids, so
 * the primary key itself stops a second set of DOs.
 */
export async function postageDraftId(companyId: number, idempotencyKey: string, index: number): Promise<string> {
  const seed = new TextEncoder().encode(`postage-draft:${companyId}:${idempotencyKey.toLowerCase()}:${index}`);
  const b = new Uint8Array(await crypto.subtle.digest('SHA-256', seed)).slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x80;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The DO ids of a whole request, in parcel order. */
export const postageDraftIds = (deps: Pick<PostageDraftDeps, 'companyId' | 'idempotencyKey'>, parcels: readonly PostageParcel[]): Promise<string[]> =>
  Promise.all(parcels.map((_, i) => postageDraftId(deps.companyId, deps.idempotencyKey, i)));

const contentKey = (warehouseId: string | null, lines: ReadonlyArray<{ soItemId: string | null; qty: number }>): string =>
  JSON.stringify([warehouseId, lines.map((l) => `${l.soItemId}:${l.qty}`).sort()]);

function cancelledRefusal(made: readonly MadeDo[]): PostageDraftRefusal | null {
  const numbers = (cancelled: boolean) => made.filter((d) => (d.status === 'CANCELLED') === cancelled).map((d) => d.do_number).sort();
  const gone = numbers(true);
  const kept = numbers(false);
  if (gone.length === 0) return null;
  const still = kept.length > 0 ? ` ${kept.join(', ')} ${kept.length === 1 ? 'is' : 'are'} still there.` : '';
  return refuse(409, 'do_cancelled', `Nothing was created: ${gone.join(', ')} from this request ${gone.length === 1 ? 'was' : 'were'} cancelled.${still} Start a new request for the goods you still want to post.`);
}

/**
 * The answer for a request whose DOs this Idempotency-Key already made, or null
 * when it made none. The same goods answer with those DOs. When staff have since
 * chosen another SO's address, the drafts are changed to it, unless a DO already
 * has a courier order. Once one of them is cancelled the request is refused, so
 * staff start again with a new key (owner, 2026-12-24). Other goods are refused.
 */
export async function repeatedPostageDrafts(deps: PostageDraftDeps, parcels: readonly PostageParcel[]): Promise<PostageDraftResult | null> {
  const { sb, companyId } = deps;
  const ids = await postageDraftIds(deps, parcels);
  const dos = await chunkIn<MadeDo>(ids, (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, status, warehouse_id, so_doc_no'), companyId).in('id', batch).order('id').range(from, to));
  if (dos.error || dos.truncated) return unread('the DOs');
  if (dos.data.length === 0) return null;
  const cancelled = cancelledRefusal(dos.data);
  if (cancelled) return cancelled;
  const madeIds = dos.data.map((d) => d.id);
  const lines = await chunkIn<{ delivery_order_id: string; so_item_id: string | null; qty: number }>(madeIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id, so_item_id, qty'), companyId).in('delivery_order_id', batch).order('id').range(from, to));
  if (lines.error || lines.truncated) return unread('the DO lines');
  const history = await chunkIn<{ entity_id: string; field_changes: Array<{ field: string; to: unknown }> | null }>(madeIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('entity_audit_log').select('entity_id, field_changes'), companyId)
      .eq('entity_type', 'DELIVERY_ORDER').in('action', ['CREATE', 'UPDATE']).in('entity_id', batch).order('created_at').order('id').range(from, to));
  if (history.error || history.truncated) return unread('the DO history');

  const addressSo = new Map<string, string>();
  for (const h of history.data) {
    const chosen = h.field_changes?.find((f) => f.field === ADDRESS_SO)?.to;
    if (typeof chosen === 'string') addressSo.set(h.entity_id, chosen);
  }
  const doById = new Map(dos.data.map((d) => [d.id, d]));
  const linesOf = (doId: string) => lines.data.filter((l) => l.delivery_order_id === doId);
  const sameGoods = dos.data.length === parcels.length && parcels.every((p, i) =>
    contentKey(doById.get(ids[i]!)!.warehouse_id, linesOf(ids[i]!).map((l) => ({ soItemId: l.so_item_id, qty: Number(l.qty) }))) === contentKey(p.warehouseId, p.lines));
  if (!sameGoods) {
    return refuse(409, 'idempotency_key_reused', `This Idempotency-Key already created ${dos.data.map((d) => d.do_number).sort().join(', ')}, which do not match this request`);
  }

  const moved = parcels.flatMap((parcel, index) => {
    const made = doById.get(ids[index]!)!;
    const from = addressSo.get(made.id) ?? made.so_doc_no ?? '';
    return (parcel.addressSoNumber ?? made.so_doc_no) === from ? [] : [{ parcel, index, made, from }];
  });
  if (moved.length > 0) {
    const refusal = await changeAddresses(deps, moved);
    if (refusal) return refusal;
  }
  return { ok: true, parcels: parcels.map((_, index) => ({ index, doId: ids[index]!, doNumber: doById.get(ids[index]!)!.do_number })) };
}

async function courierStates(deps: PostageDraftDeps, doIds: string[]): Promise<{ states: Map<string, CourierState>; hasColumns: boolean } | null> {
  const read = await chunkIn<CourierState>(doIds, (batch, from, to) =>
    scopeToCompanyId(deps.sb.from('delivery_orders').select('id, courier_code, courier_order_ref, courier_tracking_no'), deps.companyId).in('id', batch).order('id').range(from, to));
  if ((read.error as { code?: string } | null)?.code === MISSING_COLUMN) return { states: new Map(), hasColumns: false };
  if (read.error || read.truncated) return null;
  return { states: new Map(read.data.map((d) => [d.id, d])), hasColumns: true };
}

function fixedAddressRefusal(made: MadeDo, courier: CourierState | undefined, parcelIndex: number): PostageDraftRefusal | null {
  if (courier?.courier_order_ref) {
    const order = `${courier.courier_code ?? 'courier'} order ${courier.courier_order_ref}`;
    const said = courier.courier_tracking_no ? `and its ${order} are already created` : `is already created, and its ${order} may be too`;
    return refuse(409, 'courier_order_exists', `${made.do_number} ${said}, so the address cannot change. Cancel it first.`, { parcelIndex });
  }
  return made.status === 'DRAFT' ? null
    : refuse(409, 'idempotency_key_reused', `${made.do_number} is already created and no longer a draft, so its address cannot change`, { parcelIndex });
}

async function changeAddresses(deps: PostageDraftDeps, moved: ReadonlyArray<{ parcel: PostageParcel; index: number; made: MadeDo; from: string }>): Promise<PostageDraftRefusal | null> {
  const { sb, companyId } = deps;
  const courier = await courierStates(deps, moved.map((m) => m.made.id));
  if (!courier) return unread('the courier orders');
  for (const m of moved) {
    const fixed = fixedAddressRefusal(m.made, courier.states.get(m.made.id), m.index);
    if (fixed) return fixed;
  }

  const itemIds = [...new Set(moved.flatMap((m) => m.parcel.lines.map((l) => l.soItemId)))];
  const items = await chunkIn<{ id: string; doc_no: string }>(itemIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no'), companyId).in('id', batch).order('id').range(from, to));
  if (items.error || items.truncated || items.data.length < itemIds.length) return unread('the SO lines');
  const docOf = new Map(items.data.map((r) => [r.id, r.doc_no]));
  const docNos = [...new Set(docOf.values())].sort();
  const converted = await convertedSos(sb, companyId, docNos);
  if (!converted) return unread('the SO');
  const asked = docNos.find((docNo) => converted.get(docNo)?.toUpdate);
  if (asked) return refuse(409, 'so_not_deliverable', addressToUpdate(asked));
  const loaded = await mapBounded(docNos, READS_AT_ONCE, (docNo) => deps.rules.loadSoHeader(sb, docNo, companyId));
  if (loaded.some((l) => l.error || !l.head)) return unread('the SO');
  const heads = new Map(docNos.map((docNo, i) => [docNo, withParcelAddress(loaded[i]!.head!, converted.get(docNo)?.address ?? null)]));

  const changes: AddressChange[] = [];
  for (const m of moved) {
    const own = [...new Set(m.parcel.lines.map((l) => docOf.get(l.soItemId)!))].sort();
    const address = addressHeadOf(m.parcel, m.index, own, heads);
    if (!address.ok) return address;
    changes.push({ made: m.made, from: m.from, docNo: String(address.head.doc_no), row: draftAddressRow(address.head) });
  }
  const written = await deps.runTx<{ ok: boolean; refusal?: PostageDraftRefusal }>(async (tx) => {
    for (const change of changes) {
      const draft = tx.from('delivery_orders').update({ ...change.row, updated_at: new Date().toISOString() })
        .eq('id', change.made.id).eq('company_id', companyId).eq('status', 'DRAFT');
      const { data, error } = await (courier.hasColumns ? draft.is('courier_order_ref', null) : draft).select('id');
      if (error) throw error;
      if (data.length === 0) {
        return { ok: false, refusal: refuse(409, 'courier_order_exists', `${change.made.do_number} is already created and was sent to the courier or cancelled just now, so the address cannot change`) };
      }
      const audit = await recordEntityAudit(tx as unknown as Parameters<typeof recordEntityAudit>[0], {
        entityType: 'DELIVERY_ORDER', entityId: change.made.id, entityDocNo: change.made.do_number, action: 'UPDATE', actor: { name: deps.actor }, companyId,
        statusSnapshot: 'DRAFT', source: 'tms', note: `Address changed to the one on ${change.docNo}`,
        fieldChanges: compactChanges([fieldChange(ADDRESS_SO, change.from, change.docNo)]),
      });
      if (!audit.recorded) throw new Error(`history row refused: ${audit.reason}`);
    }
    return { ok: true };
  });
  if (written.ok) return null;
  return ('refusal' in written ? written.refusal : undefined) ?? refuse(503, 'not_created', 'The address was not changed. Please try again');
}
