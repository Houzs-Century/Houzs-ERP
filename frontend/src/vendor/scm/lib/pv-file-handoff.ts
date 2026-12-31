
import { holdUnsavedWork } from '../../../lib/unsavedWork';
import type { PvFilePayload } from './payment-voucher-queries';

let stash: PvFilePayload[] = [];

let release: (() => void) | null = null;

/** Stashed files are unsaved work until the next screen says its form holds them. */
export const pvFilesTakenOver = (): void => { release?.(); release = null; };

export const stashPvFiles = (files: PvFilePayload[]): void => {
  pvFilesTakenOver();
  stash = files;
  if (files.length > 0) release = holdUnsavedWork();
};

export const takePvFiles = (): PvFilePayload[] => {
  const taken = stash;
  stash = [];
  return taken;
};

/** Upload taken pages onto the document that now exists, in order, stopping at
    the first refusal. Never throws: the document is already saved, so the
    caller only reports what still needs adding by hand. */
export async function attachTakenFiles(
  files: PvFilePayload[],
  upload: (file: PvFilePayload) => Promise<unknown>,
): Promise<{ attached: number; failed: number; error: string | null }> {
  let attached = 0;
  for (const f of files) {
    try { await upload(f); attached += 1; } catch (e) {
      return { attached, failed: files.length - attached, error: e instanceof Error ? e.message : 'The file could not be uploaded.' };
    }
  }
  return { attached, failed: 0, error: null };
}
