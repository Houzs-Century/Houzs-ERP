import type { getSupabaseService } from '../../db/supabase';
import { postPersonalNoticeOnce } from '../../services/personalNotice';
import type { Env } from '../env';
import { doHasArrived } from '../shared/do-shipped-states';
import { SO_TERMINAL_STATES } from '../shared/so-terminal-states';
import { HARD_BOUND_COMPANY_ID as HOUZS } from './binding-mode';
import { scopeToCompanyId } from './companyScope';
import { mapBounded } from './concurrency';
import { contactStatusOf, customerMessaged } from './contacted-orders';
import { capabilityHolders } from './delivery-problems';
import { isDocumentHeld } from './document-hold';
import { DONE_POSTAGE } from './message-status-values';
import { chunkIn, paginateAll } from './paginate-all';
import { postageIsOn } from './postage-switch';
import { postageConfirmSent } from './postage-to-send-mark';
import { soDeliveredCounts } from './so-deliverable-remaining';
import { STOCK_ALLOCATION_JOB_KEY } from './stock-allocation-queue';

type Sb = ReturnType<typeof getSupabaseService>;

type ShortLine = {
  id: string; doc_no: string; item_code: string; description: string | null; cancelled: boolean | null;
  stock_status: string | null; stock_qty_ready: number | null; postage_short_at: string; postage_short_from: number | null;
};
type Head = { doc_no: string; status: string | null; on_hold: boolean | null; processing_date: string | null; delivery_message_status: string | null; postage_converted_at: string | null };
type Parcel = { id: string; status: string | null; courier_tracking_no: string; courier_status: string | null };

const MANAGE_POSTAGE_CAPABILITY = 'scm.do.courier_manage';
const POSTAGE_SHORT_SOURCE = 'postage_short';
const CONFIRM_ON_RECORD_WITHIN_MS = 10 * 60_000;
const ALLOCATION_IS_QUEUED_WITHIN_MS = 60_000;
const ALLOCATION_SETTLES_WITHIN_MS = 15 * 60_000;
const MOST_BELLS_PER_RUN = 50;
const CALLS_AT_ONCE = 6;
const MISSING_COLUMN = '42703';
const CLOSED = new Set<string>(SO_TERMINAL_STATES);

async function readAll<T>(values: readonly string[], what: string, read: Parameters<typeof chunkIn<T>>[1]): Promise<T[]> {
  const r = await chunkIn<T>([...new Set(values)], read);
  if (r.error || r.truncated) throw new Error(`could not read ${what}`);
  return r.data;
}

async function allocationQueuedOrRunning(sb: Sb): Promise<boolean> {
  // company-scope: the queue is one row for the whole system and has no company_id.
  const { data, error } = await sb.from('stock_allocation_recompute_queue').select('job_key').eq('job_key', STOCK_ALLOCATION_JOB_KEY).maybeSingle();
  if (error) throw new Error(`could not read the stock allocation queue: ${error.message}`);
  return data !== null;
}

async function clearMarks(sb: Sb, lines: readonly ShortLine[]): Promise<void> {
  for (const at of new Set(lines.map((l) => l.postage_short_at))) {
    const ids = lines.filter((l) => l.postage_short_at === at).map((l) => l.id);
    for (let i = 0; i < ids.length; i += 200) {
      const { error } = await scopeToCompanyId(sb.from('mfg_sales_order_items').update({ postage_short_at: null, postage_short_from: null }), HOUZS)
        .in('id', ids.slice(i, i + 200)).eq('postage_short_at', at);
      if (error) throw new Error(`could not clear the shortage marks: ${error.message}`);
    }
  }
}

