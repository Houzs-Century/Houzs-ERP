import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { customerMessaged } from './contacted-orders';
import { resolveDeliveryScope } from './deliveryScope';
import { DONE_POSTAGE } from './message-status-values';
import { runScmPgCommand, type pgTransactionSupabase } from './pg-supabase-transaction';
import { NOT_WRITTEN } from './postage-convert';
import { postageLocks, type LockedHead, type PostageLock } from './postage-locks';
import { parcelAddressText } from './postage-parcel-address';
import { recordSoAudit, type FieldChange } from './so-audit';
import { advanceSoGeneration } from './so-generation';
import { scheduleStockAllocationAfterCommand } from './stock-allocation-job';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
/** An SO staff want to release, with the version of it they were looking at. */
export type ToRelease = { soNumber: string; version: number };
export type ReleaseAnswer = { ok: true; done: string[]; refused: Array<{ soNumber: string; message: string }> };

const NOT_LOCKED = 'has no stock locked for postage any more. Refresh the page.';
const CHANGED = 'was changed after this list was loaded. Refresh the page and check it again.';

/**
 * PURE. The message status after a release. "Done Postage" holds the stock, so it goes. An earlier status that holds stock
 * goes too, or the release would free nothing, but not while a lorry delivery of the SO still uses it.
 */
export function statusAfterRelease(companyId: number, status: string | null, withLorry: boolean): string | null {
  if (status === DONE_POSTAGE) return null;
  return withLorry || !customerMessaged(companyId, status, true) ? status : null;
}

function patchOf(companyId: number, head: LockedHead, lock: PostageLock): { patch: Record<string, unknown>; changes: FieldChange[] } {
  const status = statusAfterRelease(companyId, head.delivery_message_status, lock.withLorry);
  const moved: Array<[string, string, unknown, unknown]> = [
    ['delivery_message_status', 'deliveryMessageStatus', head.delivery_message_status, status],
    ['postage_converted_at', 'postageConvertedAt', head.postage_converted_at, null],
  ];
  const changed = moved.filter(([, , from, to]) => (from ?? null) !== (to ?? null));
  return {
    patch: { ...Object.fromEntries(changed.map(([col, , , to]) => [col, to])), ...(head.postage_address ? { postage_address: null } : {}) },
    changes: [
      ...changed.map(([, field, from, to]) => ({ field, from, to })),
      ...(head.postage_address ? [{ field: 'postageAddress', from: parcelAddressText(head.postage_address), to: null }] : []),
    ],
  };
}

/**
 * Takes the "address confirmed" mark off a released SO, and says so in its history. A customer's reply can turn the mark into
 * TO_UPDATE without a new SO version (markOnly in postage-address-reply.ts), so only a mark that is still CONFIRMED goes.
 */
export async function clearConfirmedAddress(tx: Pick<ReturnType<typeof pgTransactionSupabase>, 'from'>, companyId: number, head: LockedHead): Promise<FieldChange[]> {
  if (head.postage_address_status !== 'CONFIRMED') return [];
  const { data, error } = await tx.from('mfg_sales_orders').update({ postage_address_status: null })
    .eq('company_id', companyId).eq('doc_no', head.doc_no).eq('postage_address_status', 'CONFIRMED').select('doc_no');
  if (error) throw new Error(`${head.doc_no}: the address mark was not cleared: ${error.message}`);
  return (data as unknown[]).length === 0 ? [] : [{ field: 'postageAddressStatus', from: 'CONFIRMED', to: null }];
}

/**
 * Purchasing gives back the stock of these SOs: the postage lock comes off, and the SO is in Postage Planning as one not
 * asked yet. It then queues by its delivery date like any other SO, so one dated later does not get the goods (owner
 * 2026-12-30). Who and when is saved in the SO history together with the change, or nothing is saved.
 */
export async function releasePostageStock(c: Ctx, companyId: number, wanted: readonly ToRelease[], salespeople: string[] | null): Promise<Response> {
  const scope = await resolveDeliveryScope(c.get('supabase'), c.get('houzsUser'));
  const read = scope.mode === 'all' ? await postageLocks(c, companyId, salespeople, wanted.map((w) => w.soNumber)) : { ok: true as const, locks: [] };
  if (!read.ok) return c.json({ error: 'load_failed', message: `Could not read ${read.what}. Please try again.` }, 500);
  const locked = new Map(read.locks.map((l) => [l.lock.soNumber, l]));
  const user = c.get('user') as { id?: string; user_metadata?: { name?: string } } | null;

  return runScmPgCommand(c, async (tx) => {
    const done: string[] = [];
    const refused: ReleaseAnswer['refused'] = [];
    const refuse = (soNumber: string, why: string) => { refused.push({ soNumber, message: `${soNumber} ${why}` }); };
    for (const { soNumber, version } of [...wanted].sort((a, b) => a.soNumber.localeCompare(b.soNumber))) {
      const found = locked.get(soNumber);
      if (!found) { refuse(soNumber, NOT_LOCKED); continue; }
      if (found.lock.version !== version) { refuse(soNumber, CHANGED); continue; }
      const { patch, changes } = patchOf(companyId, found.head, found.lock);
      const saved = await advanceSoGeneration(tx, soNumber, patch, { version });
      if (!saved.applied) { refuse(soNumber, saved.reason === 'conflict' ? CHANGED : NOT_WRITTEN[saved.reason]); continue; }
      const cleared = await clearConfirmedAddress(tx, companyId, found.head);
      await recordSoAudit(tx as unknown as Parameters<typeof recordSoAudit>[0], {
        docNo: soNumber, action: 'UPDATE_DETAILS', actorId: user?.id ?? null, actorName: user?.user_metadata?.name ?? null,
        fieldChanges: [...changes, ...cleared], statusSnapshot: found.head.status, source: 'delivery-planning',
        note: `Postage stock released${found.lock.lockedDays === null ? '' : ` after ${found.lock.lockedDays} day${found.lock.lockedDays === 1 ? '' : 's'}`}`,
      });
      done.push(soNumber);
    }
    if (done.length > 0) await scheduleStockAllocationAfterCommand(c, tx, 'postage-release');
    return c.json({ done, refused });
  });
}
