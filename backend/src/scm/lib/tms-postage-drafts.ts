import type { getSupabaseService } from '../../db/supabase';
import { yymmFor } from '../../services/documentRefs';
import { computeVariantKey, type VariantAttrs } from '../shared';
import type { StockShortage } from './check-stock-availability';
import { docPrefixForCode, scopeToCompanyId } from './companyScope';
import { mapBounded } from './concurrency';
import { claimDocNoSuffix, companyCodeById, fetchMonthlyDocNos, maxMonthlySuffix } from './doc-no';
import { isSmallGoods } from './delivery-invoice-flow';
import { resolveDoLineStock } from './do-line-warehouses';
import { notReadyLines, type SoLineReadinessRow } from './do-not-ready-lines';
import { doTotalsOf } from './do-totals';
import { compactChanges, fieldChange, recordEntityAudit } from './entity-audit';
import { todayMyt } from './my-time';
import { loadNonSellingWarehouses } from './non-selling-warehouse';
import { chunkIn } from './paginate-all';
import { addressChangeWaits, sosWithAddressChangeWaiting } from './postage-address-locks';
import { addressToUpdate, convertedSos } from './postage-converted';
import { withParcelAddress } from './postage-parcel-address';
import { soDeliverableRemaining, type DeliverableLine } from './so-deliverable-remaining';
import { firstUndeliverableSo, soNotDeliverableResponse } from './source-document-gates';
import type { StockTx } from './stock-post-tx';
import { addressHeadOf } from './tms-postage-address';
import { draftHeaderRow, draftLineRows, type DraftBinding, type DraftParcel } from './tms-postage-draft-rows';
import type { PostageParcel } from './tms-postage-drafts-parse';
import { refuse, unread, type PostageDraftRefusal } from './tms-postage-refusal';
import { ADDRESS_SO, postageDraftIds, repeatedPostageDrafts } from './tms-postage-repeat';
import { leftToDeliver, takenByDos, type TakenByDos } from './tms-postage-taken';

type Sb = ReturnType<typeof getSupabaseService>;
type SoHead = Record<string, unknown>;
type SoLine = SoLineReadinessRow & { photo_urls: string[] | null };
type StockLine = { lineRef: string; soItemId: string; itemCode: string; itemGroup: string | null; productName: string | null; variantKey: string; qty: number };

