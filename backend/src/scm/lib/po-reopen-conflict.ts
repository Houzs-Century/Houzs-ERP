import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';

/* Reopening a cancelled PO puts its Sales Order links back to work. While it
   was cancelled, those Sales Order lines were free to be bought on another PO;
   if one was, reopening would make two live POs buy the same customer line.
   Owner decision 2026-12-02 (5A): refuse the reopen and name both. A PO that
   is CANCELLED or DRAFT does not count as covering a line. */

const NOT_LIVE = new Set(['CANCELLED', 'DRAFT']);

export type PoReopenConflict = {
  soItemId: string;
  soDocNo: string | null;
  soItemCode: string | null;
  otherPoNumber: string | null;
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped supabase-js client this tree passes around
type Sb = any;

/** The first Sales Order line this PO links (directly or through an
 *  allocation slice) that another live PO already covers, or null. Throws on a
 *  failed read, so the caller refuses rather than reopening blind. */
export async function findPoReopenConflict(sb: Sb, companyId: number, poId: string): Promise<PoReopenConflict | null> {
  const { data: ownLines, error: lineErr } = await scopeToCompanyId(
    sb.from('purchase_order_items').select('id, so_item_id'), companyId,
  ).eq('purchase_order_id', poId);
  if (lineErr) throw new Error(`po line read failed: ${lineErr.message}`);
  const lines = (ownLines ?? []) as Array<{ id: string; so_item_id: string | null }>;
  const ownLineIds = new Set(lines.map((l) => l.id));
  const soItemIds = new Set(lines.map((l) => l.so_item_id).filter((v): v is string => !!v));

  if (ownLineIds.size > 0) {
    const { data: ownSlices, error } = await chunkIn<{ so_item_id: string | null }>([...ownLineIds], (batch, from, to) =>
      scopeToCompanyId(sb.from('purchase_order_item_allocations').select('so_item_id'), companyId)
        .in('purchase_order_item_id', batch).order('id').range(from, to));
    if (error) throw new Error(`po allocation read failed: ${error.message}`);
    for (const s of ownSlices) if (s.so_item_id) soItemIds.add(s.so_item_id);
  }
  if (soItemIds.size === 0) return null;
  const wanted = [...soItemIds];

  const { data: directHits, error: directErr } = await chunkIn<{ id: string; purchase_order_id: string; so_item_id: string }>(wanted, (batch, from, to) =>
    scopeToCompanyId(sb.from('purchase_order_items').select('id, purchase_order_id, so_item_id'), companyId)
      .in('so_item_id', batch).order('id').range(from, to));
  if (directErr) throw new Error(`po line read failed: ${directErr.message}`);
  const { data: sliceHits, error: sliceErr } = await chunkIn<{ purchase_order_item_id: string; so_item_id: string }>(wanted, (batch, from, to) =>
    scopeToCompanyId(sb.from('purchase_order_item_allocations').select('purchase_order_item_id, so_item_id'), companyId)
      .in('so_item_id', batch).order('id').range(from, to));
  if (sliceErr) throw new Error(`po allocation read failed: ${sliceErr.message}`);

  const candidates: Array<{ soItemId: string; poId: string | null; poItemId: string }> = [];
  for (const h of directHits) if (h.purchase_order_id !== poId) candidates.push({ soItemId: h.so_item_id, poId: h.purchase_order_id, poItemId: h.id });
  const sliceLineIds = [...new Set(sliceHits.map((s) => s.purchase_order_item_id).filter((id) => !ownLineIds.has(id)))];
  if (sliceLineIds.length > 0) {
    const { data: sliceLines, error } = await chunkIn<{ id: string; purchase_order_id: string }>(sliceLineIds, (batch, from, to) =>
      scopeToCompanyId(sb.from('purchase_order_items').select('id, purchase_order_id'), companyId)
        .in('id', batch).order('id').range(from, to));
    if (error) throw new Error(`po line read failed: ${error.message}`);
    const poOfLine = new Map(sliceLines.map((l) => [l.id, l.purchase_order_id]));
    for (const s of sliceHits) {
      if (ownLineIds.has(s.purchase_order_item_id)) continue;
      const otherPo = poOfLine.get(s.purchase_order_item_id) ?? null;
      if (otherPo !== poId) candidates.push({ soItemId: s.so_item_id, poId: otherPo, poItemId: s.purchase_order_item_id });
    }
  }
  const otherPoIds = [...new Set(candidates.map((c) => c.poId).filter((v): v is string => !!v))];
  if (otherPoIds.length === 0) return null;

  const { data: pos, error: poErr } = await chunkIn<{ id: string; po_number: string | null; status: string | null }>(otherPoIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('purchase_orders').select('id, po_number, status'), companyId)
      .in('id', batch).order('id').range(from, to));
  if (poErr) throw new Error(`po read failed: ${poErr.message}`);
  const livePo = new Map(pos
    .filter((p) => !NOT_LIVE.has((p.status ?? '').toUpperCase()))
    .map((p) => [p.id, p.po_number]));
  const hit = candidates
    .filter((c) => c.poId && livePo.has(c.poId))
    .sort((a, b) => a.soItemId.localeCompare(b.soItemId) || String(livePo.get(a.poId!)).localeCompare(String(livePo.get(b.poId!)))).at(0);
  if (!hit) return null;

  const { data: soLine, error: soErr } = await scopeToCompanyId(
    sb.from('mfg_sales_order_items').select('id, doc_no, item_code'), companyId,
  ).eq('id', hit.soItemId).maybeSingle();
  if (soErr) throw new Error(`sales order line read failed: ${soErr.message}`);
  const so = soLine as { doc_no: string | null; item_code: string | null } | null;
  return { soItemId: hit.soItemId, soDocNo: so?.doc_no ?? null, soItemCode: so?.item_code ?? null, otherPoNumber: livePo.get(hit.poId!) ?? null };
}

export function poReopenConflictBody(c: PoReopenConflict) {
  const soLabel = [c.soDocNo, c.soItemCode].filter(Boolean).join(' ') || c.soItemId;
  return {
    error: 'so_line_on_other_po',
    message: `Cannot reopen: Sales Order line ${soLabel} is already covered by live purchase order `
      + `${c.otherPoNumber ?? 'unknown'}. Cancel or unlink it there first, or raise a new purchase order.`,
    soItemId: c.soItemId,
    soDocNo: c.soDocNo,
    otherPoNumber: c.otherPoNumber,
  };
}
