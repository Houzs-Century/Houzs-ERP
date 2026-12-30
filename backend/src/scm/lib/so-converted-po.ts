// ----------------------------------------------------------------------------
// so-converted-po — resolve, per SO doc_no, the system Purchase Order numbers
// raised against that SO's lines (the POs the SO was "converted into").
//
// Drives the Sales Orders list "PO No." column (owner 2026-07-24: the column
// used to show the CUSTOMER's hand-typed PO # — never filled for 2990 — where
// the operator expected the system PO the SO produced).
//
// Chain (migration 0098 — the same link dropship-batch.ts walks):
//     scm.purchase_order_items.so_item_id  = an SO line id
//        → scm.mfg_sales_order_items.doc_no = the SO the line belongs to
//        → scm.purchase_order_items.purchase_order_id
//        → scm.purchase_orders.po_number
//
// A SO can raise SEVERAL POs (different suppliers), so each doc_no maps to a
// SORTED, de-duped list. CANCELLED POs are dropped — a cancelled PO is not a
// live conversion and printing its number would mislead; DRAFT and every live
// stage are kept (the SO did produce that PO).
//
// Best-effort: any read error yields an empty map (the column shows "—"),
// never a throw — the PO number is an ancillary column, not load-bearing for
// the list, and must never 500 it.
//
// Readers: the Sales Orders list (numbers only) and the Service Case list +
// detail "Order PO" (services/assrOrderPos.ts), which needs the PO id too so
// the detail can link each number to its PO page. ONE walk, two projections.
//
// `companyId` is REQUIRED (number | null) and, when a number, goes on all
// three reads as company_id = <id>. The SCM client is the service role, so
// that predicate is the only thing keeping a doc_no or line id of the other
// company's books out of the answer. null = no predicate, and a caller passing
// it has to say why.
// ----------------------------------------------------------------------------

import { effectiveDelivery } from '../shared/effective-delivery';
import { chunkIn } from './paginate-all';
import { isBoundLineForCompany } from './so-stock-allocation';

async function readIn<T>(
  ids: string[],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client
  build: (part: string[]) => any,
): Promise<T[] | null> {
  const r = await chunkIn<T>(ids, (part, from, to) => build(part).order('id').range(from, to));
  return r.error || r.truncated ? null : r.data;
}

export type SoConvertedPo = { id: string; po_number: string };

export async function soConvertedPoNumbers(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client
  sb: any,
  docNos: Array<string | null | undefined>,
  companyId: number | null,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const [doc, pos] of await soConvertedPos(sb, docNos, companyId)) out.set(doc, poNumbersOf(pos));
  return out;
}

const poNumbersOf = (pos: readonly SoConvertedPo[]): string[] => [...new Set(pos.map((p) => p.po_number))];

/** PURE. soConvertedPoNumbers' answer from links already read. */
export function convertedPoNumbersOf(links: readonly SoPoLink[] | null): Map<string, string[]> {
  return new Map([...convertedPosOf(links)].map(([doc, pos]) => [doc, poNumbersOf(pos)]));
}

/**
 * Per SO LINE (so_item_id) the system PO numbers raised AGAINST THAT LINE — the
 * line's OWN incoming PO, the same `purchase_order_items.so_item_id` link
 * `soConvertedPos` walks, but keyed per line instead of rolled up to the doc.
 *
 * This is what the Sales Order detail's "Incoming PO" chip should show: the PO
 * this line was ordered on, NOT the PO whose physical FIFO batch its goods later
 * shipped from (a shared-stock line can consume a lot received under another
 * order's PO — correct for costing, misleading as "this line's PO"). CANCELLED
 * POs are dropped. Best-effort: any read error yields an empty map, never a throw.
 *
 * `etas` (BUG-72): per PO number, when the still-open goods arrive — the same
 * rule MRP's coverage ETA uses (mrp.ts, migration 0180): the PO line's latest
 * revised delivery date, else the PO header's. Earliest across the line's open
 * rows on that PO; a fully received PO has no ETA, so no key.
 *
 * `companyId` is REQUIRED (number | null); when a number it scopes every read,
 * the only boundary under the service-role client.
 */
