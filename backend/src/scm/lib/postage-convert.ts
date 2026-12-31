import type { Context } from 'hono';
import { getSql, resolveDatabaseUrl } from '../../db/pg';
import type { Env, Variables } from '../env';
import { soProcessingLocked } from '../routes/mfg-sales-orders';
import { activeCompanyId, scopeToCompanyId } from './companyScope';
import { mapBounded } from './concurrency';
import { resolveDeliveryScope } from './deliveryScope';
import { chunkIn } from './paginate-all';
import { addressLocks } from './postage-address-locks';
import { asHouzs, docsInPostagePlanning } from './postage-planning-rows';
import { addressToUpdate } from './postage-converted';
import { REPLY_AT_COLUMN, type PostageAddressStatus } from './postage-customer-reply';
import { parcelAddressText, parcelLineTooLong, withParcelAddress, type ParcelAddress, type TypedAddress } from './postage-parcel-address';
import { problemOf, readPostageSos, type PostageSo, type ReadyLine } from './postage-ready-sos';
import { deriveCountryFromState } from './sales-doc-derive';
import { applySoScope } from './salesScope';
import { recordSoAudit } from './so-audit';
import { advanceSoGeneration } from './so-generation';
import { deferAllocationRecompute } from './stock-allocation-job';
import { soAddressOf, type SoAddress } from './tms-postage-address';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type Unread = { ok: false; what: string };

/** One SO in the Convert to postage panel. `refusal`: it cannot be converted. `problem`: what to correct first. `addressLocked`: why the address cannot be changed.
 *  `parcelOnly`: the SO has a DO or an invoice, so a corrected address is kept for the parcel and the SO does not change (owner 2026-12-28).
 *  `byAmendment`: an address change is an SO amendment, as on the SO form. `foldedLines`: lines 3 and 4 of the SO are shown inside line 2. */
export type ConvertCheck = SoAddress & {
  version: number;
  items: Array<Pick<ReadyLine, 'itemCode' | 'description' | 'qty'>>;
  refusal: string | null;
  problem: string | null;
  addressLocked: string | null;
  parcelOnly: boolean;
  byAmendment: boolean;
  foldedLines: boolean;
};
export type ConvertAnswer = { ok: true; done: string[]; refused: Array<{ soNumber: string; message: string }> };

const CALLS_AT_ONCE = 6;
const CONFLICT_RETRIES = 2;
export const OTHER_COMPANY = 'Switch to Houzs Century to change the address.';
const NOT_HERE = 'is not in Postage Planning any more, or it is an SO of a salesperson you cannot see. Close this panel and refresh the page.';
export const NOT_PARCEL_ONLY = 'has no DO or invoice any more, so its address is corrected on the SO. Close this panel and open it again.';
export const NOT_WRITTEN = {
  not_found: 'was not found.',
  lease: 'is being edited by someone else. Try again when they have finished.',
  conflict: 'was changed by someone else just now. Please try again.',
} as const;

type Readable = { ok: true; sos: ReadonlyArray<PostageSo & { docNo: string; refusal: string | null }> };

async function readForConversion(c: Ctx, companyId: number, docNos: string[], salespeople: string[] | null): Promise<Readable | Unread> {
  const sb = c.get('supabase');
  const scope = await resolveDeliveryScope(sb, c.get('houzsUser'));
  if (scope.mode !== 'all') return { ok: true, sos: [] };
  const [inTab, read] = await Promise.all([
    docsInPostagePlanning(c, docNos),
    readPostageSos(sb, asHouzs(c, companyId), () => getSql(resolveDatabaseUrl(c.env)), companyId, docNos, salespeople),
  ]);
  if ('err' in inTab) return { ok: false, what: 'Postage Planning' };
  if (!read.ok) return read;
  return { ok: true, sos: [...read.sos].map(([docNo, so]) => ({ ...so, docNo, refusal: inTab.ok.has(docNo) ? so.stop ?? (so.addressStatus === 'TO_UPDATE' ? addressToUpdate(docNo) : null) : `${docNo} ${NOT_HERE}` })) };
}

