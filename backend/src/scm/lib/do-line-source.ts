/* eslint-disable @typescript-eslint/no-explicit-any -- the scm service client and its untyped rows, as in stock-source-chain.ts */
import type { MrpResult } from '../routes/mrp';
import { resolveDoLineSourceChains, resolveSoLineSourceChains, type ChainDoLine, type SourceChain } from './stock-source-chain';
import { soLineReadySourcePos, type ReadySourceChip } from './source-po-trace';
import { scopeToCompanyId } from './companyScope';
import { chunkIn } from './paginate-all';

/** PURE. A READY projection chip as a source chain the screens already draw. */
export function readyChipToChain(chip: ReadySourceChip): SourceChain {
  const origin: SourceChain['origin'] =
    chip.kind === 'po' && chip.po ? { kind: 'PO', docNo: chip.po, docId: null, label: null }
      : chip.kind === 'consignment' ? { kind: 'CONSIGNMENT', docNo: chip.doc ?? null, docId: null, label: null }
        : chip.kind === 'adjustment' ? { kind: 'ADJUSTMENT', docNo: chip.doc ?? null, docId: null, label: chip.label ?? null }
          : { kind: 'STOCK', docNo: null, docId: null, label: chip.warehouse ?? null };
  return { origin, grn: null, via: [], qty: chip.qty, state: 'allocated' };
}

const asAllocated = (list: readonly SourceChain[]): SourceChain[] =>
  list.map((c) => ({ ...c, origin: { ...c.origin }, via: [...c.via], state: 'allocated' as const }));

/** PURE. The PO numbers among a line's chains: the "Source PO" text of a line. */
export function chainPos(list: readonly SourceChain[] | undefined): string[] {
  const pos = new Set<string>();
  for (const c of list ?? []) if (c.origin.kind === 'PO' && c.origin.docNo) pos.add(c.origin.docNo);
  return [...pos].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/**
 * Where each delivery-order line's goods come from: the ONE answer every DO
 * screen shows (owner rule 2026-12-09).
 *   1. The DO stocked out: the lots its OUT consumed (state shipped).
 *   2. Not stocked out yet: what it WOULD take = its SO line's source, i.e. the
 *      goods its SO line's DOs already took, else the SO line's allocated batch,
 *      else the MRP READY projection (state allocated).
 * The PO an SO line was bought for is never a source on its own.
 * `loadMrp` runs only when step 2 reaches the READY projection.
 */
export async function resolveDoSourceChains(
  sb: any,
  companyId: number | null,
  lines: readonly ChainDoLine[],
  loadMrp: (() => Promise<MrpResult>) | null,
): Promise<Map<string, SourceChain[]>> {
  if (companyId == null || lines.length === 0) return new Map();
  const own = await resolveDoLineSourceChains(sb, companyId, lines.map((l) => ({ ...l, so_item_id: null })));
  const out = new Map<string, SourceChain[]>();
  for (const [k, v] of own) if (v.some((c) => c.state === 'shipped')) out.set(k, v);
  const pending = lines.filter((l) => !out.has(l.id) && l.so_item_id);
  if (pending.length === 0) return out;

  try {
    const soIds = [...new Set(pending.map((l) => l.so_item_id as string))];
    type SoRow = { id: string; allocated_batch_no: string | null; qty: number | null; item_group: string | null; stock_status: string | null };
    const soRead = await chunkIn<SoRow>(soIds, (part, from, to) => scopeToCompanyId(sb.from('mfg_sales_order_items')
      .select('id, allocated_batch_no, qty, item_group, stock_status'), companyId).in('id', part).order('id').range(from, to));
    if (soRead.error) throw new Error(`mfg_sales_order_items: ${soRead.error.message}`);
    const soRows = soRead.data;
    const soChains = await resolveSoLineSourceChains(sb, companyId, soRows.map((r) => ({ id: r.id, allocated_batch_no: r.allocated_batch_no, qty: r.qty })));

    const needReady = soRows.filter((r) => (soChains.get(r.id) ?? []).length === 0);
    let ready = new Map<string, ReadySourceChip[]>();
    if (needReady.length > 0 && loadMrp) {
      try {
        ready = await soLineReadySourcePos(sb, companyId, await loadMrp(), needReady);
      } catch (e) {
        // eslint-disable-next-line no-console -- a failed MRP run leaves the line without a would-take source; the log is the only trace
        console.error('[do-line-source] READY projection unavailable:', e instanceof Error ? e.message : String(e));
      }
    }
    for (const l of pending) {
      const so = l.so_item_id as string;
      const fromSo = soChains.get(so) ?? [];
      const list = fromSo.length > 0 ? asAllocated(fromSo) : (ready.get(so) ?? []).map(readyChipToChain);
      if (list.length > 0) out.set(l.id, list);
    }
  } catch (e) {
    // eslint-disable-next-line no-console -- a failed read leaves the line without a would-take source; the log is the only trace
    console.error('[do-line-source] would-take source unreadable:', e instanceof Error ? e.message : String(e));
  }
  return out;
}
