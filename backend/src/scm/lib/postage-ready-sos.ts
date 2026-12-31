import type { Sql } from 'postgres';
import type { getSupabaseService } from '../../db/supabase';
import { isServiceLine } from '../shared';
import { lineDiscountShare } from '../shared/line-discount-share';
import { SO_DELIVERED_OR_BEYOND, soCanRaiseDo } from '../shared/so-deliverable-states';
import { scopeToCompanyId, type CompanyScopeCtx } from './companyScope';
import { deliverableDocNos } from './deliverable-docs-sql';
import { deliverableSoLines, type PickerLine } from './deliverable-so-lines';
import { isSmallGoods } from './delivery-invoice-flow';
import { readItemMeasures, type ItemMeasures } from './pack-measures';
import { chunkIn, paginateAll } from './paginate-all';
import { addressChangeWaits, sosWithAddressChangeWaiting } from './postage-address-locks';
import { addressToUpdate } from './postage-converted';
import { REPLY_AT_COLUMN, type CustomerReply, type PostageAddressStatus } from './postage-customer-reply';
import { openPostageDos } from './postage-open-dos';
import { withParcelAddress, type ParcelAddress } from './postage-parcel-address';
import { applySoScope } from './salesScope';
import { SO_CONVERT_HEADER } from './so-to-do-fields';
import { addressHeadOf, addressTextOf, soAddressOf } from './tms-postage-address';
import { blockedSos } from './tms-postage-check';
import { customerOf } from './tms-postage-drafts';
import { leftToDeliver, takenByDos } from './tms-postage-taken';
import { readCompanyWarehouses } from './tms-warehouses';

type Sb = ReturnType<typeof getSupabaseService>;
type SoHead = Record<string, unknown>;
const textOf = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/** Goods of one SO line that can go by post: all of what is left of it. */
export type ReadyLine = {
  soItemId: string;
  itemCode: string;
  description: string | null;
  qty: number;
  valueSen: number;
  warehouseId: string | null;
  warehouseName: string | null;
};

/** An SO whose goods can all go by post now. `address`: its address lines, city and state as one line, as the courier gets it. `customer`: SOs with the same one may share a parcel. `addressStatus`: the customer's answer, null = none. `problem`: what to correct on the SO before a postage DO can be made. */
export type ReadySo = {
  soNumber: string;
  customer: string;
  customerName: string | null;
  phone: string | null;
  address: string | null;
  state: string | null;
  postcode: string | null;
  addressStatus: PostageAddressStatus | null;
  problem: string | null;
  lines: Array<ReadyLine & ItemMeasures>;
};

/** PURE. The goods still to deliver of each SO with nothing left but accessories; a service line is not goods. */
export function accessoryOnlySos(lines: readonly PickerLine[]): Map<string, PickerLine[]> {
  const bySo = new Map<string, PickerLine[]>();
  for (const l of lines) if (l.remaining > 0 && !isServiceLine(l)) bySo.set(l.docNo, [...(bySo.get(l.docNo) ?? []), l]);
  return new Map([...bySo].filter(([, own]) => own.every((l) => isSmallGoods(l))));
}

/** What `qty` of an order line is worth, with its share of the line discount. */
export const valueOf = (l: PickerLine, qty: number): number =>
  Math.max(0, qty * l.unitPriceSen - lineDiscountShare(l.discountSen, l.qty, l.qty - l.remaining, qty));

/** What to correct before a postage DO can be made from this header, or null. */
export function problemOf(soNumber: string, head: SoHead, lines: readonly ReadyLine[]): string | null {
  const address = addressHeadOf({ warehouseId: '', addressSoNumber: null, lines: [] }, 0, [soNumber], new Map([[soNumber, head]]));
  if (!address.ok) return address.body.message;
  const nowhere = lines.find((l) => l.warehouseId === null);
  return nowhere ? `${nowhere.itemCode} on ${soNumber} has no warehouse. Pick one on the SO first.` : null;
}

/** An SO with accessories to post. `stop`: why it cannot be posted now, whatever its address says. `closed`: it is a draft, cancelled or closed. */
export type PostageSo = { head: SoHead; lines: ReadyLine[]; stop: string | null; closed: boolean; problem: string | null; addressStatus: PostageAddressStatus | null };
export type PostageSosResult = { ok: true; sos: Map<string, PostageSo> } | { ok: false; what: string };

