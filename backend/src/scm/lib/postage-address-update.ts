import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { soProcessingLocked } from '../routes/mfg-sales-orders';
import { SO_DELIVERED_OR_BEYOND, soCanRaiseDo } from '../shared/so-deliverable-states';
import { activeCompanyId, scopeToCompanyId } from './companyScope';
import { resolveDeliveryScope } from './deliveryScope';
import { addressChangeWaits, addressLocks, sosWithAddressChangeWaiting } from './postage-address-locks';
import { NOT_PARCEL_ONLY, NOT_WRITTEN, OTHER_COMPANY, type ConvertCheck } from './postage-convert';
import type { CustomerReply, PostageAddressStatus } from './postage-customer-reply';
import { openPostageDos } from './postage-open-dos';
import { parcelAddressText, parcelLineTooLong, withParcelAddress, type ParcelAddress, type TypedAddress } from './postage-parcel-address';
import { problemOf } from './postage-ready-sos';
import { deriveCountryFromState } from './sales-doc-derive';
import { applySoScope } from './salesScope';
import { recordSoAudit } from './so-audit';
import { advanceSoGeneration } from './so-generation';
import { SO_CONVERT_HEADER } from './so-to-do-fields';
import { deferAllocationRecompute } from './stock-allocation-job';
import { soAddressOf } from './tms-postage-address';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;
type SoHead = Record<string, unknown>;

/** One SO in the Update delivery address panel. `reply`: what the customer sent. `openDos`: postage DOs already made, which keep their own address. */
export type AddressUpdateCheck = Omit<ConvertCheck, 'items' | 'problem'> & { reply: CustomerReply | null; openDos: string[] };
type Refused = { ok: false; status: 404 | 409 | 500; message: string };
type Found = { ok: true; head: SoHead; own: ParcelAddress | null; check: AddressUpdateCheck };

const HEAD = `${SO_CONVERT_HEADER}, version, status, processing_date, postage_converted_at, postage_address, postage_address_status, postage_customer_reply`;
const refused = (status: Refused['status'], message: string): Refused => ({ ok: false, status, message });
const unread = (what: string): Refused => refused(500, `Could not read ${what}. Please try again.`);

function refusalOf(docNo: string, head: SoHead, waiting: ReadonlySet<string>): string | null {
  const status = String(head.status ?? '').toUpperCase();
  if (!soCanRaiseDo(status, null) || SO_DELIVERED_OR_BEYOND.has(status)) return `${docNo} is ${status}, so its postage address is not used any more.`;
  if ((head.postage_address_status as PostageAddressStatus | null) !== 'TO_UPDATE') return `${docNo} has no address to update any more. Close this panel and refresh the page.`;
  return waiting.has(docNo) ? addressChangeWaits(docNo) : null;
}

async function find(c: Ctx, companyId: number, docNo: string, salespeople: string[] | null): Promise<Found | Refused> {
  const sb = c.get('supabase');
  const missing = refused(404, `${docNo} was not found, or it is an SO of a salesperson you cannot see.`);
  if ((await resolveDeliveryScope(sb, c.get('houzsUser'))).mode !== 'all') return missing;
  const [read, locks, open, waiting] = await Promise.all([
    applySoScope(scopeToCompanyId(sb.from('mfg_sales_orders').select<string, SoHead>(HEAD), companyId), salespeople).eq('doc_no', docNo).maybeSingle(),
    addressLocks(sb, companyId, [docNo]), openPostageDos(sb, companyId, [docNo]), sosWithAddressChangeWaiting(sb, companyId, [docNo]),
  ]);
  if (read.error) return unread('the SO');
  if (!read.data) return missing;
  if (!locks || !open) return unread('the DOs, invoices and POs of this SO');
  if (!waiting) return unread('the SO amendments');
  const head = read.data;
  const own = (head.postage_address as ParcelAddress | null | undefined) ?? null;
  const openDos = open.get(docNo) ?? [];
  const parcelOnly = own !== null || locks.delivered.has(docNo) || openDos.length > 0;
  const addressLocked = !parcelOnly && activeCompanyId(c) !== companyId ? OTHER_COMPANY : null;
  return { ok: true, head, own, check: {
    ...soAddressOf(withParcelAddress(head, own)), version: Number(head.version ?? 1), refusal: refusalOf(docNo, head, waiting), addressLocked, parcelOnly,
    byAmendment: addressLocked === null && !parcelOnly && (soProcessingLocked(head as { processing_date?: string | null; status: string | null }) || locks.ordered.has(docNo)),
    foldedLines: own === null && [head.address3, head.address4].some((v) => typeof v === 'string' && v.trim() !== ''),
    reply: (head.postage_customer_reply as CustomerReply | null | undefined) ?? null, openDos,
  } };
}

