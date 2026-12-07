import type { FlowEdge, FlowStockPath, FlowStockStep, FlowStockStepType } from './flow-queries';

export type StockStepView = FlowStockStep & { title: string; route: string | null; page: string | null; mobileModule: string | null };
export type StockPathRow = { key: string; itemCode: string; qty: number; doLabel: string; steps: StockStepView[] };

const STEP_META: Record<FlowStockStepType, { title: string; route: ((id: string) => string) | null; page: string | null; mobileModule: string | null }> = {
  po: { title: 'PO', route: (id) => `/scm/purchase-orders/${id}`, page: 'scm.procurement.po', mobileModule: 'mfg-purchase-orders' },
  grn: { title: 'GRN', route: (id) => `/scm/grns/${id}`, page: 'scm.procurement.grn', mobileModule: 'grns' },
  pco: { title: 'PC Order', route: (id) => `/scm/purchase-consignment-orders/${id}`, page: 'scm.consignment.po_orders', mobileModule: 'purchase-consignment-orders' },
  pcr: { title: 'PC Receive', route: (id) => `/scm/purchase-consignment-receives/${id}`, page: 'scm.consignment.po_receives', mobileModule: 'purchase-consignment-receives' },
  sa: { title: 'Stock Adjustment', route: (id) => `/scm/stock-adjustments/${id}`, page: 'scm.warehouse.adjustments', mobileModule: 'stock-adjustments' },
  st: { title: 'Stock Transfer', route: (id) => `/scm/stock-transfers/${id}`, page: 'scm.warehouse.transfers', mobileModule: 'stock-transfers' },
  other: { title: 'Source', route: null, page: null, mobileModule: null },
  none: { title: 'No source', route: null, page: null, mobileModule: null },
};

/** PURE. The rows a Relationship Map shows under "Stock path": one per DO item and source, only for `doId` when given. A step without an id is shown, never linked. */
export function stockPathRows(paths: readonly FlowStockPath[] | undefined, doId: string | null): StockPathRow[] {
  return (paths ?? [])
    .filter((p) => doId == null || p.doId === doId)
    .map((p, i) => ({
      key: `${p.doId}|${p.itemCode}|${i}`,
      itemCode: p.itemCode,
      qty: p.qty,
      doLabel: p.doLabel,
      steps: p.steps.map((s) => {
        const m = STEP_META[s.type] ?? STEP_META.other;
        return { ...s, title: m.title, route: s.id && m.route ? m.route(s.id) : null, page: s.id ? m.page : null, mobileModule: s.id ? m.mobileModule : null };
      }),
    }));
}

/** PURE. True when a PO on the map was raised for the order (a provenance edge), not only the source of units drawn from stock. */
export const hasProvenancePo = (data: { edges?: FlowEdge[] } | undefined): boolean =>
  (data?.edges ?? []).some((e) => e.to.startsWith('po:') && (e.linkage === 'provenance' || (e.linkage == null && e.kind === 'value')));