/** Whether each of these SOs can be converted to postage now, with the address the parcel would use. */
export async function checkConversion(c: Ctx, companyId: number, docNos: string[], salespeople: string[] | null): Promise<{ ok: true; salesOrders: ConvertCheck[] } | Unread> {
  const read = await readForConversion(c, companyId, docNos, salespeople);
  if (!read.ok) return read;
  const locks = await addressLocks(c.get('supabase'), companyId, read.sos.map((so) => so.docNo));
  if (!locks) return { ok: false, what: 'the DOs, invoices and POs of these SOs' };
  const elsewhere = activeCompanyId(c) !== companyId;
  return { ok: true, salesOrders: read.sos.map((so): ConvertCheck => {
    const parcelOnly = locks.delivered.has(so.docNo);
    const locked = elsewhere && !parcelOnly ? OTHER_COMPANY : null;
    return {
      ...soAddressOf(so.head), version: Number(so.head.version ?? 1),
      items: so.lines.map(({ itemCode, description, qty }) => ({ itemCode, description, qty })),
      refusal: so.refusal, problem: so.problem, addressLocked: locked, parcelOnly,
      byAmendment: locked === null && !parcelOnly && (soProcessingLocked(so.head as { processing_date?: string | null; status: string | null }) || locks.ordered.has(so.docNo)),
      foldedLines: [so.head.address3, so.head.address4].some((v) => typeof v === 'string' && v.trim() !== ''),
    };
  }) };
}

type Conversion = { at: string | null; address: ParcelAddress | null; status: PostageAddressStatus | null | 'as it is' };
/** `replyAt`: the customer's reply the SO had when it was read. A newer one is never written over. */
type Wanted = { docNo: string; refusal: string | null; replyAt: string | null; before: Conversion; after: Conversion };

async function writeConversion(c: Ctx, { docNo, replyAt, before, after }: Wanted): Promise<string | null> {
  const sb = c.get('supabase');
  let reason: keyof typeof NOT_WRITTEN = 'conflict';
  for (let attempt = 0; attempt <= CONFLICT_RETRIES && reason === 'conflict'; attempt++) {
    const saved = await advanceSoGeneration(sb, docNo, {
      postage_converted_at: after.at, ...(before.address || after.address ? { postage_address: after.address } : {}),
      ...(after.status === 'as it is' ? {} : { postage_address_status: after.status }),
    }, { customerReplyAt: replyAt }).catch((e: unknown) => {
      console.error(`[postage-convert] ${docNo} not saved:`, e);
      return null;
    });
    if (saved === null) return `${docNo} could not be saved. Please try again.`;
    if (saved.applied) {
      const user = c.get('user') as { id?: string; user_metadata?: { name?: string } } | null;
      await recordSoAudit(sb, {
        docNo, action: 'UPDATE_DETAILS', actorId: user?.id ?? null, actorName: user?.user_metadata?.name ?? null,
        fieldChanges: [
          { field: 'postageConvertedAt', from: before.at, to: after.at },
          ...(before.address || after.address ? [{ field: 'postageAddress', from: parcelAddressText(before.address), to: parcelAddressText(after.address) }] : []),
        ], statusSnapshot: (saved.previous.status as string | null | undefined) ?? null, source: 'delivery-planning',
        note: after.at ? 'Converted to postage, address not confirmed by the customer' : 'Moved back to Postage Planning',
      });
      return null;
    }
    reason = saved.reason;
  }
  return `${docNo} ${NOT_WRITTEN[reason]}`;
}