async function trackingOfParcelsNotArrived(sb: Sb, docNos: readonly string[]): Promise<Map<string, string[]>> {
  const items = await readAll<{ id: string; doc_no: string }>(docNos, 'the SO lines', (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no'), HOUZS).in('doc_no', batch).order('id').range(from, to));
  const docOf = new Map(items.map((i) => [i.id, i.doc_no]));
  const doLines = await readAll<{ delivery_order_id: string; so_item_id: string }>([...docOf.keys()], 'the DO lines', (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id, so_item_id'), HOUZS).in('so_item_id', batch).order('id').range(from, to));
  const read = await chunkIn<Parcel>([...new Set(doLines.map((l) => l.delivery_order_id))], (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, status, courier_tracking_no, courier_status'), HOUZS)
      .in('id', batch).eq('delivery_type', 'POSTAGE').neq('status', 'CANCELLED').not('courier_tracking_no', 'is', null).order('id').range(from, to));
  if ((read.error as { code?: string } | null)?.code === MISSING_COLUMN) return new Map();
  if (read.error || read.truncated) throw new Error('could not read the postage DOs');
  const numberOf = new Map(read.data.filter((d) => d.courier_status !== 'CANCELLED' && !doHasArrived(d.status)).map((d) => [d.id, d.courier_tracking_no]));
  const out = new Map<string, string[]>();
  for (const l of doLines) {
    const no = numberOf.get(l.delivery_order_id);
    const doc = docOf.get(l.so_item_id)!;
    if (no && !out.get(doc)?.includes(no)) out.set(doc, [...(out.get(doc) ?? []), no]);
  }
  return out;
}

function whyNoStockIsSetAside(so: Head | undefined): string | null {
  if (isDocumentHeld(so)) return 'The SO is on hold, so it gets no stock.';
  return so && !so.processing_date ? 'The SO has no Processing Date, so it gets no stock.' : null;
}

function shortNotice(l: ShortLine, so: Head | undefined, tracking: readonly string[]): { title: string; body: string } {
  const name = l.description?.trim();
  const [before, now] = [Number(l.postage_short_from ?? 0), Number(l.stock_qty_ready ?? 0)];
  const reason = whyNoStockIsSetAside(so) ?? (now >= before ? 'The SO needs more than that.' : null);
  const lines = [`${name ? `${name} (${l.item_code})` : l.item_code}: ${before} ${before === 1 ? 'was' : 'were'} set aside for this SO, ${now} now.${reason ? ` ${reason}` : ''}`];
  if (tracking.length > 0) lines.push(`SPX tracking number${tracking.length > 1 ? 's' : ''} of this SO: ${tracking.join(', ')}.`);
  return { title: `Postage stock short: ${l.doc_no}`, body: lines.join('\n') };
}

/**
 * Rings the bell for accessory lines the stock allocation took from READY (`postage-short-mark.ts`) on SOs that were
 * sent Postage Confirm or converted to postage without it (owner 2026-12-30), while they still hold their stock. Runs in the
 * five-minute job, apart from the allocation, so it can neither fail nor slow one. The notice id is the line and the moment of the drop: a repeat rings nobody. A mark is removed once
 * rung or when there is nothing to tell; while nobody may manage postage, or after an error, it stays for the next run.
 * A DO that ships while an allocation runs makes it see less stock and nothing delivered, so what is left to deliver is
 * counted again here: a shipped line loses its mark, and one whose stock covers the rest waits for the next allocation.
 * Another SO can look short for the same reason until the next allocation has run. A ship queues that one some seconds
 * after the goods left, so a mark waits one minute, and while an allocation is queued or running fifteen at most.
 * While postage by SPX is off nobody is rung and the marks stay.
 */
export async function ringPostageShortages(env: Env, sb: Sb): Promise<{ rung: number }> {
  if (!(await postageIsOn(sb))) return { rung: 0 };
  const mayStillChange = await allocationQueuedOrRunning(sb);
  const marked = await paginateAll<ShortLine>((from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no, item_code, description, cancelled, stock_status, stock_qty_ready, postage_short_at, postage_short_from'), HOUZS)
      .not('postage_short_at', 'is', null).order('postage_short_at').order('id').range(from, to));
  if (marked.error || marked.truncated) throw new Error('could not read the lines that ran short');
  const lines = marked.data ?? [];
  if (lines.length === 0) return { rung: 0 };

  const docNos = [...new Set(lines.map((l) => l.doc_no))];
  const [heads, sent, deliverable] = await Promise.all([
    readAll<Head>(docNos, 'the SOs', (batch, from, to) =>
      scopeToCompanyId(sb.from('mfg_sales_orders').select('doc_no, status, on_hold, processing_date, delivery_message_status, postage_converted_at'), HOUZS).in('doc_no', batch).order('doc_no').range(from, to)),
    postageConfirmSent(sb, docNos),
    soDeliveredCounts(sb, docNos),
  ]);
  const open = new Map(heads.filter((h) => !CLOSED.has(String(h.status ?? '').toUpperCase())).map((h) => [h.doc_no, h]));
  const leftToDeliver = (l: ShortLine) => deliverable.get(l.id)?.remaining ?? Infinity;
  const isShort = (l: ShortLine) => l.cancelled !== true && l.stock_status !== 'READY' && open.has(l.doc_no) && leftToDeliver(l) > 0;
  const waitsForStock = (l: ShortLine) => Number(l.stock_qty_ready ?? 0) < leftToDeliver(l);
  const goesByPost = (l: ShortLine) => sent.has(l.doc_no) || open.get(l.doc_no)?.delivery_message_status === DONE_POSTAGE || !!open.get(l.doc_no)?.postage_converted_at;
  const isLocked = (l: ShortLine) => goesByPost(l) && customerMessaged(HOUZS, contactStatusOf(open.get(l.doc_no)), true);
  const olderThan = (l: ShortLine, ms: number) => Date.parse(l.postage_short_at) < Date.now() - ms;
  const isSettled = (l: ShortLine) => olderThan(l, mayStillChange ? ALLOCATION_SETTLES_WITHIN_MS : ALLOCATION_IS_QUEUED_WITHIN_MS);
  await clearMarks(sb, lines.filter((l) => !isShort(l) || (!isLocked(l) && olderThan(l, CONFIRM_ON_RECORD_WITHIN_MS))));

  const toRing = lines.filter((l) => isShort(l) && isLocked(l) && waitsForStock(l) && isSettled(l)).slice(0, MOST_BELLS_PER_RUN);
  if (toRing.length === 0) return { rung: 0 };
  const userIds = await capabilityHolders(env, MANAGE_POSTAGE_CAPABILITY, HOUZS);
  if (userIds.length === 0) return { rung: 0 };
  const tracking = await trackingOfParcelsNotArrived(sb, toRing.map((l) => l.doc_no));

  const failed: unknown[] = [];
  const answers = await mapBounded(toRing, CALLS_AT_ONCE, async (l) => {
    try {
      const { sent: isNew } = await postPersonalNoticeOnce(env, `postage-short-${l.id}-${Date.parse(l.postage_short_at)}`, {
        userIds, category: 'WARNING', source: POSTAGE_SHORT_SOURCE, ...shortNotice(l, open.get(l.doc_no), tracking.get(l.doc_no) ?? []),
      });
      return { line: l, isNew };
    } catch (e) {
      failed.push(e);
      return null;
    }
  });
  const told = answers.filter((a) => a !== null);
  await clearMarks(sb, told.map((a) => a.line));
  if (failed.length > 0) throw failed[0];
  return { rung: told.filter((a) => a.isNew).length };
}
