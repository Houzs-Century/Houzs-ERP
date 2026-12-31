import { useConfirm } from '../../vendor/scm/components/ConfirmDialog';
import { fmtQty } from '@2990s/shared';

type Moved = { itemCode: string; movedQty: number; docs: string[] };

/** One sentence per item whose stock changed after it was counted, or null when the count was refused for another reason. */
export const movedSinceCountOf = (err: unknown): string[] | null => {
  try {
    const b = JSON.parse((err as { body?: string }).body ?? '') as { error?: string; moved?: Moved[] };
    if (b.error !== 'stock_moved_since_count' || !b.moved?.length) return null;
    const shown = b.moved.slice(0, 10).map((m) => `${m.itemCode}: ${fmtQty(Math.abs(m.movedQty))} ${m.movedQty < 0 ? 'went out' : 'came in'} after the count${m.docs.length ? ` (${m.docs.slice(0, 3).join(', ')})` : ''}`);
    return b.moved.length > 10 ? [...shown, `and ${b.moved.length - 10} more`] : shown;
  } catch {
    return null;
  }
};

/** Asks whether the counted figure is still right when stock moved after the count: true, false, or null when that is not
 *  why the post was refused. */
export function useAskMovedCount(): (err: unknown) => Promise<boolean | null> {
  const askConfirm = useConfirm();
  return async (err) => {
    const moved = movedSinceCountOf(err);
    if (!moved) return null;
    return askConfirm({
      title: 'Stock moved after it was counted',
      body: `${moved.join('\n')}\n\nIf these goods had already left or arrived when they were counted, the counted figure is still right. If not, cancel and have them counted again.`,
      confirmLabel: 'Counted figure is right',
      cancelLabel: 'Count again',
    });
  };
}
