const SWEEP_INERT_LINE_KEYS: ReadonlySet<string> = new Set([
  'unit_price_sen', 'discount_sen', 'unit_cost_sen', 'total_sen', 'total_inc_sen', 'balance_sen',
  'line_cost_sen', 'line_margin_sen', 'cost_pct_bp', 'cost_day',
  'divan_price_sen', 'leg_price_sen', 'special_order_price_sen', 'custom_specials',
  'description', 'description2', 'uom', 'remark',
]);

export function updateAffectsAllocation(changedKeys: readonly string[]): boolean {
  return changedKeys.length === 0 || changedKeys.some((k) => !SWEEP_INERT_LINE_KEYS.has(k));
}

const norm = (v: unknown): string => (typeof v === 'object' && v !== null ? JSON.stringify(v) : v == null ? '' : String(v));

export function changedSoLineKeys(prev: Record<string, unknown>, updates: Record<string, unknown>): string[] {
  return Object.keys(updates).filter((k) => norm(prev[k]) !== norm(updates[k]));
}
