import { createElement } from 'react';
import { PostageHeldNotice } from '../components/PostageHeldNotice';
import { serviceNotify } from './dialog-service';
import { POSTAGE_HELD_TOLD, type PostageHeld } from './postage-held';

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

/** Runs a save of several lines and tells everything it found set aside for postage in one
 *  dialog, after the last line (owner 2026-12-24). `save` must settle every line it sends;
 *  `noteFor` adds a sentence from what it answered. */
export async function tellPostageHeldOnce<T>(save: () => Promise<T>, noteFor: (saved: T) => string | null): Promise<T> {
  if (collected) return save();
  const held: PostageHeld[] = [];
  collected = held;
  let note: string | null = null;
  try {
    const saved = await save();
    note = noteFor(saved);
    return saved;
  } finally {
    collected = null;
    const each = [...new Map(held.map((h) => [keyOf(h), h])).values()];
    if (each.length > 0) await show(each.length === 1 ? "Can't save this change" : "Can't save these changes", each, note);
  }
}

/** Waits for the line writes of one delivery order. False when goods set aside for postage are
 *  the only reason a line did not save (the dialog has said so); any other failure is thrown. */
export async function settleDoLineWrites(writes: readonly Promise<unknown>[]): Promise<boolean> {
  const settled = await tellPostageHeldOnce(
    () => Promise.allSettled(writes),
    (all) => all.some((r) => r.status === 'fulfilled') ? 'Your other line changes are saved. Refresh this page before you save again.' : null,
  );
  const refused = settled.flatMap((r) => r.status === 'rejected' ? [r.reason as unknown] : []);
  const other = refused.find((e) => !isPostageHeldTold(e));
  if (other !== undefined) throw other;
  return refused.length === 0;
}
