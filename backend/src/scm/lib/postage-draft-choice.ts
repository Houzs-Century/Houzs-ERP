import { afterResponse } from '../../lib/after-response';
import { inheritAuditSession } from '../../services/audit-session';
import type { getSupabaseService } from '../../db/supabase';
import { isServiceLine } from '../shared';
import { lineDiscountShare } from '../shared/line-discount-share';
import { scopeToCompanyId } from './companyScope';
import { doHasDownstream } from './downstream-lock';
import { compactChanges, fieldChange, recordEntityAudit, type AuditActor } from './entity-audit';
import { chunkIn } from './paginate-all';
import { courierGuard, type CourierGuard, type Db } from './postage-courier-lock';
import { overRemaining } from './so-remaining-by-item';
import { recomputeAllocationAfterSave } from './stock-allocation-job';
import { stockTxFor } from './stock-post-tx';

type Sb = ReturnType<typeof getSupabaseService>;

export type PostagePick = { soItemId: string; qty: number; itemCode: string | null; itemGroup: string | null };

/** One postage DO of the question; `waiting` = SPX was asked and has not answered, so it cannot be cancelled. `goodsLeft` = it also carries goods the new DO does not take, of the SOs in `otherSos`; goods without an SO line have no name there. */
export type PostageDraftQuestion = {
  doId: string; doNumber: string; createdAt: string | null; waiting: boolean;
  goods: { name: string; qty: number }[]; goodsLeft: boolean; otherSos: string[];
};

export type PostageDraftToCancel = { id: string; doNumber: string; guard: CourierGuard };

export type PostageDraftRefusal = { status: 409 | 503; body: Record<string, unknown> & { error: string; message: string } };

/** `left` is what the new DO takes of each SO line, 0 where a postage DO keeps it all. */
export type PostageDraftChoice =
  | { ok: true; left: ReadonlyMap<string, number>; cancel: PostageDraftToCancel[] }
  | ({ ok: false } & PostageDraftRefusal);

type DraftDo = { id: string; do_number: string; created_at: string | null; courier_order_ref: string | null; courier_tracking_no: string | null; courier_status: string | null };
type DraftLine = { id: string; delivery_order_id: string; so_item_id: string | null; item_code: string; item_group: string | null; description: string | null; qty: number };

const MISSING_COLUMN = '42703';
const UNREAD: PostageDraftChoice = {
  ok: false, status: 503,
  body: { error: 'postage_check_unavailable', message: 'Could not check whether these goods already have a postage DO. Nothing was changed. Please try again.' },
};

const total = (lines: readonly DraftLine[]): number => lines.reduce((n, l) => n + Number(l.qty), 0);

function answersOf(given: unknown): Partial<Record<string, 'keep' | 'cancel'>> {
  if (!given || typeof given !== 'object' || Array.isArray(given)) return {};
  return Object.fromEntries(Object.entries(given).filter(([, v]) => v === 'keep' || v === 'cancel')) as Partial<Record<string, 'keep' | 'cancel'>>;
}

type Drafts = { dos: DraftDo[]; lines: DraftLine[]; docOf: Map<string, string> };