async function writeAll(c: Ctx, wanted: readonly Wanted[]): Promise<ConvertAnswer> {
  const results = await mapBounded([...wanted], CALLS_AT_ONCE, async (w) => ({ soNumber: w.docNo, message: w.refusal ?? await writeConversion(c, w) }));
  const refused = results.flatMap((r) => (r.message === null ? [] : [{ soNumber: r.soNumber, message: r.message }]));
  const done = results.filter((r) => r.message === null).map((r) => r.soNumber);
  if (done.length > 0) deferAllocationRecompute(c, c.get('supabase'), 'postage-convert');
  return { ok: true, done, refused };
}

/**
 * Send these SOs to Courier Shipment without the customer's word on the address. A converted SO holds its stock like one
 * whose customer was messaged: inside the 5-day window only (owner 2026-12-28).
 * `typed`: corrected addresses of SOs with a DO or invoice, for the parcel only; the address of any other SO is corrected on the SO.
 */
export async function convertToPostage(c: Ctx, companyId: number, docNos: string[], salespeople: string[] | null, typed: ReadonlyMap<string, TypedAddress>): Promise<ConvertAnswer | Unread> {
  const read = await readForConversion(c, companyId, docNos, salespeople);
  if (!read.ok) return read;
  const sb = c.get('supabase');
  const locks = await addressLocks(sb, companyId, [...typed.keys()]);
  if (!locks) return { ok: false, what: 'the DOs, invoices and POs of these SOs' };
  const addresses = new Map(await mapBounded([...typed], CALLS_AT_ONCE, async ([docNo, a]): Promise<[string, ParcelAddress]> => [docNo, { ...a, country: await deriveCountryFromState(sb, a.state) }]));
  const byDoc = new Map(read.sos.map((s) => [s.docNo, s]));
  const at = new Date().toISOString();
  return writeAll(c, docNos.map((docNo) => {
    const s = byDoc.get(docNo);
    const address = addresses.get(docNo) ?? null;
    const refusal = !s ? `${docNo} ${NOT_HERE}`
      : s.refusal ?? (address && !locks.delivered.has(docNo) ? `${docNo} ${NOT_PARCEL_ONLY}` : (address && parcelLineTooLong(docNo, address)) ?? problemOf(docNo, withParcelAddress(s.head, address), s.lines));
    return { docNo, refusal, replyAt: (s?.head.postage_reply_at as string | null | undefined) ?? null, before: { at: null, address: null, status: 'as it is' }, after: { at, address, status: 'as it is' } };
  }));
}

/** Undo a conversion: the SO goes back to Postage Planning, still marked when its customer's reply waits for staff. Parcels already made keep their goods. */
export async function moveBackToPlanning(c: Ctx, companyId: number, docNos: string[], salespeople: string[] | null): Promise<ConvertAnswer | Unread> {
  const sb = c.get('supabase');
  const rows = await chunkIn<{ doc_no: string; postage_converted_at: string | null; postage_address: ParcelAddress | null; postage_address_status: PostageAddressStatus | null; postage_reply_at: string | null }>(docNos, (batch, from, to) =>
    applySoScope(scopeToCompanyId(sb.from('mfg_sales_orders').select(`doc_no, postage_converted_at, postage_address, postage_address_status, ${REPLY_AT_COLUMN}`), companyId), salespeople).in('doc_no', batch).order('doc_no').range(from, to));
  if (rows.error || rows.truncated) return { ok: false, what: 'the SOs' };
  const was = new Map(rows.data.map((r) => [r.doc_no, { at: r.postage_converted_at, address: r.postage_address ?? null, status: r.postage_address_status ?? null, replyAt: r.postage_reply_at ?? null }]));
  return writeAll(c, docNos.map((docNo) => {
    const { replyAt, ...before } = was.get(docNo) ?? { at: null, address: null, status: null, replyAt: null };
    return { docNo, refusal: before.at ? null : `${docNo} is not in "Address confirmed" any more. Refresh the page.`, replyAt, before, after: { at: null, address: null, status: before.status === 'TO_UPDATE' ? 'TO_UPDATE' : null } };
  }));
}
