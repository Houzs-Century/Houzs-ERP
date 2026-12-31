import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { DELIVERY_STATES, daysBetween, derivePlanningState } from '../routes/delivery-planning';
import { isServiceLine } from '../shared';
import { companyCodeMap, houzsCompanyId, scopeToCompanyId, type CompanyScopeCtx } from './companyScope';
import { withDiningRegion, type RegionConfig } from './delivery-board-regions';
import { assembleSoOrders, type SoBoardRow, type SoHeaderRow } from './delivery-board-so-rows';
import { boardSourceOf, boardSql, kickOffRestBoardReads, loadBoardHead, loadBoardMaps } from './delivery-board-source';
import { deliverableSoLines, type PickerLine } from './deliverable-so-lines';
import { isSmallGoods } from './delivery-invoice-flow';
import { todayMyt } from './my-time';
import type { PostageAddressStatus } from './postage-customer-reply';
import { valueOf } from './postage-ready-sos';
import { chunkIn } from './paginate-all';
import { leftToDeliver, takenByDos } from './tms-postage-taken';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Fail = { stage: string; err: unknown };

/** Goods of one SO line still to deliver, less what draft DOs hold. */
export type PostageItem = { itemCode: string; description: string | null; qty: number; valueSen: number };
/** One Postage Planning row: the board row of the order, with what is left to post. */
export type PostagePlanningRow = SoBoardRow & {
  ac_sales_exemption_expiry: string | null;
  po_nos: string[];
  items_left: PostageItem[];
  items_left_sen: number;
  accessories_left: boolean;
  postage_address_status: PostageAddressStatus | null;
};

const noLap = () => undefined;

async function boardPass(c: Ctx, onlyDocs: string[] | null, display: boolean) {
  const sb = c.get('supabase');
  const source = boardSourceOf(c) === 'sql' ? 'sql' : 'rest';
  const today = todayMyt();
  const head = await loadBoardHead(c, sb, source, { onlyDocs, ownDocs: null, band: null, today, countDeliveredOnly: false, countsOnly: !display, lap: noLap });
  if ('err' in head) return head;
  const houzs = houzsCompanyId(c);
  const soRows = head.ok.soRowsRaw.filter((r: SoHeaderRow) => Number(r.company_id) === houzs
    && String(r.status ?? '').toUpperCase() !== 'DELIVERED' && (r.customer_delivery_date != null || r.processing_date != null));
  const docNos = soRows.map((r) => String(r.doc_no));
  const maps = await loadBoardMaps(c, sb, source, { docNos, soRows, display, rest: kickOffRestBoardReads(sb, source, docNos, soRows, display), lap: noLap });
  if ('err' in maps) return maps;
  const regionCfg = withDiningRegion(head.ok.regionCfg);
  const orders = assembleSoOrders(soRows, maps.ok, {
    today, want: 'postage', postageOn: true, showSoNote: true, regionCfg, codeMap: companyCodeMap(c),
    whCode: new Map(head.ok.whRows.map((w) => [w.id, (w.code ?? '').trim()])), whName: new Map(head.ok.whRows.map((w) => [w.id, w.name ?? (w.code ?? '').trim()])),
    deliveryStates: DELIVERY_STATES, deriveState: derivePlanningState, daysLeft: daysBetween,
  });
  return { ok: { orders, maps: maps.ok, regionCfg } };
}

function itemsOf(lines: readonly PickerLine[], taken: NonNullable<Awaited<ReturnType<typeof takenByDos>>>): PostageItem[] {
  return lines.flatMap((l) => {
    const qty = leftToDeliver(l.soItemId, l.remaining, taken, taken).left;
    return qty > 0 ? [{ itemCode: l.itemCode, description: l.description, qty, valueSen: valueOf(l, qty) }] : [];
  });
}

/** Which of these orders are in Postage Planning now, so they can be converted. */
export async function docsInPostagePlanning(c: Ctx, docNos: string[]): Promise<{ ok: Set<string> } | Fail> {
  const found = await boardPass(c, docNos, false);
  return 'err' in found ? found : { ok: new Set(found.ok.orders.map((o) => o.so_doc_no)) };
}

/** The request seen as the Houzs company: Postage Planning shows its orders whichever company is active. */
export const asHouzs = (c: Ctx, companyId: number): CompanyScopeCtx => ({ get: (key: string) => (key === 'companyId' ? companyId : c.get(key as keyof Variables)) });

/**
 * The orders the Delivery Planning board leaves out because only accessories are left to deliver (lib/postage-planning.ts),
 * oldest delivery date first. The board's own reads decide it, so an order is on the board or here, never both or neither.
 */
export async function postagePlanningRows(c: Ctx): Promise<{ ok: { rows: PostagePlanningRow[]; regions: RegionConfig['regions'] } } | Fail> {
  const found = await boardPass(c, null, false);
  if ('err' in found) return found;
  const docNos = [...new Set(found.ok.orders.map((o) => o.so_doc_no))];
  if (docNos.length === 0) return { ok: { rows: [], regions: found.ok.regionCfg.regions } };

  const sb = c.get('supabase');
  const companyId = houzsCompanyId(c)!;
  const [full, lines] = await Promise.all([boardPass(c, docNos, true), deliverableSoLines(sb, asHouzs(c, companyId), () => boardSql(c.env), docNos)]);
  if ('err' in full) return full;
  const goods = new Map<string, PickerLine[]>();
  for (const l of lines) if (l.remaining > 0 && !isServiceLine(l)) goods.set(l.docNo, [...(goods.get(l.docNo) ?? []), l]);
  const taken = await takenByDos(sb, companyId, [...goods.values()].flat().map((l) => l.soItemId), []);
  if (!taken) return { stage: 'delivery_orders', err: new Error('Could not read the DOs of these SOs.') };

  const replied = await chunkIn<{ doc_no: string; postage_address_status: PostageAddressStatus | null }>(docNos, (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, postage_address_status'), companyId).in('doc_no', batch).not('postage_address_status', 'is', null).order('doc_no').range(from, to));
  if (replied.error || replied.truncated) return { stage: 'postage_replies', err: replied.error ?? new Error('Too many SOs to read.') };
  const statusOf = new Map(replied.data.map((r) => [r.doc_no, r.postage_address_status]));

  const { orders, maps, regionCfg } = full.ok;
  const rows = orders.map((o): PostagePlanningRow => {
    const items = itemsOf(goods.get(o.so_doc_no) ?? [], taken);
    const hadLorryGoods = (maps.linesByDoc.get(o.so_doc_no) ?? []).some((l) => {
      const line = { itemGroup: l.item_group, itemCode: l.item_code ?? null };
      return !l.cancelled && !isServiceLine(line) && !isSmallGoods(line);
    });
    return {
      ...o, ac_sales_exemption_expiry: maps.acExpiryByDoc.get(o.so_doc_no) ?? null, po_nos: maps.poNosByDoc.get(o.so_doc_no) ?? [],
      items_left: items, items_left_sen: items.reduce((sum, i) => sum + i.valueSen, 0), accessories_left: hadLorryGoods,
      postage_address_status: statusOf.get(o.so_doc_no) ?? null,
    };
  });
  return { ok: { rows, regions: regionCfg.regions } };
}
