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

/* Owner ruling B2 (2026-12-01): ONE dead-stock definition, Procurement
 * Overview's. The reservations feed's is_dead_stock reads the same function. */
describe('dead stock = what no open order takes, whatever its location', () => {
  const row = (id: string, kind: LocationKind, qty: number) => ({ id, itemCode: 'X', variantKey: '', kind, qty });
  it('orders take the warehouse first; display stock beyond them is dead', () => {
    const rows = [row('disp', 'display', 2), row('wh', 'warehouse', 3)];
    const out = fillStockAgainstDemand(rows, new Map([['X|', { scheduled: 3, unscheduled: 1 }]]), () => null);
    expect(out.get(rows[1]!)).toEqual({ needed: 3, buffer: 0, dead: 0 });
    expect(out.get(rows[0]!)).toEqual({ needed: 0, buffer: 1, dead: 1 });
  });
  it('a service-warehouse lot nobody orders is dead too (B2 supersedes the 2026-10-15 exclusion)', () => {
    const rows = [row('svc', 'service', 1)];
    expect(fillStockAgainstDemand(rows, new Map(), () => null).get(rows[0]!)?.dead).toBe(1);
  });
  it('the reservations feed reads the shared rule, not a second one', () => {
    expect(inventoryRoute).toMatch(/fillStockAgainstDemand\(rows, od\.demand/);
    expect(inventoryRoute).toMatch(/is_dead_stock: \(deadByLotId\.get\(l\.id\) \?\? 0\) > 0/);
  });
});
