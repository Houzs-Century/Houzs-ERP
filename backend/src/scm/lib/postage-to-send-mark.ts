import { HARD_BOUND_COMPANY_ID } from './binding-mode';
import { boardDeliverableByDoc } from './board-deliverable';
import { scopeToCompanyId, type CompanyScopeCtx } from './companyScope';
import { mapBounded } from './concurrency';
import { customerMessaged } from './contacted-orders';
import type { BoardDo } from './delivery-board-maps';
import { KIND_AFTER_STATUS, KIND_AUTOMATION } from './delivery-message-kinds';
import { lorryDosOnly } from './delivery-type';
import { DONE_POSTAGE, TO_SEND_POSTAGE } from './message-status-values';
import { chunkIn, paginateAll } from './paginate-all';
import { accessoriesLeftDocs, leftGoesByPost, POSTAGE_COMPANY_CODE } from './postage-planning';
import { postageIsOn } from './postage-switch';
import { recordSoAudit } from './so-audit';
import { advanceSoGeneration } from './so-generation';
import { draftQtyByDoc } from './so-gone-by-post';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the untyped SCM client every engine passes around
type Sb = any;

const HOUZS = HARD_BOUND_COMPANY_ID;
const CALLS_AT_ONCE = 6;
/** The most SOs one allocation marks or takes back; the next one goes on with the rest. */
export const MOST_MARKS = 100;
const MARKED_BY = 'auto-allocation';

const NO_CONVERSATION: ReadonlySet<string> = new Set(['', 'To Send Delivery Date', 'Done Delivered']);

/** Can the system put "To Send Postage" over this status? `lorryArrived`: the SO has lorry DOs and every one has arrived, which ends a Driver Info conversation. */
export const canMarkOver = (status: string | null | undefined, lorryArrived: boolean): boolean =>
  NO_CONVERSATION.has((status ?? '').trim()) || (lorryArrived && status === KIND_AFTER_STATUS.driver_info);

/** A Postage Confirm went out while the system set or took back the mark: the SO still moves to "Done Postage". */
export const onlyTheMarkMoved = (atSend: string | null, now: string | null, sentStatus: string): boolean =>
  sentStatus === DONE_POSTAGE && [atSend, now].every((s) => s === TO_SEND_POSTAGE || canMarkOver(s, true));

type Head = { doc_no: string; status: string | null; version: number | null; delivery_message_status: string | null; postage_converted_at: string | null };
const HEAD = 'doc_no, status, version, delivery_message_status, postage_converted_at';
type Change = { head: Head; to: string | null };

async function readAll<T>(values: readonly string[], what: string, read: Parameters<typeof chunkIn<T>>[1]): Promise<T[]> {
  const r = await chunkIn<T>([...values], read);
  if (r.error || r.truncated) throw new Error(`could not read ${what}`);
  return r.data;
}

async function goingByPost(sb: Sb, heads: readonly Head[]): Promise<Set<string>> {
  const docNos = heads.map((h) => h.doc_no);
  if (docNos.length === 0) return new Set();
  const houzsOnly: CompanyScopeCtx = { get: (key: string) => (key === 'allowedCompanyIds' ? [HOUZS] : key === 'companyId' ? HOUZS : undefined) };
  const [deliverable, drafted, dos] = await Promise.all([
    boardDeliverableByDoc(sb, docNos),
    draftQtyByDoc(houzsOnly, sb, docNos),
    readAll<{ id: string; so_doc_no: string; status: string | null }>(docNos, 'the DOs', (batch, from, to) =>
      lorryDosOnly<Sb>(scopeToCompanyId(sb.from('delivery_orders').select('id, so_doc_no, status'), HOUZS).in('so_doc_no', batch).neq('status', 'CANCELLED')).order('id').range(from, to)),
  ]);
  const found = new Set(deliverable.leftLines.map((l) => l.docNo));
  if (docNos.some((d) => !found.has(d))) throw new Error('could not read the SO lines');
  const accessoriesLeft = accessoriesLeftDocs(deliverable.leftLines, drafted.postage);
  const lorryDos = new Map<string, BoardDo[]>();
  for (const d of dos) {
    lorryDos.set(d.so_doc_no, [...(lorryDos.get(d.so_doc_no) ?? []), { id: d.id, doNumber: '', status: String(d.status ?? '').toUpperCase(), ownDate: null }]);
  }
  return new Set(heads.filter((h) => leftGoesByPost({
    companyCode: POSTAGE_COMPANY_CODE, status: String(h.status ?? '').toUpperCase(),
    accessoriesLeft: accessoriesLeft.has(h.doc_no), lorryDos: lorryDos.get(h.doc_no) ?? [],
  }) && (h.delivery_message_status === TO_SEND_POSTAGE || canMarkOver(h.delivery_message_status, lorryDos.has(h.doc_no)))).map((h) => h.doc_no));
}

type Audit = { so_doc_no: string; source: string | null; field_changes: Array<{ field?: string; from?: string | null; to?: string | null }>; created_at: string };

async function statusBeforeSystemMark(sb: Sb, docNos: readonly string[]): Promise<Map<string, string | null>> {
  const rows = await readAll<Audit>(docNos, 'the SO history', (batch, from, to) =>
    scopeToCompanyId(sb.from('mfg_so_audit_log').select('id, so_doc_no, source, field_changes, created_at'), HOUZS)
      .in('so_doc_no', batch).filter('field_changes', 'cs', JSON.stringify([{ field: 'deliveryMessageStatus', to: TO_SEND_POSTAGE }]))
      .order('id').range(from, to));
  const last = new Map<string, Audit>();
  for (const r of rows) if (!last.has(r.so_doc_no) || r.created_at > last.get(r.so_doc_no)!.created_at) last.set(r.so_doc_no, r);
  return new Map([...last].filter(([, r]) => r.source === MARKED_BY)
    .map(([doc, r]) => [doc, r.field_changes.find((f) => f.field === 'deliveryMessageStatus')?.from ?? null]));
}

