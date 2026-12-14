/* Columns of mfg_sales_order_items that no part of the allocation sweep reads
   (so-stock-allocation.ts selects :349-356, :444-452, :609-617 and
   release-so-po-allocations.ts:60 only take id, doc_no, item_code, item_group,
   variants, qty, warehouse_id, stock_status, stock_qty_ready, line_delivery_date,
   line_delivery_date_overridden, allocated_batch_no, cancelled). A line edit that
   changes only these leaves the sweep input, and so its output, unchanged. */
const SWEEP_INERT_LINE_KEYS: ReadonlySet<string> = new Set([
  'unit_price_sen', 'discount_sen', 'unit_cost_sen', 'total_sen', 'total_inc_sen', 'balance_sen',
  'line_cost_sen', 'line_margin_sen', 'cost_pct_bp', 'cost_day',
  'divan_price_sen', 'leg_price_sen', 'special_order_price_sen', 'custom_specials',
  'description', 'description2', 'uom', 'remark',
]);

/* An empty list or any key outside the inert set sweeps. */
export function updateAffectsAllocation(changedKeys: readonly string[]): boolean {
  return changedKeys.length === 0 || changedKeys.some((k) => !SWEEP_INERT_LINE_KEYS.has(k));
}

const norm = (v: unknown): string => (typeof v === 'object' && v !== null ? JSON.stringify(v) : v == null ? '' : String(v));

export function changedSoLineKeys(prev: Record<string, unknown>, updates: Record<string, unknown>): string[] {
  return Object.keys(updates).filter((k) => norm(prev[k]) !== norm(updates[k]));
}
