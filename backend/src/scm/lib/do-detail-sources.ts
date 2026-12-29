/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and Hono context, as in do-line-source.ts */
import type { MrpResult } from '../routes/mrp';
import type { VariantAttrs } from '../shared';
import { activeCompanyId, scopeToCompany } from './companyScope';
import { dsRackLabels, isDsBatch } from './dead-stock-tags';
import { resolveDoSourceChains } from './do-line-source';
import { resolveWorkedOutSources } from './do-line-worked-out-sources';
import type { SourceChain } from './stock-source-chain';

export type DoDetailHead = { id: string; do_number: string | null; warehouse_id: string | null };

export type DoLineSourceFields = {
  source_pos: string[];
  source_adj: boolean;
  racks: string[];
  rack_suggested: boolean;
  source_chains: SourceChain[];
};

export const NO_LINE_SOURCES: DoLineSourceFields = { source_pos: [], source_adj: false, racks: [], rack_suggested: false, source_chains: [] };

type Line = { id: string } & Record<string, unknown>;

/**
 * Where each line of one delivery order comes from: its Source PO and Rack.
 * `loadMrp` runs only when a line's goods can be told from the MRP run alone;
 * a caller that answers null leaves that line for GET /:id/sources.
 */
export async function loadDoDetailSources(
  sb: any,
  c: any,
  head: DoDetailHead,
  lines: readonly Line[],
  loadMrp: () => Promise<MrpResult | null>,
): Promise<{ lineWh: Map<string, string | null>; byLine: Map<string, DoLineSourceFields>; error: null } | { error: string }> {
  const companyId = activeCompanyId(c) ?? null;
  const chainLines = lines.map((it) => ({
    id: it.id,
    delivery_order_id: head.id,
    item_code: (it.item_code as string | null) ?? null,
    item_group: (it.item_group as string | null) ?? null,
    variants: (it.variants as VariantAttrs | null) ?? null,
    so_item_id: (it.so_item_id as string | null) ?? null,
  }));
  const chainsByLine = await resolveDoSourceChains(sb, companyId, chainLines, loadMrp);
  const { lineWh, byLine: traced } = await resolveWorkedOutSources(sb, [{
    id: head.id, do_number: head.do_number, warehouse_id: head.warehouse_id, company_id: activeCompanyId(c),
  }], chainLines.map((l, n) => ({ ...l, rack_id: (lines[n]?.rack_id as string | null) ?? null })),
  () => scopeToCompany(sb.from('warehouse_rack_movements').select('source_doc_no, item_code, rack_label'), c), chainsByLine);

  const soItemIds = [...new Set(chainLines.map((l) => l.so_item_id).filter((x): x is string => !!x))];
  const dsBySoItem = new Map<string, string>();
  let dsRack: ReadonlyMap<string, string | null> = new Map();
  if (soItemIds.length > 0 && companyId != null) {
    const { data, error } = await scopeToCompany(sb.from('mfg_sales_order_items').select('id, allocated_batch_no').in('id', soItemIds), c) as { data: Array<{ id: string; allocated_batch_no: string | null }> | null; error: { message: string } | null };
    if (error) return { error: error.message };
    for (const r of data ?? []) if (r.allocated_batch_no && isDsBatch(r.allocated_batch_no)) dsBySoItem.set(r.id, r.allocated_batch_no);
    dsRack = new Map(await dsRackLabels(sb, companyId, [...dsBySoItem.values()]));
  }

  const byLine = new Map<string, DoLineSourceFields>();
  for (const l of chainLines) {
    const t = traced.get(l.id) ?? { source_pos: [], source_adj: false, racks: [], rack_suggested: false };
    const ds = l.so_item_id ? dsBySoItem.get(l.so_item_id) ?? null : null;
    const own = ds !== null && !t.source_pos.some((p) => isDsBatch(p));
    const rack = own ? dsRack.get(ds) ?? null : null;
    byLine.set(l.id, {
      source_pos: own ? [ds] : t.source_pos,
      source_adj: t.source_adj,
      racks: rack ? [rack] : t.racks,
      rack_suggested: rack ? false : t.rack_suggested,
      source_chains: [...(chainsByLine.get(l.id) ?? [])],
    });
  }
  return { lineWh, byLine, error: null };
}