export async function postageConfirmSent(sb: Sb, docNos: readonly string[]): Promise<Set<string>> {
  // company-scope: a log row carries the sender's active company, not the SO's; these doc_nos are Houzs SOs read with scope.
  const rows = await readAll<{ doc_no: string }>(docNos, 'the messages sent', (batch, from, to) =>
    sb.from('wa_message_log').select('id, doc_no').eq('source', 'delivery-planning').eq('success', true).in('doc_no', batch)
      .like('payload', `%"automation":"${KIND_AUTOMATION.postage}"%`).order('id').range(from, to));
  return new Set(rows.map((r) => r.doc_no));
}

async function write(sb: Sb, { head, to }: Change): Promise<boolean> {
  const from = head.delivery_message_status;
  const saved = await advanceSoGeneration(sb, head.doc_no, { delivery_message_status: to }, { version: Number(head.version ?? 1) });
  if (!saved.applied) return false;
  await recordSoAudit(sb, {
    docNo: head.doc_no, action: 'UPDATE_DETAILS', actorId: null, actorName: 'System (auto-allocate)',
    fieldChanges: [{ field: 'deliveryMessageStatus', from, to }],
    statusSnapshot: head.status, source: MARKED_BY,
    note: to === TO_SEND_POSTAGE ? 'Only accessories left and all in stock: ready for Postage Confirm' : 'No longer ready for Postage Confirm',
  });
  return true;
}

/**
 * Put "To Send Postage" on the SOs that can be asked for a postage address now, and take the system's own mark back from
 * those that cannot any more. Nothing is sent. `ready`: SOs whose goods still to deliver the allocation has just found all
 * accessories and all READY. An SO that got Postage Confirm already is left alone, and one someone saved meanwhile waits for
 * the next allocation. An earlier status that holds stock comes back as a blank: with its hold the SO would win the stock
 * again, be marked again and lose it again, at every allocation. Throws on a failed read.
 */
export async function syncToSendPostage(sb: Sb, ready: readonly string[]): Promise<{ marked: string[]; takenBack: string[] }> {
  const [candidates, marked] = await Promise.all([
    readAll<Head>(ready, 'the SOs', (batch, from, to) => scopeToCompanyId(sb.from('mfg_sales_orders').select(HEAD), HOUZS).in('doc_no', batch).order('doc_no').range(from, to)),
    paginateAll<Head>((from, to) => scopeToCompanyId(sb.from('mfg_sales_orders').select(HEAD), HOUZS).eq('delivery_message_status', TO_SEND_POSTAGE).order('doc_no').range(from, to)),
  ]);
  if (marked.error || marked.truncated) throw new Error('could not read the marked SOs');
  const open = candidates.filter((h) => !h.postage_converted_at && (h.delivery_message_status === TO_SEND_POSTAGE || canMarkOver(h.delivery_message_status, true)));
  const toSend = await goingByPost(sb, open);

  const lost = (marked.data ?? []).filter((h) => !toSend.has(h.doc_no));
  const found = open.filter((h) => toSend.has(h.doc_no) && h.delivery_message_status !== TO_SEND_POSTAGE);
  const [before, sent] = await Promise.all([statusBeforeSystemMark(sb, lost.map((h) => h.doc_no)), postageConfirmSent(sb, [...lost, ...found].map((h) => h.doc_no))]);
  const backTo = (docNo: string): string | null => {
    const earlier = before.get(docNo) ?? null;
    return customerMessaged(HOUZS, earlier, true) ? null : earlier;
  };
  const changes: Change[] = [
    ...lost.filter((h) => before.has(h.doc_no)).map((head) => ({ head, to: backTo(head.doc_no) })),
    ...found.map((head) => ({ head, to: TO_SEND_POSTAGE })),
  ].filter((change) => !sent.has(change.head.doc_no)).slice(0, MOST_MARKS);
  const saved = await mapBounded(changes, CALLS_AT_ONCE, async (change) => ({ change, ok: await write(sb, change) }));
  const done = (isMark: boolean) => saved.filter((s) => s.ok && (s.change.to === TO_SEND_POSTAGE) === isMark).map((s) => s.change.head.doc_no);
  return { marked: done(true), takenBack: done(false) };
}

/** For turning postage by SPX off: takes back every "To Send Postage" the system set, since the status counts as messaged while it is off. */
export async function takeBackSystemMarks(sb: Sb): Promise<void> {
  let batch: { takenBack: string[] };
  do batch = await syncToSendPostage(sb, []); while (batch.takenBack.length > 0);
}

/** `syncToSendPostage` at the end of an allocation that began with the switch at `postageOn`. Reads the switch again before and after marking: turned off meanwhile, no mark stays. */
export async function syncAfterAllocation(sb: Sb, postageOn: boolean, ready: readonly string[]): Promise<void> {
  const marking = postageOn && await postageIsOn(sb);
  await syncToSendPostage(sb, marking ? ready : []);
  if (marking && !(await postageIsOn(sb))) await takeBackSystemMarks(sb);
}
