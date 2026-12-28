import { createElement } from 'react';
import { PostageHeldNotice } from '../components/PostageHeldNotice';
import { serviceNotify } from './dialog-service';
import { parsePostageHeld, postageHeldTitle, POSTAGE_HELD_TOLD, type PostageHeld } from './postage-held';

let collected: PostageHeld[] | null = null;

const keyOf = (h: PostageHeld): string => JSON.stringify([h.companyId, h.item, h.waitingDos.map((d) => d.id)]);

const show = (title: string, held: PostageHeld[], note: string | null): Promise<void> =>
  serviceNotify({ title, body: createElement(PostageHeldNotice, { held, note }), tone: 'error' });

/** True for a refusal its dialog has told already, so a screen need not say it again. */
export const isPostageHeldTold = (e: unknown): boolean => (e as { message?: unknown } | null)?.message === POSTAGE_HELD_TOLD;

/** Shows one refusal, or keeps it for the end of the save that runs in `tellPostageHeldOnce`. */
export async function tellPostageHeld(title: string, held: PostageHeld): Promise<void> {
  if (collected) { collected.push(held); return; }
  await show(title, [held], null);
}

/** Tells the refusal in this answer's body; false when it is not about goods set aside for postage. */
export async function tellIfPostageHeld(method: string, path: string, body: string): Promise<boolean> {
  const held = parsePostageHeld(body);
  if (held) await tellPostageHeld(postageHeldTitle(method, path), held);
  return held !== null;
}

/** Runs a save of several lines and tells everything it found set aside for postage in one
 *  dialog, after the last line (owner 2026-12-24). `save` must settle every line it sends;
 *  `note` is a last sentence for the dialog. */
export async function tellPostageHeldOnce<T>(save: () => Promise<T>, note: string | null): Promise<T> {
  if (collected) return save();
  const held: PostageHeld[] = [];
  collected = held;
  try {
    return await save();
  } finally {
    collected = null;
    const each = [...new Map(held.map((h) => [keyOf(h), h])).values()];
    if (each.length > 0) await show(each.length === 1 ? "Can't save this change" : "Can't save these changes", each, note);
  }
}

/** Last sentence of the dialog on DO edit, which loads the DO again after OK (owner 2026-12-24). */
export const POSTAGE_HELD_RELOADS_DO = 'After you press OK, this page shows the latest saved delivery order. Enter any missing changes again.';

/** Last sentence of the dialog on the phone SO edit, which goes back to the SO after OK (owner 2026-12-24). */
export const POSTAGE_HELD_BACK_TO_SO = 'After you press OK, you go back to the latest saved sales order. Enter any missing changes again.';

/** Waits for the line writes of one delivery order. When goods set aside for postage stopped a
 *  line, `reload` runs after the dialog, so a line that did save is not sent again. False when
 *  that was the only reason a line did not save; any other failure is thrown. */
export async function settleDoLineWrites(writes: readonly Promise<unknown>[], reload: () => void): Promise<boolean> {
  const settled = await tellPostageHeldOnce(() => Promise.allSettled(writes), POSTAGE_HELD_RELOADS_DO);
  const refused = settled.flatMap((r) => r.status === 'rejected' ? [r.reason as unknown] : []);
  if (refused.some(isPostageHeldTold)) reload();
  const other = refused.find((e) => !isPostageHeldTold(e));
  if (other !== undefined) throw other;
  return refused.length === 0;
}
