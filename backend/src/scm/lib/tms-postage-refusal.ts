import type { SoAddress } from './tms-postage-address';
import type { DraftHolding } from './tms-postage-taken';

/** A refusal in the contract's error shape. Nothing was written. */
export type PostageDraftRefusal = {
  ok: false;
  status: 400 | 404 | 409 | 500 | 503;
  body: { error: string; message: string; parcelIndex?: number; soItemId?: string; addresses?: SoAddress[]; drafts?: DraftHolding[] };
};

/** Builds a refusal. */
export const refuse = (status: PostageDraftRefusal['status'], error: string, message: string, more: Omit<PostageDraftRefusal['body'], 'error' | 'message'> = {}): PostageDraftRefusal =>
  ({ ok: false, status, body: { error, message, ...more } });

/** The refusal for a read that failed. */
export const unread = (what: string) => refuse(500, 'load_failed', `Could not read ${what}`);
