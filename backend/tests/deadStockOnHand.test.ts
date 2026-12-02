/* Owner report 2026-10-15 (2990s): dead stock is ON-HAND selling stock only.
 * KABBIN-2A(LHF) read "Dead 1" with 0 on hand because 5 incoming PO units beat
 * 4 scheduled SO units; XAMMAR-2A(RHF) showed a dead-stock banner for a free lot
 * sitting at KL SERVICE (away at the supplier). */
import { describe, it, expect } from 'vitest';
import { deadStockQty } from '../src/scm/lib/non-selling-warehouse';
import { fillStockAgainstDemand, type LocationKind } from '../src/scm/lib/procurement-period';
import inventoryRoute from '../src/scm/routes/inventory.ts?raw';

describe('dead stock = on-hand selling stock nobody claims', () => {
  it('0 on hand + incoming above demand is NOT dead (KABBIN-2A(LHF))', () => {
    // incoming is not a parameter at all: only on-hand can be dead
    expect(deadStockQty(0, 4, 0)).toBe(0);
  });
  it('on-hand above demand is dead, minus owned units in non-selling warehouses', () => {
    expect(deadStockQty(3, 1, 0)).toBe(2);
    expect(deadStockQty(3, 1, 2)).toBe(0);
  });
  it('the balances list goes through the rule', () => {
    expect(inventoryRoute).toMatch(/sellable_surplus_qty: deadStockQty\(lotOwned, /);
  });
});

/* Owner rule 2026-12-02 ("dead stock = goods no live order can or does use"):
 * ONE dead-stock definition, Procurement Overview's. The reservations feed's
 * is_dead_stock reads the same function. */
describe('dead stock = what no open line could take, by the allocator rules', () => {
  const row = (id: string, warehouseId: string, kind: LocationKind, qty: number) => ({ id, warehouseId, itemCode: 'X', variantKey: '', kind, qty });
  const want = (warehouseId: string, qty: number, dated: boolean) => ({ warehouseId, itemCode: 'X', variantKey: '', qty, dated, match: 'exact' as const, tier: 'open' as const });
  it('a line takes its own warehouse only; a display lot no line can draw is dead', () => {
    const rows = [row('disp', 'DSP', 'display', 2), row('wh', 'WH', 'warehouse', 3)];
    const out = fillStockAgainstDemand(rows, [want('WH', 3, true), want('WH', 1, false)], () => null);
    expect(out.get(rows[1]!)).toEqual({ needed: 3, buffer: 0, dead: 0 });
    expect(out.get(rows[0]!)).toEqual({ needed: 0, buffer: 0, dead: 2 });
  });
  it('a service-warehouse lot nobody orders is dead too', () => {
    const rows = [row('svc', 'SVC', 'service', 1)];
    expect(fillStockAgainstDemand(rows, [], () => null).get(rows[0]!)?.dead).toBe(1);
  });
  it('the reservations feed reads the shared rule, not a second one', () => {
    expect(inventoryRoute).toMatch(/fillStockAgainstDemand\(rows, od\.demand/);
    expect(inventoryRoute).toMatch(/loadOpenDemand\(sb, activeCompanyId\(c\)/);
    expect(inventoryRoute).toMatch(/is_dead_stock: \(deadByLotId\.get\(l\.id\) \?\? 0\) > 0/);
  });
});