export type SoLineBoundPos = { pos: string[]; etas: Record<string, string> };

type DateCols = {
  supplier_delivery_date_2: string | null;
  supplier_delivery_date_3: string | null;
  supplier_delivery_date_4: string | null;
};
const REVISED = 'supplier_delivery_date_2, supplier_delivery_date_3, supplier_delivery_date_4';

/** Owner 2026-12-17: an SO line names only the PO its goods come from. A pooled
 *  line's PO link is bookkeeping (another order may draw that PO first), so only
 *  bound lines get their linked PO chips; pooled lines show the allocation trace. */
export function boundSoLineIds(
  rows: ReadonlyArray<{ id: string; company_id?: number | null; item_group?: unknown; item_code?: unknown; c2_order_bound: boolean | null }>,
  companyId: number | null,
): string[] {
  return rows
    .filter((r) => isBoundLineForCompany(r.company_id ?? companyId,
      typeof r.item_group === 'string' ? r.item_group : null, typeof r.item_code === 'string' ? r.item_code : null, r.c2_order_bound))
    .map((r) => r.id);
}

export async function soLineBoundPoNumbers(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client
  sb: any,
  soItemIds: Array<string | null | undefined>,
  companyId: number | null,
): Promise<Map<string, SoLineBoundPos>> {
  const out = new Map<string, SoLineBoundPos>();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client
  const scoped = (q: any) => (companyId == null ? q : q.eq('company_id', companyId));
  const ids = [...new Set(soItemIds.filter((d): d is string => !!d))];
  if (ids.length === 0) return out;
  try {
    type Link = DateCols & {
      so_item_id: string; purchase_order_id: string;
      delivery_date: string | null; qty: number | null; received_qty: number | null;
    };
    const links: Link[] = [];
    const poIds = new Set<string>();
    const linkRows = await readIn<Link>(ids, (part) => scoped(sb
      .from('purchase_order_items')
      .select(`so_item_id, purchase_order_id, qty, received_qty, delivery_date, ${REVISED}`))
      .in('so_item_id', part)
      .not('purchase_order_id', 'is', null));
    if (!linkRows) return out;
    for (const r of linkRows) {
      if (r.so_item_id && r.purchase_order_id) {
        links.push(r);
        poIds.add(r.purchase_order_id);
      }
    }
    if (links.length === 0) return out;
    type Head = DateCols & { id: string; po_number: string | null; status: string | null; expected_at: string | null };
    const headById = new Map<string, Head>();
    const heads = await readIn<Head>([...poIds], (part) => scoped(sb
      .from('purchase_orders')
      .select(`id, po_number, status, expected_at, ${REVISED}`))
      .in('id', part));
    if (!heads) return out;
    for (const p of heads) {
      if ((p.status ?? '').toUpperCase() === 'CANCELLED') continue;
      if (p.po_number) headById.set(p.id, p);
    }
    const bySoItem = new Map<string, { pos: Set<string>; etas: Record<string, string> }>();
    for (const l of links) {
      const head = headById.get(l.purchase_order_id);
      if (!head?.po_number) continue;
      const num = head.po_number;
      let e = bySoItem.get(l.so_item_id);
      if (!e) { e = { pos: new Set(), etas: {} }; bySoItem.set(l.so_item_id, e); }
      e.pos.add(num);
      const open = (l.qty ?? 0) - (l.received_qty ?? 0) > 0 && (head.status ?? '').toUpperCase() !== 'RECEIVED';
      if (!open) continue;
      const eta = effectiveDelivery(l.delivery_date, l.supplier_delivery_date_2, l.supplier_delivery_date_3, l.supplier_delivery_date_4)
        ?? effectiveDelivery(head.expected_at, head.supplier_delivery_date_2, head.supplier_delivery_date_3, head.supplier_delivery_date_4);
      if (eta && (!e.etas[num] || eta < e.etas[num])) e.etas[num] = eta;
    }
    for (const [itemId, e] of bySoItem) {
      out.set(itemId, { pos: [...e.pos].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), etas: e.etas });
    }
    return out;
  } catch {
    return out;
  }
}

