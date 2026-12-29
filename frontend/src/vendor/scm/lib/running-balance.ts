import type { InventoryBalance, InventoryMovement } from './inventory-queries';

type Movement = Pick<InventoryMovement, 'movement_type' | 'qty'>;

/** What a movement adds to the stock; negative when stock goes out. */
export const signedQty = (m: Movement): number => (m.movement_type === 'OUT' ? -m.qty : m.qty);

/** Stock on hand of one SKU, in one warehouse or in all; null until the balances are loaded. */
export function onHandOf(
  balances: readonly Pick<InventoryBalance, 'item_code' | 'warehouse_id' | 'qty'>[] | undefined,
  itemCode: string,
  warehouseId: string | null,
): number | null {
  if (!balances) return null;
  return balances
    .filter((b) => b.item_code === itemCode && (warehouseId === null || b.warehouse_id === warehouseId))
    .reduce((sum, b) => sum + b.qty, 0);
}

/** Counts back from the stock on hand: the list holds only the newest movements, so it cannot start from 0. */
export function withRunningBalance<T extends Movement>(
  newestFirst: readonly T[],
  onHand: number | null,
): Array<T & { runningBalance: number | null }> {
  let balance = onHand;
  return newestFirst.map((m) => {
    const row = { ...m, runningBalance: balance };
    if (balance !== null) balance -= signedQty(m);
    return row;
  });
}
