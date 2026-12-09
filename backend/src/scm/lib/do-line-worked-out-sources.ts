/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and its untyped rows, as in delivery-orders-mfg.ts */
import { computeVariantKey, type VariantAttrs } from '../shared';
import { traceDoShipmentSources } from './source-po-trace';
import type { SourceChain } from './stock-source-chain';
import { chainPlacement, chainPos } from './do-line-source';
import { resolveDoLineRacks, doLineRackAnswer, loadShippedFromRacksByDo } from './do-line-racks';
import { resolveDoLineWarehousesForDos } from './do-line-warehouses';

const PC_BATCH = /(?:^|-)PC[OR]-/i;

const wouldTakePlacements = (chains: readonly SourceChain[] | undefined): Array<{ docNo: string | null; docId: string | null }> | null => {
  const allocated = (chains ?? []).filter((c) => c.state === 'allocated');
  if (allocated.length === 0) return null;
  return allocated.map(chainPlacement).filter((p): p is { docNo: string | null; docId: string | null } => p !== null);
};

export type WorkedOutDo = {
  id: string;
  do_number: string | null;
  warehouse_id: string | null;
  company_id: number | undefined;
};

export type WorkedOutLineInput = {
  id: string;
  delivery_order_id: string;
  item_code: string | null;
  item_group: string | null;
  variants: VariantAttrs | null;
  so_item_id: string | null;
  rack_id: string | null;
};

export type WorkedOutSource = { source_pos: string[]; source_adj: boolean; racks: string[]; rack_suggested: boolean };

export type WorkedOutSources = {
  lineWh: Map<string, string | null>;
  byLine: Map<string, WorkedOutSource>;
};

/**
 * `scopedRackMoves` builds the caller's company-scoped
 * `select('source_doc_no, item_code, rack_label')` on `warehouse_rack_movements`;
 * every other read is keyed on ids the caller already read under its company
 * predicate (the DOs, their lines, and what those lines point at).
 */
/**
 * do-line-worked-out-sources — the Source PO(s) and Rack(s) a delivery-order line
 * is WORKED OUT to come from, for a batch of DOs. One rule, read by the DO detail
 * (GET /delivery-orders-mfg/:id) and the packing list (GET /trips/packing*).
 *
 * Per line, in order:
 *   PO   = the stock-ledger trace of this DO's OUT for the line's bucket
 *          (source-po-trace.ts), else the POs among the line's source chains
 *          (`chainsByLine`, from resolveDoSourceChains in do-line-source.ts).
 *          The PO the SO line was bought for is never used on its own.
 *   Rack = the operator's picked rack, else the rack this DO stocked the goods out
 *          of, else the racks the line's source PO(s) were received onto in its
 *          ship-from warehouse, else ONE suggested rack: the oldest non-GRN placement
 *          of the same variant (rack_suggested = true; do-line-racks.ts).
 * A line's dispatch stamp (delivery_order_items.shipped_from) is NOT read here:
 * each reader lets a fitting stamp win and marks everything else worked out.
 *
 * Query count does not grow with the number of DOs: every read is one statement
 * per id chunk (see do-line-worked-out-sources.test.ts for the measured count).
 */
export async function resolveWorkedOutSources(
  sb: any,
  dos: readonly WorkedOutDo[],
  lines: readonly WorkedOutLineInput[],
  scopedRackMoves: () => any,
  chainsByLine: ReadonlyMap<string, readonly SourceChain[]>,
): Promise<WorkedOutSources> {
  const doById = new Map(dos.map((d) => [d.id, d]));
  const [lineWh, trace] = await Promise.all([
    resolveDoLineWarehousesForDos(sb, lines, (l) => {
      const d = doById.get(l.delivery_order_id);
      return { warehouseId: d?.warehouse_id ?? null, companyId: d?.company_id };
    }),
    traceDoShipmentSources(sb, dos.map((d) => d.id)),
  ]);
  const rackItems: Array<{ id: string } & Record<string, unknown>> = lines.map((l) => ({ ...l }));
  const [doRacks, shippedByDo] = await Promise.all([
    resolveDoLineRacks(sb, rackItems, lineWh),
    loadShippedFromRacksByDo(scopedRackMoves, dos.map((d) => d.do_number)),
  ]);

  const bucketOf = (l: WorkedOutLineInput): string =>
    `${l.delivery_order_id}::${l.item_code ?? ''}::${computeVariantKey(l.item_group ?? null, l.variants ?? null)}`;
  const traceOf = (l: WorkedOutLineInput) => trace.byBucket.get(bucketOf(l));
  const byLine = new Map<string, WorkedOutSource>();
  for (const l of lines) {
    const t = traceOf(l) ?? { pos: [], adjQty: 0 };
    const tracedPos = t.pos.filter((po) => !PC_BATCH.test(po));
    const sourcePos = tracedPos.length > 0 ? tracedPos : (t.adjQty > 0 ? [] : chainPos(chainsByLine.get(l.id)));
    const doNo = doById.get(l.delivery_order_id)?.do_number ?? null;
    const rack = doLineRackAnswer(doRacks, {
      warehouseId: lineWh.get(l.id) ?? null,
      itemCode: l.item_code,
      variantKey: computeVariantKey(l.item_group ?? null, l.variants ?? null),
      rackId: l.rack_id,
      sourcePos,
      placements: wouldTakePlacements(chainsByLine.get(l.id)),
    }, shippedByDo && doNo ? (shippedByDo.get(doNo) ?? null) : null);
    byLine.set(l.id, { source_pos: sourcePos, source_adj: t.adjQty > 0, racks: rack.racks, rack_suggested: rack.suggested });
  }
  return { lineWh, byLine };
}