async function readDrafts(sb: Sb, companyId: number, soItemIds: readonly string[]): Promise<Drafts | null> {
  const none: Drafts = { dos: [], lines: [], docOf: new Map() };
  const linked = await chunkIn<{ delivery_order_id: string }>(soItemIds, (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('delivery_order_id'), companyId).in('so_item_id', batch).order('id').range(from, to));
  if (linked.error || linked.truncated) return null;
  const dos = await chunkIn<DraftDo>([...new Set(linked.data.map((l) => l.delivery_order_id))], (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_orders').select('id, do_number, created_at, courier_order_ref, courier_tracking_no, courier_status'), companyId)
      .eq('delivery_type', 'POSTAGE').eq('status', 'DRAFT').in('id', batch).order('id').range(from, to));
  if (dos.error?.code === MISSING_COLUMN) return none;
  if (dos.error || dos.truncated) return null;
  const live = dos.data.filter((d) => d.courier_status !== 'CANCELLED');
  if (live.length === 0) return none;
  const lines = await chunkIn<DraftLine>(live.map((d) => d.id), (batch, from, to) =>
    scopeToCompanyId(sb.from('delivery_order_items').select('id, delivery_order_id, so_item_id, item_code, item_group, description, qty'), companyId).in('delivery_order_id', batch).order('id').range(from, to));
  if (lines.error || lines.truncated) return null;
  const items = await chunkIn<{ id: string; doc_no: string }>([...new Set(lines.data.flatMap((l) => l.so_item_id ?? []))], (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_sales_order_items').select('id, doc_no'), companyId).in('id', batch).order('id').range(from, to));
  if (items.error || items.truncated) return null;
  return { dos: live, lines: lines.data, docOf: new Map(items.data.map((i) => [i.id, i.doc_no])) };
}

/**
 * Goods picked for a new DO that are already on a draft postage DO (owner 2026-12-30): staff say whether that DO stays,
 * and the new one is made without those goods, or is cancelled so they go by lorry. Asked only when what is left outside
 * the postage DOs does not cover the pick, one DO at a time: each question counts with the answers so far. `answers` is
 * the request's `postageDraft`, by DO id; a "cancel" for a DO that SPX is booking now is asked again, and a "keep" for a
 * DO that is no longer a draft is refused, as is a pick above what is left on the SO.
 * `moreGoods`: the new DO also has goods that come from no SO line. Nothing is written here: `cancel` goes to
 * `cancelPostageDrafts` once the new DO is saved. A failed read is a refusal, never "no postage DO".
 */
export async function choosePostageDrafts(
  sb: Sb, companyId: number | null | undefined, picks: readonly PostagePick[], readRemaining: (soItemIds: string[]) => Promise<ReadonlyMap<string, number>>, answers: unknown,
  moreGoods: boolean,
): Promise<PostageDraftChoice> {
  const pickOf = new Map<string, number>();
  for (const p of picks) pickOf.set(p.soItemId, (pickOf.get(p.soItemId) ?? 0) + p.qty);
  if (companyId == null || pickOf.size === 0) return { ok: true, left: pickOf, cancel: [] };
  const read = await readDrafts(sb, companyId, [...pickOf.keys()]);
  if (!read) return UNREAD;
  const given = answersOf(answers);
  if (Object.entries(given).some(([id, answer]) => answer === 'keep' && !read.dos.some((d) => d.id === id))) {
    return { ok: false, status: 409, body: { error: 'postage_do_changed', message: 'A postage DO you chose to keep has just changed. No lorry DO was created. Please check it and try again.' } };
  }
  if (read.dos.length === 0) return { ok: true, left: pickOf, cancel: [] };
  const remaining = await readRemaining([...pickOf.keys()]);
  const over = [...pickOf].find(([id, qty]) => qty > (remaining.get(id) ?? 0));
  if (over) return { ok: false, status: 409, body: overRemaining(over[0], remaining.get(over[0]) ?? 0, over[1]) };

  const lines = read.lines.filter((l) => Number(l.qty) > 0);
  const freeBeside = (soItemId: string, doIds: ReadonlySet<string>) =>
    Math.max(0, (remaining.get(soItemId) ?? 0) - total(lines.filter((l) => l.so_item_id === soItemId && doIds.has(l.delivery_order_id))));
  const neededFrom = (soItemId: string, kept: ReadonlySet<string>) => Math.max(0, (pickOf.get(soItemId) ?? 0) - freeBeside(soItemId, kept));
  const wantedFrom = (d: DraftDo, kept: ReadonlySet<string>) =>
    lines.filter((l) => l.delivery_order_id === d.id && l.so_item_id !== null && neededFrom(l.so_item_id, kept) > 0);
  const every = new Set(read.dos.map((d) => d.id));
  const asked = read.dos.filter((d) => wantedFrom(d, every).length > 0).map((d) => {
    const waiting = Boolean(d.courier_order_ref || d.courier_tracking_no);
    return { d, waiting, answer: waiting && given[d.id] === 'cancel' ? undefined : given[d.id] };
  });
  if (asked.length === 0) return { ok: true, left: pickOf, cancel: [] };

  const keptWithout = (gone: typeof asked) => new Set([...every].filter((id) => !gone.some((a) => a.d.id === id)));
  const leftBeside = (kept: ReadonlySet<string>) => new Map([...pickOf].map(([id, qty]) => [id, Math.min(qty, freeBeside(id, kept))]));
  const goods = picks.filter((p) => !isServiceLine({ itemGroup: p.itemGroup, itemCode: p.itemCode }));
  const hasGoods = (of: ReadonlyMap<string, number>) => moreGoods || (goods.length > 0 ? goods : picks).some((p) => (of.get(p.soItemId) ?? 0) > 0);
  const cancelled = asked.filter((a) => a.answer === 'cancel');
  const kept = keptWithout(cancelled);
  const left = leftBeside(kept);
  const goesByLorry = hasGoods(left);

  const open = asked.filter((a) => a.answer === undefined && wantedFrom(a.d, kept).length > 0);
  const next = open.find((a) => !a.waiting) ?? open.at(0);
  if (next) {
    const { d, waiting } = next;
    const own = lines.filter((l) => l.delivery_order_id === d.id);
    const others = own.filter((l) => !isServiceLine({ itemGroup: l.item_group, itemCode: l.item_code })
      && (l.so_item_id === null || total(own.filter((o) => o.so_item_id === l.so_item_id)) > neededFrom(l.so_item_id, kept)));
    const postageDo: PostageDraftQuestion = {
      doId: d.id, doNumber: d.do_number, createdAt: d.created_at, waiting,
      goods: wantedFrom(d, kept).map((l) => ({ name: l.description?.trim() || l.item_code, qty: Number(l.qty) })),
      goodsLeft: others.length > 0,
      otherSos: [...new Set(others.flatMap((l) => read.docOf.get(l.so_item_id ?? '') ?? []))].sort(),
    };
    const canGoOn = hasGoods(leftBeside(keptWithout(asked.filter((a) => !a.waiting && a.answer !== 'keep'))));
    return {
      ok: false, status: 409,
      body: { error: 'on_postage_draft', message: `These goods are already on ${d.do_number} (postage, draft). Choose whether they stay on it or go by lorry.`, companyId, otherGoods: goesByLorry, canGoOn, postageDo },
    };
  }
  if (!goesByLorry) {
    const names = asked.map((a) => a.d.do_number).join(', ');
    return { ok: false, status: 409, body: { error: 'kept_on_postage', message: `No lorry DO was created. These goods stay on ${names} and go by SPX.` } };
  }

  const cancel: PostageDraftToCancel[] = [];
  for (const { d } of cancelled) {
    const [guard, lock] = await Promise.all([courierGuard(sb, companyId, d.id, 'cancel'), doHasDownstream(sb as unknown as Parameters<typeof doHasDownstream>[0], d.id)]);
    if (guard.refusal) return { ok: false, ...guard.refusal };
    if (lock) return { ok: false, status: 409, body: { ...lock, message: `${d.do_number} was not cancelled and no lorry DO was created. ${lock.message}` } };
    cancel.push({ id: d.id, doNumber: d.do_number, guard });
  }
  return { ok: true, left, cancel };
}

/** The lines of the New DO form cut to what `choosePostageDrafts` leaves; a line that keeps nothing is dropped. */
export function cutToLeft(items: readonly Record<string, unknown>[], left: ReadonlyMap<string, number>): Record<string, unknown>[] {
  const rest = new Map(left);
  return items.flatMap((it) => {
    const id = typeof it.soItemId === 'string' ? it.soItemId : null;
    const free = id === null ? undefined : rest.get(id);
    if (id === null || free === undefined) return [it];
    const was = Number(it.qty ?? 0);
    const qty = Math.min(was, free);
    rest.set(id, free - qty);
    if (qty === was) return [it];
    return qty > 0 ? [{ ...it, qty, discountSen: lineDiscountShare(Number(it.discountSen ?? 0), was, 0, qty) }] : [];
  });
}

type Actor = (AuditActor & { id?: number | null; name?: string | null }) | null | undefined;
type Flipped = { ok: true } | { ok: false; missed: PostageDraftToCancel | null; reason: string };

/**
 * Cancels the draft postage DOs whose goods go on `newDoNumber`, with their history rows, all or none. Null when it is
 * done; a refusal when nothing was cancelled, and the caller takes the new DO away again. A DO that SPX started to
 * book after the question is not cancelled. Always one transaction, whatever DO_SHIP_MODE says. A draft took no stock
 * and never counted as delivered, and a postage DO never goes to AutoCount.
 */
export async function cancelPostageDrafts(
  sb: Sb, env: Parameters<typeof stockTxFor>[0], companyId: number, drafts: readonly PostageDraftToCancel[], newDoNumber: string, actor: Actor,
): Promise<PostageDraftRefusal | null> {
  if (drafts.length === 0) return null;
  const at = new Date().toISOString();
  const reason = `The goods go by lorry on ${newDoNumber}`;
  const work = async (db: Db): Promise<Flipped> => {
    inheritAuditSession(sb, db);
    for (const d of drafts) {
      const write = scopeToCompanyId(db.from('delivery_orders').update({ status: 'CANCELLED', updated_at: at }).eq('id', d.id), companyId).eq('status', 'DRAFT');
      const { data, error } = await d.guard.whileUnlocked(write).select('id') as { data: { id: string }[] | null; error: { message: string } | null };
      if (error) return { ok: false, missed: null, reason: error.message };
      if (!data?.length) return { ok: false, missed: d, reason: 'status_changed' };
      const audit = await recordEntityAudit(db, {
        entityType: 'DELIVERY_ORDER', entityId: d.id, entityDocNo: d.doNumber, action: 'CANCEL', actor, companyId,
        statusSnapshot: 'CANCELLED', source: 'web', note: reason, fieldChanges: compactChanges([fieldChange('status', 'DRAFT', 'CANCELLED')]),
      });
      if (!audit.recorded) return { ok: false, missed: null, reason: `history row refused: ${audit.reason}` };
    }
    return { ok: true };
  };
  const runTx = stockTxFor({ ...env, DO_SHIP_MODE: 'atomic' }, 'DO_SHIP_MODE');
  const out = runTx ? await runTx(work) : { ok: false as const, reason: 'no transaction' };
  if (!out.ok) {
    console.error('[postage-draft-choice] the postage DO was not cancelled:', out.reason);
    const missed = 'missed' in out ? out.missed : null;
    const why = await missed?.guard.missed();
    if (why) return why;
    const names = drafts.map((d) => d.doNumber).join(', ');
    return missed
      ? { status: 409, body: { error: 'status_changed', message: `${missed.doNumber} has just changed. Nothing was cancelled and no lorry DO was created. Please try again.` } }
      : { status: 503, body: { error: 'postage_not_cancelled', message: `Could not cancel ${names}, so no lorry DO was created. Please try again.` } };
  }
  await afterResponse('postage drafts cancelled for a lorry DO', async () => {
    const { error } = await sb.from('document_cancel_requests').insert(drafts.map((d) => ({
      company_id: companyId, doc_type: 'DO', doc_key: d.id, doc_number: d.doNumber, doc_status_at_request: 'DRAFT', status: 'EXECUTED', reason,
      requested_by: actor?.id ?? null, requested_by_name: actor?.name ?? null, requested_at: at, executed_by: actor?.id ?? null, executed_at: at,
    })));
    if (error) console.error('[postage-draft-choice] the cancel reason was not listed:', error.message);
    await recomputeAllocationAfterSave(sb as unknown as Parameters<typeof recomputeAllocationAfterSave>[0], 'postage-draft-to-lorry');
  });
  return null;
}