/** What staff need to correct the address of an SO marked "Address to update". */
export async function checkAddressUpdate(c: Ctx, companyId: number, docNo: string, salespeople: string[] | null): Promise<{ ok: true; salesOrder: AddressUpdateCheck } | Refused> {
  const found = await find(c, companyId, docNo, salespeople);
  return found.ok ? { ok: true, salesOrder: found.check } : found;
}

/**
 * "Save and mark address confirmed": the SO goes to "Address confirmed" as confirmed. `typed`: the corrected address when it is
 * for the parcel only, null when the SO was corrected itself or its address is right. `replyAt`: the reply staff were looking at.
 */
export async function confirmAddress(c: Ctx, companyId: number, docNo: string, salespeople: string[] | null, typed: TypedAddress | null, replyAt: string | null): Promise<{ ok: true } | Refused> {
  const found = await find(c, companyId, docNo, salespeople);
  if (!found.ok) return found;
  const { head, own, check } = found;
  if ((check.reply?.at ?? null) !== replyAt) return refused(409, `The customer of ${docNo} replied again just now. Close this panel and open it again to see the new reply.`);
  const sb = c.get('supabase');
  const address: ParcelAddress | null = typed === null ? own
    : { ...typed, name: typed.name ?? own?.name ?? null, phone: typed.phone ?? own?.phone ?? null, country: await deriveCountryFromState(sb, typed.state) };
  const problem = check.refusal ?? (typed && !check.parcelOnly ? `${docNo} ${NOT_PARCEL_ONLY}` : null)
    ?? (address && parcelLineTooLong(docNo, address)) ?? problemOf(docNo, withParcelAddress(head, address), []);
  if (problem) return refused(409, problem);

  const converting = !head.postage_converted_at;
  const saved = await advanceSoGeneration(sb, docNo, {
    postage_converted_at: head.postage_converted_at ?? new Date().toISOString(), postage_address: address, postage_address_status: 'CONFIRMED',
  }, { version: check.version, postageReply: { at: replyAt, mark: 'TO_UPDATE' } }).catch((e: unknown) => {
    console.error(`[postage-address] ${docNo} not saved:`, e);
    return null;
  });
  if (saved === null) return refused(500, `${docNo} could not be saved. Please try again.`);
  if (!saved.applied) return refused(409, `${docNo} ${NOT_WRITTEN[saved.reason]}`);
  const user = c.get('user') as { id?: string; user_metadata?: { name?: string } } | null;
  await recordSoAudit(sb, {
    docNo, action: 'UPDATE_DETAILS', actorId: user?.id ?? null, actorName: user?.user_metadata?.name ?? null,
    fieldChanges: [
      { field: 'postageAddressStatus', from: 'TO_UPDATE', to: 'CONFIRMED' },
      ...(typed ? [{ field: 'postageAddress', from: parcelAddressText(own), to: parcelAddressText(address) }] : []),
    ], statusSnapshot: (head.status as string | null | undefined) ?? null, source: 'delivery-planning', note: 'Postage address checked and confirmed by staff',
  });
  if (converting) deferAllocationRecompute(c, sb, 'postage-address');
  return { ok: true };
}
