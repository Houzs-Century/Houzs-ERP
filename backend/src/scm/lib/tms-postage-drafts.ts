import type { getSupabaseService } from '../../db/supabase';
import { yymmFor } from '../../services/documentRefs';
import { computeVariantKey, isServiceLine, type VariantAttrs } from '../shared';
import type { StockShortage } from './check-stock-availability';
import { docPrefixForCode, scopeToCompanyId } from './companyScope';
import { claimDocNoSuffix, companyCodeById, fetchMonthlyDocNos, maxMonthlySuffix } from './doc-no';
import { loadCarriedSoLinePhotos } from './do-item-row';
import { resolveDoLineStock } from './do-line-warehouses';
import { recomputeDoTotals } from './do-totals';
import { compactChanges, fieldChange, recordEntityAudit } from './entity-audit';
import { todayMyt } from './my-time';
import { chunkIn } from './paginate-all';
import { soDeliverableRemaining, type DeliverableLine } from './so-deliverable-remaining';
import { findIncompleteSofaSets, findSofaLinesWithoutCompleteBatch, sofaIncompleteSetResponse, sofaNoCompleteBatchResponse } from './sofa-batch-guard';
import { firstUndeliverableSo, soNotDeliverableResponse } from './source-document-gates';
import type { StockTx } from './stock-post-tx';
import { addressesDiffer, soAddressOf, type SoAddress } from './tms-postage-address';
import { draftHeaderRow, draftLineRows, type DraftBinding, type DraftParcel } from './tms-postage-draft-rows';
import type { PostageParcel } from './tms-postage-drafts-parse';

type Sb = ReturnType<typeof getSupabaseService>;
type SoHead = Record<string, unknown>;
type SoLine = { id: string; doc_no: string; warehouse_id: string | null };
type StockLine = { lineRef: string; soItemId: string; itemCode: string; itemGroup: string | null; productName: string | null; variantKey: string; qty: number };

/** The lorry DO's own stock and purchase-order rules, handed in by the route that owns both. */
export type PostageDraftRules = {
  checkStock: (sb: Sb, lines: StockLine[], warehouseId: string, companyId: number) => Promise<StockShortage[]>;
  resolveCommitments: (sb: Sb, lines: StockLine[], warehouseId: string, shortages: StockShortage[], companyId: number) =>
    Promise<{ bindings: Map<string, DraftBinding>; conflict: { error: string; message: string } | null }>;
  loadSoHeader: (sb: Sb, soNumber: string, companyId: number) => Promise<{ head: SoHead | null; error: string | null }>;
};

export type PostageDraftDeps = {
  sb: Sb;
  runTx: StockTx;
  companyId: number;
  actor: string;
  idempotencyKey: string;
  rules: PostageDraftRules;
};

export type CreatedParcel = { index: number; doId: string; doNumber: string };

/** A refusal in the contract's error shape. Nothing was written. */
export type PostageDraftRefusal = {
  ok: false;
  status: 400 | 404 | 409 | 500 | 503;
  body: { error: string; message: string; parcelIndex?: number; soItemId?: string; addresses?: SoAddress[] };
};

export type PostageDraftResult = { ok: true; parcels: CreatedParcel[] } | PostageDraftRefusal;

const LINES_PER_INSERT = 500;

const refuse = (status: PostageDraftRefusal['status'], error: string, message: string, more: Omit<PostageDraftRefusal['body'], 'error' | 'message'> = {}): PostageDraftRefusal =>
  ({ ok: false, status, body: { error, message, ...more } });
const unread = (what: string) => refuse(500, 'load_failed', `Could not read ${what}`);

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

const contentKey = (warehouseId: string | null, lines: ReadonlyArray<{ soItemId: string | null; qty: number }>): string =>
  JSON.stringify([warehouseId, lines.map((l) => `${l.soItemId}:${l.qty}`).sort()]);