/** What each of these SOs has left to post. An SO with large goods left, or with every accessory on a DRAFT DO, is not in it. */
export async function readPostageSos(
  sb: Sb, c: CompanyScopeCtx, sql: () => Sql, companyId: number, docNosWanted: string[], salespeople: string[] | null,
): Promise<PostageSosResult> {
  const candidates = docNosWanted.length === 0 ? new Map<string, PickerLine[]>() : accessoryOnlySos(await deliverableSoLines(sb, c, sql, docNosWanted));
  const docNos = [...candidates.keys()];
  const itemIds = [...candidates.values()].flat().map((l) => l.soItemId);
  if (docNos.length === 0) return { ok: true, sos: new Map() };

  const [blocked, taken, heads, places, warehouses, changing] = await Promise.all([
    blockedSos(sb, companyId, docNos),
    takenByDos(sb, companyId, itemIds, []),
    chunkIn<SoHead>(docNos, (batch, from, to) =>
      applySoScope(scopeToCompanyId(sb.from('mfg_sales_orders').select<string, SoHead>(`${SO_CONVERT_HEADER}, version, status, processing_date, postage_address, postage_address_status, ${REPLY_AT_COLUMN}`), companyId), salespeople).in('doc_no', batch).order('doc_no').range(from, to)),
    chunkIn<{ id: string; warehouse_id: string | null }>(itemIds, (batch, from, to) =>
      scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, warehouse_id'), companyId).in('id', batch).order('id').range(from, to)),
    readCompanyWarehouses(sb, companyId),
    sosWithAddressChangeWaiting(sb, companyId, docNos),
  ]);
  if (!taken) return { ok: false, what: 'the DOs of these SOs' };
  if (heads.error || heads.truncated) return { ok: false, what: 'the SOs' };
  if (places.error || places.truncated) return { ok: false, what: 'the SO lines' };
  if (!warehouses.ok) return { ok: false, what: 'the warehouses' };
  if (!changing) return { ok: false, what: 'the SO amendments' };
  const warehouseOf = new Map(places.data.map((r) => [r.id, r.warehouse_id]));
  const nameOf = new Map(warehouses.warehouses.map((w) => [w.id, w.name]));

  const sos = new Map<string, PostageSo>();
  for (const row of heads.data) {
    const head = withParcelAddress(row, (row.postage_address as ParcelAddress | null | undefined) ?? null);
    const soNumber = String(head.doc_no);
    const left = candidates.get(soNumber)!.map((l) => ({ l, qty: leftToDeliver(l.soItemId, l.remaining, taken, taken).left })).filter((x) => x.qty > 0);
    if (left.length === 0) continue;
    const lines = left.map(({ l, qty }): ReadyLine => {
      const warehouseId = warehouseOf.get(l.soItemId) ?? null;
      return {
        soItemId: l.soItemId, itemCode: l.itemCode, description: l.description, qty, valueSen: valueOf(l, qty),
        warehouseId, warehouseName: warehouseId === null ? null : nameOf.get(warehouseId) ?? null,
      };
    });
    const why = blocked.get(soNumber);
    const short = left.find(({ l }) => l.notReady !== null)?.l;
    const stop = why ? `${soNumber} is ${why}.`
      : changing.has(soNumber) ? addressChangeWaits(soNumber)
      : short ? `${short.description?.trim() || short.itemCode} is not ready. ${short.notReady!.reason}` : null;
    sos.set(soNumber, { head, lines, stop, closed: why !== undefined && why !== 'on hold', problem: problemOf(soNumber, head, lines), addressStatus: (row.postage_address_status as PostageAddressStatus | null | undefined) ?? null });
  }
  return { ok: true, sos };
}

/** An SO marked "Address to update" that is on no list of SOs to post: a postage DO was already made (`doNumbers`), or for example goods for the lorry were added (none). `words`: the reply as sent. */
export type AddressUpdate = { soNumber: string; customerName: string | null; doNumbers: string[]; words: string };

/** Which of these SOs are in Postage Planning now. Null when it cannot be read. */
export type InPlanning = (docNos: string[]) => Promise<ReadonlySet<string> | null>;

async function unlistedReplies(sb: Sb, companyId: number, salespeople: string[] | null, listed: ReadonlySet<string>, inPlanning: InPlanning): Promise<AddressUpdate[] | null> {
  const asked = await paginateAll<{ doc_no: string; debtor_name: string | null; status: string | null; postage_customer_reply: CustomerReply | null }>((from, to) =>
    applySoScope(scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, debtor_name, status, postage_customer_reply'), companyId), salespeople)
      .eq('postage_address_status', 'TO_UPDATE').order('doc_no').range(from, to));
  if (asked.error || asked.truncated) return null;
  const rows = asked.data ?? [];
  if (rows.length === 0) return [];
  const open = await openPostageDos(sb, companyId, rows.map((r) => r.doc_no));
  if (!open) return null;
  const noDo = rows.filter((r) => !open.has(r.doc_no) && !listed.has(r.doc_no) && soCanRaiseDo(r.status, null) && !SO_DELIVERED_OR_BEYOND.has(String(r.status ?? '').toUpperCase())).map((r) => r.doc_no);
  const planned = noDo.length === 0 ? new Set<string>() : await inPlanning(noDo);
  if (!planned) return null;
  const lost = new Set(noDo.filter((docNo) => !planned.has(docNo)));
  return rows.filter((r) => open.has(r.doc_no) || lost.has(r.doc_no))
    .map((r) => ({ soNumber: r.doc_no, customerName: r.debtor_name, doNumbers: open.get(r.doc_no) ?? [], words: r.postage_customer_reply?.words ?? '' }));
}

export type ReadySosResult = { ok: true; salesOrders: ReadySo[]; addressUpdates: AddressUpdate[] } | { ok: false; what: string };

/**
 * "Address confirmed", newest number first: the SOs staff converted to postage that still have accessories to post. One that
 * went on hold or lost its stock stays, with that as its `problem`, because it is on no other list. The TMS checks the same
 * rules again when it makes the drafts. `salespeople` is the caller's sales scope, null for everyone's orders.
 */
export async function postageReadySos(sb: Sb, c: CompanyScopeCtx, sql: () => Sql, companyId: number, salespeople: string[] | null, inPlanning: InPlanning): Promise<ReadySosResult> {
  const open = await deliverableDocNos(c, sb, sql);
  if ('error' in open) return { ok: false, what: 'the SOs' };
  const converted = await paginateAll<{ doc_no: string }>((from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no'), companyId).not('postage_converted_at', 'is', null).order('doc_no').range(from, to));
  if (converted.error || converted.truncated) return { ok: false, what: 'the SOs' };
  const isConverted = new Set((converted.data ?? []).map((s) => s.doc_no));
  const read = await readPostageSos(sb, c, sql, companyId, open.docNos.filter((d) => isConverted.has(d)), salespeople);
  if (!read.ok) return read;
  const live = [...read.sos].filter(([, so]) => !so.closed);
  const measuresOf = await readItemMeasures(sb, companyId, live.flatMap(([, so]) => so.lines.map((l) => l.itemCode)));
  if (!measuresOf) return { ok: false, what: 'the weights of the goods' };
  const salesOrders = live
    .map(([soNumber, so]): ReadySo => {
      const to = soAddressOf(so.head);
      const { customerName, phone, state, postcode } = to;
      const customer = customerOf({ debtorCode: textOf(so.head.debtor_code), debtorName: textOf(so.head.debtor_name) });
      return { soNumber, customer, customerName, phone, address: addressTextOf(to), state, postcode, addressStatus: so.addressStatus, problem: so.stop ?? (so.addressStatus === 'TO_UPDATE' ? addressToUpdate(soNumber) : so.problem), lines: so.lines.map((l) => ({ ...l, ...measuresOf(l.itemCode) })) };
    })
    .sort((a, b) => b.soNumber.localeCompare(a.soNumber));
  const addressUpdates = await unlistedReplies(sb, companyId, salespeople, new Set(salesOrders.map((s) => s.soNumber)), inPlanning);
  return addressUpdates ? { ok: true, salesOrders, addressUpdates } : { ok: false, what: 'the replies of the customers' };
}