export async function soConvertedPos(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client
  sb: any,
  docNos: Array<string | null | undefined>,
  companyId: number | null,
): Promise<Map<string, SoConvertedPo[]>> {
  const out = new Map<string, SoConvertedPo[]>();
  const docs = [...new Set(docNos.filter((d): d is string => !!d))];
  if (docs.length === 0) return out;

  try {
    return convertedPosOf(await soPoLinks(sb, docs, companyId, 'drop'));
  } catch {
    return out;
  }
}

/** PURE. The orders' purchase orders from their links; none when the links could not be read. */
export function convertedPosOf(links: readonly SoPoLink[] | null): Map<string, SoConvertedPo[]> {
  const out = new Map<string, SoConvertedPo[]>();
  if (!links) return out;
  const byDoc = new Map<string, Map<string, SoConvertedPo>>();
  for (const l of links) {
    if (!l.po.po_number) continue;
    let m = byDoc.get(l.so.doc_no);
    if (!m) { m = new Map(); byDoc.set(l.so.doc_no, m); }
    m.set(l.po.id, { id: l.po.id, po_number: l.po.po_number });
  }
  for (const [doc, m] of byDoc) {
    out.set(doc, [...m.values()].sort((a, b) => a.po_number.localeCompare(b.po_number, undefined, { numeric: true })));
  }
  return out;
}

export type SoPoLink = { so: { doc_no: string; item_code: string | null }; po: { id: string; po_number: string | null; status: string | null } };

/**
 * Every PO line raised against these SOs' lines, with the line's doc_no and its
 * PO head; `cancelled` 'drop' leaves out CANCELLED POs, in ONE embedded read per doc batch. It replaced a three-step walk
 * (SO lines by doc_no, PO lines by line id, POs by id) that made 146,906
 * requests on 27 Nov 2026 (Supabase egress review, 2 Dec 2026).
 * `companyId` null = every company; a number scopes all three tables.
 * Null on a read error or a truncated read.
 */
export async function soPoLinks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client
  sb: any,
  docs: string[],
  companyId: number | null,
  cancelled: 'keep' | 'drop',
): Promise<SoPoLink[] | null> {
  return readSoPoLinks<SoPoLink>(sb, docs, companyId, cancelled, '');
}

export type SoPoLineLink = SoPoLink & { so_item_id: string | null; delivery_date: string | null };

/** soPoLinks without cancelled POs, each with the SO line it was raised for and its delivery date. */
export async function soPoLineLinks(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client
  sb: any,
  docs: string[],
  companyId: number | null,
): Promise<SoPoLineLink[] | null> {
  try {
    return await readSoPoLinks<SoPoLineLink>(sb, docs, companyId, 'drop', 'so_item_id, delivery_date, ');
  } catch (e) {
    console.error('[so-converted-po] purchase order links not read:', (e as Error).message);
    return null;
  }
}

async function readSoPoLinks<T>(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client
  sb: any,
  docs: string[],
  companyId: number | null,
  cancelled: 'keep' | 'drop',
  extraCols: string,
): Promise<T[] | null> {
  const r = await chunkIn<T>(docs, (part, from, to) => {
    let q = sb.from('purchase_order_items')
      .select(extraCols + 'so:mfg_sales_order_items!inner(doc_no, item_code), po:purchase_orders!inner(id, po_number, status)')
      .in('so.doc_no', part);
    if (cancelled === 'drop') q = q.neq('po.status', 'CANCELLED');
    if (companyId != null) q = q.eq('company_id', companyId).eq('so.company_id', companyId).eq('po.company_id', companyId);
    return q.order('id').range(from, to);
  });
  return r.error || r.truncated ? null : r.data;
}