/** The lorry DO's own stock and purchase-order rules, handed in by the route that owns both. */
export type PostageDraftRules = {
  checkStock: (sb: Sb, lines: StockLine[], warehouseId: string, companyId: number) => Promise<StockShortage[]>;
  resolveCommitments: (sb: Sb, lines: StockLine[], warehouseId: string, shortages: StockShortage[], companyId: number) =>
    Promise<Map<string, DraftBinding>>;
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

export type PostageDraftResult = { ok: true; parcels: CreatedParcel[] } | PostageDraftRefusal;

const LINES_PER_INSERT = 500;
const CALLS_AT_ONCE = 6;

/** Who a line is sold to. Goods with the same answer may share a parcel. */
export const customerOf = (l: Pick<DeliverableLine, 'debtorCode' | 'debtorName'>): string => {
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

const refOf = (parcelIndex: number, soItemId: string): string => `${parcelIndex}:${soItemId}`;

type Goods = { parcelIndex: number; warehouseId: string; qty: number; line: DeliverableLine };

const goodsOf = (parcels: readonly PostageParcel[], lineOf: (id: string) => DeliverableLine): Goods[] =>
  parcels.flatMap((p, parcelIndex) => p.lines.map((l) => ({ parcelIndex, warehouseId: p.warehouseId, qty: l.qty, line: lineOf(l.soItemId) })));

const at = (g: Goods) => ({ parcelIndex: g.parcelIndex, soItemId: g.line.soItemId });

function kindRefusal(goods: readonly Goods[]): PostageDraftRefusal | null {
  const other = goods.find((g) => !isSmallGoods(g.line));
  return other ? refuse(409, 'not_accessory', `${other.line.itemCode} on ${other.line.docNo} is not an accessory, so it cannot go by post`, at(other)) : null;
}

async function warehouseRefusal(deps: PostageDraftDeps, goods: readonly Goods[], soLines: ReadonlyMap<string, SoLine>): Promise<PostageDraftRefusal | null> {
  const wrong = (g: Goods) => refuse(409, 'warehouse_mismatch', `${g.line.itemCode} on ${g.line.docNo} leaves from another warehouse than this parcel`, at(g));
  const elsewhere = goods.find((g) => (soLines.get(g.line.soItemId)?.warehouse_id ?? g.warehouseId) !== g.warehouseId);
  if (elsewhere) return wrong(elsewhere);
  for (const warehouseId of new Set(goods.map((g) => g.warehouseId))) {
    const here = goods.filter((g) => g.warehouseId === warehouseId);
    const stock = await resolveDoLineStock(deps.sb, here.map((g) => ({ id: refOf(g.parcelIndex, g.line.soItemId), so_item_id: g.line.soItemId, qty: g.qty })), warehouseId, deps.companyId, null);
    if (!stock.ok) return unread('where the goods are');
    const lent = here.find((g) => (stock.legs.get(refOf(g.parcelIndex, g.line.soItemId)) ?? []).some((leg) => leg.warehouseId !== warehouseId));
    if (lent) return wrong(lent);
  }
  return null;
}

async function readinessRefusal(deps: PostageDraftDeps, goods: readonly Goods[], soLines: ReadonlyMap<string, SoLine>): Promise<PostageDraftRefusal | null> {
  const nonSelling = await loadNonSellingWarehouses(deps.sb);
  for (const g of goods) {
    const row = soLines.get(g.line.soItemId)!;
    const waiting = notReadyLines([{ ...row, warehouse_id: g.warehouseId }], new Set([row.doc_no]), nonSelling).at(0);
    if (waiting) return refuse(409, 'not_ready', `${waiting.itemCode} on ${waiting.docNo} is not ready. ${waiting.reason}`, at(g));
  }
  return null;
}

type Taken = ReadonlyMap<string, TakenByDos>;

const KIND = { LORRY: 'Lorry DO', POSTAGE: 'Postage DO' } as const;

function overRemaining(asked: ReadonlyMap<string, number>, lineOf: (id: string) => DeliverableLine, first: Taken, now: Taken): PostageDraftRefusal | null {
  for (const [soItemId, qty] of asked) {
    const l = lineOf(soItemId);
    const { left, drafts } = leftToDeliver(soItemId, l.remaining, first, now);
    if (qty <= left) continue;
    if (drafts.length === 0) return refuse(409, 'over_remaining', `${l.itemCode} on ${l.docNo}: ${qty} asked, ${left} left to deliver`, { soItemId });
    const held = drafts.map((d) => `${KIND[d.deliveryType]} ${d.doNumber} (draft) has ${d.qty} of ${l.itemCode}`).join('; ');
    return refuse(409, 'already_on_draft', `Already created: ${held}. ${left > 0 ? `Only ${left} left. ` : ''}Cancel ${drafts.length === 1 ? 'it' : 'them'} before creating a new postage DO.`, { soItemId, drafts });
  }
  return null;
}

async function bindingsOf(deps: PostageDraftDeps, parcels: readonly PostageParcel[], lineOf: (id: string) => DeliverableLine): Promise<Map<string, DraftBinding>> {
  const bindings = new Map<string, DraftBinding>();
  for (const warehouseId of new Set(parcels.map((p) => p.warehouseId))) {
    const lines = parcels.flatMap((p, i) => (p.warehouseId === warehouseId
      ? p.lines.map((l) => stockLineOf(refOf(i, l.soItemId), lineOf(l.soItemId), l.qty)) : []));
    const shortages = await deps.rules.checkStock(deps.sb, lines, warehouseId, deps.companyId);
    for (const [ref, b] of await deps.rules.resolveCommitments(deps.sb, lines, warehouseId, shortages, deps.companyId)) bindings.set(ref, b);
  }
  return bindings;
}

async function claimDoNumbers(sb: Sb, companyId: number, count: number): Promise<string[] | null> {
  const code = await companyCodeById(sb, companyId);
  if (code === null) return null;
  const series = `${docPrefixForCode(code)}DO-${yymmFor()}`;
  const floor = maxMonthlySuffix(series, await fetchMonthlyDocNos(sb, 'delivery_orders', 'do_number', series));
  const claimed = await mapBounded(Array.from({ length: count }), CALLS_AT_ONCE, () => claimDocNoSuffix(sb, series, floor));
  const numbers = claimed.filter((n) => n !== null);
  if (numbers.length < count) return null;
  return numbers.sort((a, b) => a - b).map((n) => `${series}-${String(n).padStart(3, '0')}`);
}

/**
 * Contract endpoint 4: one DRAFT postage DO per parcel, every parcel or none.
 * The caller asks `repeatedPostageDrafts` first. No stock moves and nothing goes
 * to AutoCount (owner, 2026-12-23). Only READY accessories go by post, from the
 * parcel's own warehouse; goods on another DRAFT DO are already taken; the SO
 * must say who and where; and SOs with different addresses need
 * `addressSoNumber`, staff's word that it is one place and which SO's address to
 * use. What is left is read again under a lock on the SO lines, the lock the
 * over-delivery guard takes, just before the write. The SOs are locked and compared
 * too: a customer's reply can change the address while the drafts are being made.
 */
export async function createPostageDrafts(deps: PostageDraftDeps, parcels: readonly PostageParcel[]): Promise<PostageDraftResult> {
  const { sb, companyId } = deps;
  const ids = await postageDraftIds(deps, parcels);

  const itemIds = [...new Set(parcels.flatMap((p) => p.lines.map((l) => l.soItemId)))];
  const items = await chunkIn<SoLine>(itemIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no, item_code, item_group, description, stock_status, warehouse_id, photo_urls'), companyId)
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
  const converted = await convertedSos(sb, companyId, docNos);
  if (!converted) return unread('the SO');
  const notConverted = docNos.find((docNo) => !converted.has(docNo));
  if (notConverted) return refuse(409, 'so_not_deliverable', `${notConverted} is not converted to postage. Convert it in Postage Planning first.`);
  const asked = docNos.find((docNo) => converted.get(docNo)!.toUpdate);
  if (asked) return refuse(409, 'so_not_deliverable', addressToUpdate(asked));
  const changing = await sosWithAddressChangeWaiting(sb, companyId, docNos);
  if (!changing) return unread('the SO amendments');
  const waiting = docNos.find((docNo) => changing.has(docNo));
  if (waiting) return refuse(409, 'so_not_deliverable', addressChangeWaits(waiting));

  const taken = await takenByDos(sb, companyId, itemIds, ids);
  if (!taken) return unread('the DOs of these SO lines');
  const remaining = await soDeliverableRemaining(sb, docNos);
  if (itemIds.some((id) => !remaining.has(id))) return unread('what is left to deliver');
  const lineOf = (id: string) => remaining.get(id)!;
  const goods = goodsOf(parcels, lineOf);
  const otherKind = kindRefusal(goods);
  if (otherKind) return otherKind;
  const picked = new Map<string, number>();
  for (const l of parcels.flatMap((p) => p.lines)) picked.set(l.soItemId, (picked.get(l.soItemId) ?? 0) + l.qty);
  const over = overRemaining(picked, lineOf, taken, taken);
  if (over) return over;

  const loaded = await mapBounded(docNos, CALLS_AT_ONCE, (docNo) => deps.rules.loadSoHeader(sb, docNo, companyId));
  if (loaded.some((l) => l.error || !l.head)) return unread('the SO');
  const heads = new Map(docNos.map((docNo, i) => [docNo, withParcelAddress(loaded[i]!.head!, converted.get(docNo)!.address)]));

  const sorted = parcels.map((p) => p.lines.map((l) => lineOf(l.soItemId))
    .sort((a, b) => a.docNo.localeCompare(b.docNo) || a.lineSeq - b.lineSeq || a.soItemId.localeCompare(b.soItemId)));
  const mixed = sorted.findIndex((lines) => new Set(lines.map(customerOf)).size > 1);
  if (mixed >= 0) return refuse(409, 'mixed_customers', 'One parcel can only carry goods of one customer', { parcelIndex: mixed });
  const refusal = await warehouseRefusal(deps, goods, soLines) ?? await readinessRefusal(deps, goods, soLines);
  if (refusal) return refusal;
  const checked: Array<{ docNos: string[]; addressHead: SoHead; lines: DeliverableLine[] }> = [];
  for (const [i, lines] of sorted.entries()) {
    const own = [...new Set(lines.map((l) => l.docNo))];
    const address = addressHeadOf(parcels[i]!, i, own, heads);
    if (!address.ok) return address;
    checked.push({ docNos: own, addressHead: address.head, lines });
  }

  const bindings = await bindingsOf(deps, parcels, lineOf);
  const photos = new Map(items.data.map((r) => [r.id, r.photo_urls ?? []]));
  const numbers = await claimDoNumbers(sb, companyId, parcels.length);
  if (!numbers) return refuse(503, 'numbers_unavailable', 'No DO number could be given. Nothing was created, try again');

  const placed = new Map([...taken].map(([soItemId, t]) => [soItemId, t.draftQty]));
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
        const takenEarlier = placed.get(line.soItemId) ?? 0;
        placed.set(line.soItemId, takenEarlier + qty);
        return { line, qty, takenEarlier, binding: bindings.get(refOf(i, line.soItemId)) ?? null };
      }),
    };
  });

  const written = await writeDrafts(deps, drafts, [...remaining.values()], picked, photos, async (tx) => {
    const sos = await convertedSos(tx, companyId, docNos);
    if (!sos) return unread('the SO');
    const changed = docNos.find((docNo) => sos.get(docNo)?.toUpdate !== false || sos.get(docNo)?.version !== converted.get(docNo)!.version);
    if (changed) return refuse(503, 'not_created', `${changed} was changed just now, so nothing was created. Please try again`);
    const now = await takenByDos(tx, companyId, itemIds, ids);
    return now ? overRemaining(picked, lineOf, taken, now) : unread('the DOs of these SO lines');
  });
  if (written.ok) return { ok: true, parcels: drafts.map((d, index) => ({ index, doId: d.doId, doNumber: d.doNumber })) };
  return await repeatedPostageDrafts(deps, parcels) ?? written.refusal ?? refuse(503, 'not_created', 'Nothing was created. Please try again');
}

