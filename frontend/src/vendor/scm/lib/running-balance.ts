import type { InventoryBalance, InventoryMovement } from './inventory-queries';

type Movement = Pick<InventoryMovement, 'movement_type' | 'qty' | 'created_at'>;
type Balance = Pick<InventoryBalance, 'item_code' | 'warehouse_id' | 'qty' | 'last_movement_at'>;

/** What a movement adds to the stock; negative when stock goes out. */
export const signedQty = (m: Pick<Movement, 'movement_type' | 'qty'>): number => (m.movement_type === 'OUT' ? -m.qty : m.qty);

/**
 * Stock on hand right after the newest listed movement. The balances and the movements load
 * separately, so movements newer than the balances are added; null when that cannot be told.
 */
function stockAfterNewest(newestFirst: readonly Movement[], balances: readonly Balance[]): number | null {
  const asOf = balances.reduce((latest, b) => (b.last_movement_at && b.last_movement_at > latest ? b.last_movement_at : latest), '');
  if (newestFirst.length > 0 && asOf > newestFirst[0].created_at) return null;
  const onHand = balances.reduce((sum, b) => sum + b.qty, 0);
  return newestFirst.filter((m) => m.created_at > asOf).reduce((sum, m) => sum + signedQty(m), onHand);
}

/**
 * Adds the stock left after each movement of one SKU, in one warehouse or in all. It counts back
 * from the stock on hand: the list holds only the newest movements, so it cannot start from 0.
 */
export function withRunningBalance<T extends Movement>(
  newestFirst: readonly T[],
  balances: readonly Balance[] | undefined,
  itemCode: string,
  warehouseId: string | null,
): Array<T & { runningBalance: number | null }> {
  const own = balances?.filter((b) => b.item_code === itemCode && (warehouseId === null || b.warehouse_id === warehouseId));
  let balance = own ? stockAfterNewest(newestFirst, own) : null;
  return newestFirst.map((m) => {
    const row = { ...m, runningBalance: balance };
    if (balance !== null) balance -= signedQty(m);
    return row;
  });
}