async function alreadyCreated(deps: PostageDraftDeps, parcels: readonly PostageParcel[], ids: readonly string[]): Promise<PostageDraftResult | null> {
  const { sb, companyId } = deps;
  const dos = await chunkIn<{ id: string; do_number: string; warehouse_id: string | null }>([...ids], (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, warehouse_id'), companyId).in('id', batch).order('id').range(from, to));
  if (dos.error || dos.truncated) return unread('the DOs');
  if (dos.data.length === 0) return null;
  const lines = await chunkIn<{ delivery_order_id: string; so_item_id: string | null; qty: number }>(dos.data.map((d) => d.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id, so_item_id, qty'), companyId).in('delivery_order_id', batch).order('id').range(from, to));
  if (lines.error || lines.truncated) return unread('the DO lines');
  const doById = new Map(dos.data.map((d) => [d.id, d]));
  const same = dos.data.length === parcels.length && parcels.every((p, i) => {
    const own = lines.data.filter((l) => l.delivery_order_id === ids[i]).map((l) => ({ soItemId: l.so_item_id, qty: Number(l.qty) }));
    return contentKey(doById.get(ids[i]!)?.warehouse_id ?? null, own) === contentKey(p.warehouseId, p.lines);
  });
  if (!same) {
    return refuse(409, 'idempotency_key_reused', `This Idempotency-Key already created ${dos.data.map((d) => d.do_number).sort().join(', ')}, which do not match this request`);
  }
  return { ok: true, parcels: parcels.map((_, index) => ({ index, doId: ids[index]!, doNumber: doById.get(ids[index]!)!.do_number })) };
}

const customerOf = (l: DeliverableLine): string => {
  const code = l.debtorCode?.trim();
  return code ? `code:${code.toUpperCase()}` : `name:${(l.debtorName ?? '').trim().toUpperCase()}`;
};

const stockLineOf = (lineRef: string, l: DeliverableLine, qty: number): StockLine => ({
  lineRef,
  soItemId: l.soItemId,
  itemCode: l.itemCode,
  itemGroup: l.itemGroup,
  productName: l.description,
  variantKey: computeVariantKey(l.itemGroup, (l.variants as VariantAttrs | null) ?? null),
  qty,
});

async function warehouseRefusal(deps: PostageDraftDeps, parcel: PostageParcel, parcelIndex: number, lines: readonly DeliverableLine[], soLines: ReadonlyMap<string, SoLine>): Promise<PostageDraftRefusal | null> {
  const goods = lines.filter((l) => !isServiceLine({ itemGroup: l.itemGroup, itemCode: l.itemCode }));
  const qtyOf = new Map(parcel.lines.map((l) => [l.soItemId, l.qty]));
  const wrong = (l: DeliverableLine) => refuse(409, 'warehouse_mismatch',
    `${l.itemCode} on ${l.docNo} leaves from another warehouse than this parcel`, { parcelIndex, soItemId: l.soItemId });
  for (const l of goods) {
    const own = soLines.get(l.soItemId)?.warehouse_id ?? null;
    if (own !== null && own !== parcel.warehouseId) return wrong(l);
  }
  const stock = await resolveDoLineStock(deps.sb, goods.map((l) => ({ id: l.soItemId, so_item_id: l.soItemId, qty: qtyOf.get(l.soItemId)! })), parcel.warehouseId, deps.companyId, null);
  if (!stock.ok) return unread('where the goods are');
  const elsewhere = goods.find((l) => (stock.legs.get(l.soItemId) ?? []).some((leg) => leg.warehouseId !== parcel.warehouseId));
  return elsewhere ? wrong(elsewhere) : null;
}

async function sofaRefusal(deps: PostageDraftDeps, parcelIndex: number, lines: readonly DeliverableLine[]): Promise<PostageDraftRefusal | null> {
  const noBatch = await findSofaLinesWithoutCompleteBatch(deps.sb,
    lines.map((l) => ({ itemCode: l.itemCode, itemGroup: l.itemGroup, soItemId: l.soItemId, fromStock: null })), deps.companyId);
  if (noBatch.length > 0) return refuse(409, 'sofa_no_batch', sofaNoCompleteBatchResponse(noBatch).message, { parcelIndex });
  const partial = await findIncompleteSofaSets(deps.sb, lines.map((l) => l.soItemId), deps.companyId);
  if (partial.length > 0) return refuse(409, 'sofa_partial_set', sofaIncompleteSetResponse(partial).message, { parcelIndex });
  return null;
}

function addressHeadOf(parcel: PostageParcel, parcelIndex: number, docNos: readonly string[], heads: ReadonlyMap<string, SoHead>): { ok: true; head: SoHead } | PostageDraftRefusal {
  if (parcel.addressSoNumber !== null) {
    return docNos.includes(parcel.addressSoNumber)
      ? { ok: true, head: heads.get(parcel.addressSoNumber)! }
      : refuse(400, 'invalid_body', `parcels[${parcelIndex}].addressSoNumber is not an SO of this parcel`, { parcelIndex });
  }
  const addresses = docNos.map((d) => soAddressOf(heads.get(d)!));
  if (!addressesDiffer(addresses)) return { ok: true, head: heads.get(docNos[0]!)! };
  return refuse(409, 'addresses_differ', `The SOs in this parcel have different addresses: ${docNos.join(', ')}. Check whether they are the same place.`, { parcelIndex, addresses });
}

async function bindingsOf(deps: PostageDraftDeps, parcels: readonly PostageParcel[], lineOf: (id: string) => DeliverableLine): Promise<{ ok: true; bindings: Map<string, DraftBinding> } | PostageDraftRefusal> {
  const bindings = new Map<string, DraftBinding>();
  for (const warehouseId of new Set(parcels.map((p) => p.warehouseId))) {
    const lines = parcels.flatMap((p, i) => (p.warehouseId === warehouseId
      ? p.lines.map((l) => stockLineOf(`${i}:${l.soItemId}`, lineOf(l.soItemId), l.qty)) : []));
    const shortages = await deps.rules.checkStock(deps.sb, lines, warehouseId, deps.companyId);
    const plan = await deps.rules.resolveCommitments(deps.sb, lines, warehouseId, shortages, deps.companyId);
    if (plan.conflict) return refuse(409, plan.conflict.error, plan.conflict.message);
    for (const [ref, b] of plan.bindings) bindings.set(ref, b);
  }
  return { ok: true, bindings };
}

async function claimDoNumbers(sb: Sb, companyId: number, count: number): Promise<string[] | null> {
  const code = await companyCodeById(sb, companyId);
  if (code === null) return null;
  const series = `${docPrefixForCode(code)}DO-${yymmFor()}`;
  const floor = maxMonthlySuffix(series, await fetchMonthlyDocNos(sb, 'delivery_orders', 'do_number', series));
  const out: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const n = await claimDocNoSuffix(sb, series, floor);
    if (n === null) return null;
    out.push(`${series}-${String(n).padStart(3, '0')}`);
  }
  return out;
}

/**
 * Contract endpoint 4: one DRAFT postage DO per parcel, every parcel or none.
 * No stock moves and nothing goes to AutoCount (owner, 2026-12-23). Quantity,
 * sofa and purchase-order rules are the lorry DO's; like a lorry draft, a
 * shortage never refuses it. On top of those, the goods must leave from the
 * parcel's warehouse, and SOs with different addresses need `addressSoNumber`,
 * staff's word that it is one place and which SO's address to use.
 */
export async function createPostageDrafts(deps: PostageDraftDeps, parcels: readonly PostageParcel[]): Promise<PostageDraftResult> {
  const { sb, companyId } = deps;
  const ids = await Promise.all(parcels.map((_, i) => postageDraftId(companyId, deps.idempotencyKey, i)));
  const before = await alreadyCreated(deps, parcels, ids);
  if (before) return before;

  const itemIds = [...new Set(parcels.flatMap((p) => p.lines.map((l) => l.soItemId)))];
  const items = await chunkIn<SoLine>(itemIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no, warehouse_id'), companyId)
      .in('id', batch).eq('cancelled', false).order('id').range(from, to));
  if (items.error || items.truncated) return unread('the SO lines');
  const soLines = new Map(items.data.map((r) => [r.id, r]));
  const missing = itemIds.find((id) => !soLines.has(id));
  if (missing) return refuse(404, 'not_found_in_company', 'No such SO line in this company', { soItemId: missing });

  const warehouseIds = [...new Set(parcels.map((p) => p.warehouseId))];
  const warehouses = await chunkIn<{ id: string }>(warehouseIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('warehouses').select('id'), companyId).in('id', batch).order('id').range(from, to));
  if (warehouses.error || warehouses.truncated) return unread('the warehouses');
  const noWarehouse = parcels.findIndex((p) => !warehouses.data.some((w) => w.id === p.warehouseId));
  if (noWarehouse >= 0) return refuse(404, 'not_found_in_company', 'No such warehouse in this company', { parcelIndex: noWarehouse });

  const docNos = [...new Set(items.data.map((r) => r.doc_no))].sort();
  const blocked = await firstUndeliverableSo(sb, docNos);
  if (blocked?.status.startsWith('UNREADABLE')) return unread('the SO');
  if (blocked) return refuse(409, 'so_not_deliverable', soNotDeliverableResponse(blocked).message);

  const remaining = await soDeliverableRemaining(sb, docNos);
  if (itemIds.some((id) => !remaining.has(id))) return unread('what is left to deliver');
  const lineOf = (id: string) => remaining.get(id)!;
  const picked = new Map<string, number>();
  for (const l of parcels.flatMap((p) => p.lines)) picked.set(l.soItemId, (picked.get(l.soItemId) ?? 0) + l.qty);
  for (const [soItemId, qty] of picked) {
    const l = lineOf(soItemId);
    if (qty > l.remaining) {
      return refuse(409, 'over_remaining', `${l.itemCode} on ${l.docNo}: ${qty} asked, ${Math.max(0, l.remaining)} left to deliver`, { soItemId });
    }
  }

  const heads = new Map<string, SoHead>();
  for (const docNo of docNos) {
    const { head, error } = await deps.rules.loadSoHeader(sb, docNo, companyId);
    if (error || !head) return unread('the SO');
    heads.set(docNo, head);
  }

  const checked: Array<{ docNos: string[]; addressHead: SoHead; lines: DeliverableLine[] }> = [];
  for (const [i, parcel] of parcels.entries()) {
    const lines = parcel.lines.map((l) => lineOf(l.soItemId))
      .sort((a, b) => a.docNo.localeCompare(b.docNo) || a.lineSeq - b.lineSeq || a.soItemId.localeCompare(b.soItemId));
    if (new Set(lines.map(customerOf)).size > 1) {
      return refuse(409, 'mixed_customers', 'One parcel can only carry goods of one customer', { parcelIndex: i });
    }
    const refusal = await warehouseRefusal(deps, parcel, i, lines, soLines) ?? await sofaRefusal(deps, i, lines);
    if (refusal) return refusal;
    const own = [...new Set(lines.map((l) => l.docNo))];
    const address = addressHeadOf(parcel, i, own, heads);
    if (!address.ok) return address;
    checked.push({ docNos: own, addressHead: address.head, lines });
  }

  const bound = await bindingsOf(deps, parcels, lineOf);
  if (!bound.ok) return bound;
  const photos = await loadCarriedSoLinePhotos(sb, itemIds.map((soItemId) => ({ soItemId })), (q) => scopeToCompanyId(q, companyId));
  const numbers = await claimDoNumbers(sb, companyId, parcels.length);
  if (!numbers) return refuse(503, 'numbers_unavailable', 'No DO number could be given. Nothing was created, try again');

  const taken = new Map<string, number>();
  const drafts = checked.map((c, i): DraftParcel => {
    const qtyOf = new Map(parcels[i]!.lines.map((l) => [l.soItemId, l.qty]));
    return {
      doId: ids[i]!,
      doNumber: numbers[i]!,
      warehouseId: parcels[i]!.warehouseId,
      docNos: c.docNos,
      firstHead: heads.get(c.docNos[0]!)!,
      addressHead: c.addressHead,
      lines: c.lines.map((line) => {
        const qty = qtyOf.get(line.soItemId)!;
        const takenEarlier = taken.get(line.soItemId) ?? 0;
        taken.set(line.soItemId, takenEarlier + qty);
        return { line, qty, takenEarlier, binding: bound.bindings.get(`${i}:${line.soItemId}`) ?? null };
      }),
    };
  });

  const written = await writeDrafts(deps, drafts, remaining.values(), picked, photos);
  if (written) return { ok: true, parcels: drafts.map((d, index) => ({ index, doId: d.doId, doNumber: d.doNumber })) };
  return await alreadyCreated(deps, parcels, ids) ?? refuse(503, 'not_created', 'Nothing was created. Please try again');
}

async function writeDrafts(deps: PostageDraftDeps, drafts: readonly DraftParcel[], soLines: Iterable<DeliverableLine>, picked: ReadonlyMap<string, number>, photos: Map<string, string[]>): Promise<boolean> {
  const { companyId } = deps;
  const today = todayMyt();
  const allLines = [...soLines];
  const headers = drafts.map((d) => draftHeaderRow(d, companyId, today, allLines, picked));
  const lines = drafts.flatMap((d) => draftLineRows(d, companyId, photos));
  const out = await deps.runTx<{ ok: boolean }>(async (tx) => {
    const failed = (r: { error: unknown }) => { if (r.error) throw r.error; };
    failed(await tx.from('delivery_orders').insert(headers));
    for (let i = 0; i < lines.length; i += LINES_PER_INSERT) {
      failed(await tx.from('delivery_order_items').insert(lines.slice(i, i + LINES_PER_INSERT)));
    }
    for (const d of drafts) {
      await recomputeDoTotals(tx, d.doId);
      const audit = await recordEntityAudit(tx as unknown as Parameters<typeof recordEntityAudit>[0], {
        entityType: 'DELIVERY_ORDER',
        entityId: d.doId,
        entityDocNo: d.doNumber,
        action: 'CREATE',
        actor: { name: deps.actor },
        companyId,
        statusSnapshot: 'DRAFT',
        source: 'tms',
        note: `Postage DO made from Sales Order${d.docNos.length === 1 ? '' : 's'} ${d.docNos.join(', ')}`,
        fieldChanges: compactChanges([
          fieldChange('status', null, 'DRAFT'),
          fieldChange('deliveryType', null, 'POSTAGE'),
          fieldChange('soDocNo', null, d.docNos[0]),
          fieldChange('addressSoDocNo', null, d.addressHead.doc_no),
          fieldChange('lineCount', null, d.lines.length),
        ]),
      });
      if (!audit.recorded) throw new Error(`history row refused: ${audit.reason}`);
    }
    return { ok: true };
  });
  return out.ok;
}
