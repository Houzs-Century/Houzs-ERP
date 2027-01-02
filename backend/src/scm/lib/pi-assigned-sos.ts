
/* eslint-disable @typescript-eslint/no-explicit-any -- the untyped supabase-js client and Hono context this tree passes around */
import { readAllIn } from './paginate-all';
import { scopeToCompany } from '../lib/companyScope';
import {
  resolvePoSoCoveragePerSkuForPos, resolveDeliveredByCodeForPos, summarizeOrigins,
  type DeliveredDo,
} from '../routes/po-so-coverage';
import type { ListMrp } from './list-mrp-source';
import { startPoPageReads } from './po-page-reads';

/* Collapsed "Assigned SO" column (owner 2026-07-31): a PI inherits its parent
   PO's Assigned SO(s). Resolve the parent PO through the SAME chain the per-line
   drill-down uses (pi.grn_id → grns.purchase_order_id → PO), so the list row and
   its expansion never disagree, then batch the coverage for the whole page in
   ONE pass (computeMrp runs once). Fail-soft: on any error the rows still return,
   just without the column populated. `listMrp`: the deferred list endpoint's
   snapshot run (lib/list-mrp-source.ts); null = the live shared run. */
export async function attachPiAssignedSos(
  sb: any,
  c: any,
  rows: Array<{ id: string; grn_id?: string | null } & Record<string, unknown>>,
  listMrp: Promise<ListMrp> | null,
): Promise<Array<Record<string, unknown>>> {
  try {
    const grnIds = [...new Set(rows.map((r) => r.grn_id).filter((x): x is string => !!x))];
    const poByGrn = new Map<string, string>();
    for (let k = 0; k < grnIds.length; k += 300) {
      const chunk = grnIds.slice(k, k + 300);
      if (chunk.length === 0) continue;
      const { data: grnRows, error: grnErr } = await scopeToCompany(
        sb.from('grns').select('id, purchase_order_id'), c,
      ).in('id', chunk);
      if (grnErr) {
        /* eslint-disable-next-line no-console */
        console.error('[pi-assigned-sos] GRN parent read failed — Assigned SO column will be short:', grnErr.message);
      }
      for (const g of (grnRows ?? []) as Array<{ id: string; purchase_order_id: string | null }>) {
        if (g.purchase_order_id) poByGrn.set(g.id, g.purchase_order_id);
      }
    }
    const poIds = [...poByGrn.values()];
    const piIds = rows.map((r) => r.id).filter(Boolean);
    const codesByPi = new Map<string, Set<string>>();
    for (let k = 0; k < piIds.length; k += 300) {
      const chunk = piIds.slice(k, k + 300);
      if (chunk.length === 0) continue;
      const { data: piLines, error: lineErr } = await readAllIn(chunk, (batch, from, to) => sb.from('purchase_invoice_items')
        .select('purchase_invoice_id, item_code')
        .in('purchase_invoice_id', batch).order('id').range(from, to));
      if (lineErr) {
        /* eslint-disable-next-line no-console */
        console.error('[pi-assigned-sos] PI line-code read failed — Assigned SO column will be short:', lineErr.message);
      }
      for (const l of (piLines ?? []) as Array<{ purchase_invoice_id: string; item_code: string | null }>) {
        const code = (l.item_code ?? '').trim();
        if (!code) continue;
        const set = codesByPi.get(l.purchase_invoice_id) ?? new Set<string>();
        set.add(code);
        codesByPi.set(l.purchase_invoice_id, set);
      }
    }
    /* "Delivered" column (owner 2026-07-31): the DO(s) that shipped the goods,
       per CODE via the SAME pi → grn → PO chain, filtered to the PI's codes. */
    const reads = startPoPageReads(sb, c, poIds);
    const [originsByPo, deliveredByPoCode] = await Promise.all([
      resolvePoSoCoveragePerSkuForPos(sb, c, poIds, listMrp, reads),
      resolveDeliveredByCodeForPos(sb, c, poIds, reads),
    ]);
    return rows.map((r) => {
      const poId = r.grn_id ? poByGrn.get(r.grn_id) : undefined;
      const piCodes = codesByPi.get(r.id) ?? new Set<string>();
      const origins = (poId ? originsByPo.get(poId) ?? [] : [])
        .filter((o) => piCodes.has(o.itemCode));
      const summary = summarizeOrigins(origins);
      const doAgg = new Map<string, DeliveredDo>();
      if (poId) {
        const byCode = deliveredByPoCode.get(poId);
        if (byCode) {
          for (const code of piCodes) {
            for (const d of byCode.get(code) ?? []) {
              const prev = doAgg.get(d.doNo);
              if (prev) prev.qty += d.qty;
              else doAgg.set(d.doNo, { ...d });
            }
          }
        }
      }
      return {
        ...r,
        assigned_sos: summary.assignedSos,
        assigned_so_linked: summary.sourceLinked,
        assigned_so_provenance: summary.provenanceSos,
        delivered_dos: [...doAgg.values()].sort((a, b) => a.doNo.localeCompare(b.doNo, undefined, { numeric: true })),
      };
    });
  } catch {
    return rows.map((r) => ({ ...r, assigned_sos: [], assigned_so_linked: false, assigned_so_provenance: [], delivered_dos: [] }));
  }
}

export const PI_LIST_MRP_ENRICHMENT_KEYS = [
  'assigned_sos',
  'assigned_so_linked',
  'assigned_so_provenance',
  'delivered_dos',
] as const;

/** Project just the MRP-derived enrichment fields out of an attachPiAssignedSos
    row, for the deferred-enrichment endpoint's per-PI payload. */
export function pickPiListMrpEnrichment(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of PI_LIST_MRP_ENRICHMENT_KEYS) out[k] = row[k];
  return out;
}