async function writeDrafts(
  deps: PostageDraftDeps, drafts: readonly DraftParcel[], soLines: readonly DeliverableLine[], picked: ReadonlyMap<string, number>,
  photos: Map<string, string[]>, recheck: (tx: Sb) => Promise<PostageDraftRefusal | null>,
): Promise<{ ok: boolean; refusal?: PostageDraftRefusal }> {
  const { companyId } = deps;
  const today = todayMyt();
  const lineRows = drafts.map((d) => draftLineRows(d, companyId, photos));
  const headers = drafts.map((d, i) => ({ ...draftHeaderRow(d, companyId, today, soLines, picked), ...doTotalsOf(lineRows[i]!) }));
  const lines = lineRows.flat();
  return deps.runTx<{ ok: boolean; refusal?: PostageDraftRefusal }>(async (tx) => {
    const failed = (r: { error: unknown }) => { if (r.error) throw r.error; };
    failed(await tx.rpc('lock_so_headers', { p_doc_nos: [...new Set(drafts.flatMap((d) => d.docNos))] }));
    failed(await tx.rpc('lock_so_lines', { p_ids: [...picked.keys()] }));
    const refusal = await recheck(tx as unknown as Sb);
    if (refusal) return { ok: false, refusal };
    failed(await tx.from('delivery_orders').insert(headers));
    for (let i = 0; i < lines.length; i += LINES_PER_INSERT) {
      failed(await tx.from('delivery_order_items').insert(lines.slice(i, i + LINES_PER_INSERT)));
    }
    for (const d of drafts) {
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
          fieldChange(ADDRESS_SO, null, d.addressHead.doc_no),
          fieldChange('lineCount', null, d.lines.length),
        ]),
      });
      if (!audit.recorded) throw new Error(`history row refused: ${audit.reason}`);
    }
    return { ok: true };
  });
}
