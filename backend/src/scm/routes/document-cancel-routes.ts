/* ----------------------------------------------------------------------------
   document-cancel-routes — the request + two-signature approval in front of
   cancelling a Sales Order or a Purchase Order, and the guard that makes the
   two existing cancel endpoints wait for it.

   THE OWNER, 2026-09-08: 「SO 和 PO 取消的话需要 approval 2 层 — 已经输入原因」,
   later that day 「只有 SO 需要 sales director approval, PO 不需要 … PO 只要
   Purchaser 一个审批」, and on 2026-09-09 「PO cancelled 不需要审批，只需要 remark
   原因取消」 — so a Sales Order takes two signatures and a Purchase Order takes
   NONE: its cancel carries the reason and runs on the spot
   (shared/document-cancel.ts APPROVAL_LEVELS, `isReasonOnly`). Nothing here
   counts signatures itself: every handler asks that table.

   WHAT IT MOUNTS (routes/../index.ts):

     Sales Order   (rides the scm.sales.orders area guard + migratedSoReadonly)
       GET  /mfg-sales-orders/:docNo/cancel-request            open + history
       POST /mfg-sales-orders/:docNo/cancel-request            { reason }
       POST /mfg-sales-orders/:docNo/cancel-request/approve    level derived from the row
       POST /mfg-sales-orders/:docNo/cancel-request/reject     { reason }
       POST /mfg-sales-orders/:docNo/cancel-request/withdraw

     Purchase Order (rides the scm.procurement.po area guard) — the same five
       under /mfg-purchase-orders/:id/cancel-request. Since 2026-09-09 the PO
       needs no approval, so RAISING one is refused (409 no_approval_needed)
       and only the GET survives in practice — it is what the History card
       reads to show WHY a purchase order was cancelled. The rows it reads are
       written by the guard below, not by the POST.

     Inbox          GET /cancel-requests?scope=open|all — both documents, this
                    company, newest first (coarse scm.access only: an inbox
                    spanning two areas cannot pick one of them)

     THE GUARD   `cancelApprovalGuard('SO')` on PATCH /mfg-sales-orders/:docNo/status
                 and `cancelApprovalGuard('DO')` on PATCH
                 /delivery-orders-mfg/:id/status (both only when the body asks for
                 CANCELLED — `asksToCancel`), and `cancelApprovalGuard('PO')` on
                 PATCH /mfg-purchase-orders/:id/cancel.

                 On a document that takes signatures it refuses with
                 `cancel_approval_required` unless an APPROVED request is on the
                 document, lets the existing handler run, and on a 2xx stamps
                 that request EXECUTED.

                 On a REASON-ONLY document (the PO, and the DO since 2026-09-14)
                 there is no request to wait for, so the guard is what makes the
                 reason mandatory: it reads `{ reason }` off the cancel's own
                 body, refuses 400 `reason_required` without one, and on a 2xx
                 writes the EXECUTED ledger row and the document's history row
                 itself. Putting it here rather than in the handler is what makes
                 it unskippable — every screen and a script reach the same PATCH.

                 The cancel handlers are NOT edited: mfg-sales-orders.ts,
                 mfg-purchase-orders.ts and delivery-orders-mfg.ts sit on or past
                 their size ceilings, and a middleware at the mount is the same
                 position the write freeze and the migrated-SO lock occupy — a
                 document-level rule beside the module-level ones, not buried in
                 a route file.

   WHY THE APPROVE DOES NOT CANCEL. Level 2's approve marks the request
   APPROVED and answers `{ execute: true }`; the client then calls the
   document's own cancel route, exactly as the Cancel button always has. The
   cancel keeps every guard it had (downstream lock, version CAS, PWP vouchers,
   customer credit, AutoCount outbox) and this module never re-implements one
   of them. If that call is refused — a Delivery Order was raised while the
   request waited — the request stays APPROVED, the document says so, and
   "Cancel now" retries it. An approval that silently became a cancel with the
   guards skipped would be the worse design.

   IDENTITY. requested_by / l1_by / l2_by are public.users.id of the REAL caller
   (`houzsUser`), never c.get('user').id — the SCM bridge pins that to one
   system staff uuid for everybody, which is how mfg_so_audit_log came to name
   the same actor on every row. Two people have to sign here; the rows must be
   able to tell them apart.
   ---------------------------------------------------------------------------- */

import { Hono } from 'hono';
import type { Context, MiddlewareHandler, Next } from 'hono';
import { supabaseAuth } from '../middleware/auth';
import type { Env, Variables } from '../env';
import { hasHouzsPerm, canViewAllSalesOrders } from '../lib/houzs-perms';
import { salesDocOutOfScope, resolveSalesScopeIds, readSoOwnership, soOwnedInScope } from '../lib/salesScope';
import { subtreeUserIds } from '../../services/orgScope';
import {
  NOT_THIS_COMPANY,
  activeCompanyId,
  requireActiveCompanyId,
  scopeToCompany,
  scopeToCompanyId,
} from '../lib/companyScope';
import { doHasDownstream, poHasDownstream, soHasDownstream } from '../lib/downstream-lock';
import { readSoRefs, readSoRefsByDoId } from '../lib/so-ref-lookup';
import { recordSoAudit } from '../lib/so-audit';
import { recordEntityAudit } from '../lib/entity-audit';
import { approveRefundsWithCancel } from '../lib/refund-request';
import { notifyCancelRequest } from '../../services/cancelRequestNotify';
import { hasPermission } from '../../services/permissions';
import { getSupabaseService } from '../../db/supabase';
import {
  OPEN_CANCEL_STATUSES,
  approvalRefusal,
  approveKeysFor,
  asksToCancel,
  cancelNeedsApproval,
  cancelRequestRefusal,
  executionRefusal,
  isFinalLevel,
  isOpenCancelStatus,
  isReasonOnly,
  levelsFor,
  readReason,
  readRemark,
  rejectRefusal,
  statusAfterApproval,
  withdrawRefusal,
  type CancelDocType,
  type CancelRequestLike,
  type Signer,
} from '../shared/document-cancel';

export const CANCEL_REQUESTS_TABLE = 'document_cancel_requests';

type DocConfig = {
  table: string;
  keyColumn: string;
  param: string;
  numberColumn: string;
  extraSelect: string;
  statusRoute: boolean;
  entityType: 'PURCHASE_ORDER' | 'DELIVERY_ORDER' | null;
  handlerRecordsCancel: boolean;
};

const DOCS: Record<CancelDocType, DocConfig> = {
  SO: { table: 'mfg_sales_orders', keyColumn: 'doc_no', param: 'docNo', numberColumn: 'doc_no', extraSelect: ', salesperson_id', statusRoute: true, entityType: null, handlerRecordsCancel: true },
  PO: { table: 'purchase_orders', keyColumn: 'id', param: 'id', numberColumn: 'po_number', extraSelect: '', statusRoute: false, entityType: 'PURCHASE_ORDER', handlerRecordsCancel: true },
  DO: { table: 'delivery_orders', keyColumn: 'id', param: 'id', numberColumn: 'do_number', extraSelect: '', statusRoute: true, entityType: 'DELIVERY_ORDER', handlerRecordsCancel: false },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the SCM routers share one loosely-typed Hono context; see document-hold-route.ts
type AnyCtx = any;

const nowIso = () => new Date().toISOString();

/* READS BOTH IDENTITIES, IN THIS ORDER, AND THE ORDER IS THE WHOLE POINT.
   `cancelApprovalGuard` / `cancelExecutionBypass` are mounted at the SCM level
   (`scm.use("/mfg-purchase-orders/:id/cancel", …)`, scm/index.ts), which runs
   BEFORE the sub-router's own `supabaseAuth` — so at that moment `houzsUser`
   does not exist yet and the REAL Houzs user is still sitting in `user`. Reading
   only `houzsUser` there resolved to null and answered
   403 `caller_unknown` to everybody: purchasing could not cancel a purchase
   order at all (owner 2026-09-10, `docs/bugs/0770`).

   write-freeze.ts's `callerBypasses` records this identical trap from
   2026-08-11 and solves it the same way; `hasHouzsPerm` (lib/houzs-perms.ts)
   already dual-reads too. This function was the one that did not.

   THE MODULE HEADER'S IDENTITY RULE IS NOT RELAXED. After the bridge, `user` is
   the pinned scm.staff identity — one uuid for everybody — and using it as an
   actor id is exactly how `mfg_so_audit_log` came to name the same person on
   every row. So `user` is accepted ONLY while it is still the Houzs shape: a
   numeric `public.users.id`. The staff uuid fails that test, so after the
   bridge this falls through to null and the caller_unknown refusal stands —
   pinned by the second test in the mount-order block of the suite. */
const houzsIdentityOf = (c: AnyCtx): { id: number | null; name: string | null } => {
  const hu = c.get('houzsUser');
  if (hu?.id != null) return { id: Number(hu.id), name: hu.name ?? null };
  const pre = c.get('user') as { id?: unknown; name?: unknown } | undefined;
  const id = Number(pre?.id);
  return Number.isInteger(id) && id > 0
    ? { id, name: (pre?.name as string | null | undefined) ?? null }
    : { id: null, name: null };
};

const actorOf = (c: AnyCtx): { id: number | null; name: string | null } => houzsIdentityOf(c);

const signerOf = (c: AnyCtx): Signer => ({
  userId: houzsIdentityOf(c).id,
  holds: (perm) => hasHouzsPerm(c, perm),
});

type DocRow = { key: string; number: string; status: string };

async function loadDoc(c: AnyCtx, docType: CancelDocType, key: string): Promise<{ ok: true; doc: DocRow; companyId: number } | { ok: false; res: Response }> {
  const cfg = DOCS[docType];
  const co = requireActiveCompanyId(c);
  if (!co.ok) return { ok: false, res: c.json(co.refusal, 409) };
  const sb = c.get('supabase');
  const { data, error } = await scopeToCompanyId(
    sb.from(cfg.table).select(`${cfg.keyColumn}, ${cfg.numberColumn}, status${cfg.extraSelect}`).eq(cfg.keyColumn, key),
    co.companyId,
  ).maybeSingle();
  if (error) return { ok: false, res: c.json({ error: 'load_failed', reason: error.message }, 500) };
  if (!data) return { ok: false, res: c.json(NOT_THIS_COMPANY, 404) };
  if (docType === 'SO' && !canViewAllSalesOrders(c)) {
    const sp = (data as { salesperson_id?: number | string | null }).salesperson_id;
    if (await salesDocOutOfScope(sb, c.env, c.get('houzsUser')?.id, false, sp)) {
      return { ok: false, res: c.json(NOT_THIS_COMPANY, 404) };
    }
  }
  const row = data as Record<string, unknown>;
  return {
    ok: true,
    companyId: co.companyId,
    doc: { key: String(row[cfg.keyColumn]), number: String(row[cfg.numberColumn] ?? row[cfg.keyColumn]), status: String(row.status ?? '') },
  };
}

type OpenRequestRow = CancelRequestLike & {
  id: string;
  reason?: string | null;
  requested_by_name?: string | null;
  [column: string]: unknown;
};

async function loadOpenRequest(sb: AnyCtx, docType: CancelDocType, key: string, companyId: number): Promise<OpenRequestRow | null> {
  const { data, error } = await sb
    .from(CANCEL_REQUESTS_TABLE)
    .select('*')
    .eq('company_id', companyId)
    .eq('doc_type', docType)
    .eq('doc_key', key)
    .in('status', [...OPEN_CANCEL_STATUSES])
    .order('requested_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data ?? null) as OpenRequestRow | null;
}

async function audit(c: AnyCtx, docType: CancelDocType, doc: DocRow, action: 'SUBMIT_FOR_APPROVAL' | 'APPROVE' | 'REJECT' | 'WITHDRAW_FROM_APPROVAL' | 'CANCEL', note: string, cancelledFrom: string | null) {
  const sb = c.get('supabase');
  const actor = actorOf(c);
  const entityType = DOCS[docType].entityType;
  if (entityType == null) {
    await recordSoAudit(sb, {
      docNo: doc.key,
      action: `CANCEL_${action}`,
      actorId: c.get('user')?.id ?? null,
      actorName: actor.name,
      statusSnapshot: doc.status,
      note,
    });
    return;
  }
  await recordEntityAudit(sb, {
    entityType,
    entityId: doc.key,
    entityDocNo: doc.number,
    action,
    actor: { id: actor.id, name: actor.name, email: c.get('houzsUser')?.email ?? null },
    companyId: activeCompanyId(c) ?? null,
    ...(cancelledFrom == null
      ? { statusSnapshot: doc.status }
      : { statusSnapshot: 'CANCELLED', fieldChanges: [{ field: 'status', from: cancelledFrom, to: 'CANCELLED' }] }),
    note: `Cancellation: ${note}`,
  });
}


export function getCancelRequestHandler(docType: CancelDocType) {
  return async (c: AnyCtx) => {
    const loaded = await loadDoc(c, docType, c.req.param(DOCS[docType].param));
    if (!loaded.ok) return loaded.res;
    const sb = c.get('supabase');
    const { data, error } = await sb
      .from(CANCEL_REQUESTS_TABLE)
      .select('*')
      .eq('company_id', loaded.companyId)
      .eq('doc_type', docType)
      .eq('doc_key', loaded.doc.key)
      .order('requested_at', { ascending: false })
      .limit(20);
    if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
    const rows = (data ?? []) as Array<Record<string, unknown>>;
    const open = rows.find((r) => isOpenCancelStatus(String(r.status))) ?? null;
    return c.json({ open, history: rows, needsApproval: cancelNeedsApproval(docType, loaded.doc.status) });
  };
}

export function requestCancelHandler(docType: CancelDocType) {
  return async (c: AnyCtx) => {
    let body: { reason?: unknown } = {};
    try { body = (await c.req.json()) ?? {}; } catch { return c.json({ error: 'invalid_json' }, 400); }
    const reason = readReason(body.reason);
    if (!reason.ok) return c.json(reason.refusal, 400);

    const loaded = await loadDoc(c, docType, c.req.param(DOCS[docType].param));
    if (!loaded.ok) return loaded.res;
    const { doc, companyId } = loaded;

    const why = cancelRequestRefusal(docType, doc.status);
    if (why) return c.json(why, 409);

    const sb = c.get('supabase');
    const locked = docType === 'SO' ? await soHasDownstream(sb, doc.key)
      : docType === 'PO' ? await poHasDownstream(sb, doc.key) : await doHasDownstream(sb, doc.key);
    if (locked) return c.json(locked, 409);

    if (await loadOpenRequest(sb, docType, doc.key, companyId)) {
      return c.json({ error: 'cancel_request_open', message: 'A cancellation request is already open on this document.' }, 409);
    }

    const actor = actorOf(c);
    if (actor.id == null) return c.json({ error: 'caller_unknown', message: 'Could not identify who is raising this request.' }, 403);
    const { data: created, error } = await sb
      .from(CANCEL_REQUESTS_TABLE)
      .insert({
        company_id: companyId,
        doc_type: docType,
        doc_key: doc.key,
        doc_number: doc.number,
        doc_status_at_request: doc.status,
        status: 'REQUESTED',
        reason: reason.reason,
        requested_by: actor.id,
        requested_by_name: actor.name,
        requested_at: nowIso(),
      })
      .select('*')
      .single();
    if (error) {
      const dup = /uq_document_cancel_request_open|duplicate key/i.test(String(error.message ?? ''));
      return dup
        ? c.json({ error: 'cancel_request_open', message: 'A cancellation request is already open on this document.' }, 409)
        : c.json({ error: 'create_failed', reason: error.message }, 500);
    }

    await audit(c, docType, doc, 'SUBMIT_FOR_APPROVAL', reason.reason, null);
    await notifyCancelRequest(c.env, 'raised', {
      requestId: String((created as { id?: unknown }).id ?? '') || null,
      docType, docNumber: doc.number, reason: reason.reason, companyId,
      requesterUserId: actor.id, requesterName: actor.name, actorUserId: actor.id,
    });
    return c.json({ request: created }, 201);
  };
}

export function approveCancelHandler(docType: CancelDocType) {
  return async (c: AnyCtx) => {
    let body: { remark?: unknown } = {};
    const raw = await c.req.text();
    if (raw.trim()) {
      try { body = JSON.parse(raw) ?? {}; } catch { return c.json({ error: 'invalid_json' }, 400); }
    }
    const remark = readRemark(body.remark);
    if (!remark.ok) return c.json(remark.refusal, 400);

    const loaded = await loadDoc(c, docType, c.req.param(DOCS[docType].param));
    if (!loaded.ok) return loaded.res;
    const { doc, companyId } = loaded;
    const sb = c.get('supabase');

    const open = await loadOpenRequest(sb, docType, doc.key, companyId);
    if (!open) return c.json({ error: 'no_open_request', message: 'There is no open cancellation request on this document.' }, 404);

    const verdict = approvalRefusal(open, signerOf(c));
    if ('refusal' in verdict) {
      const { httpStatus, ...refusal } = verdict.refusal;
      return c.json(refusal, httpStatus);
    }
    const { level } = verdict;
    const actor = actorOf(c);
    const at = nowIso();
    const final = isFinalLevel(docType, level);
    const patch: Record<string, unknown> = { status: statusAfterApproval(docType, level), updated_at: at };
    patch[`l${level}_by`] = actor.id;
    patch[`l${level}_by_name`] = actor.name;
    patch[`l${level}_at`] = at;
    patch[`l${level}_remark`] = remark.remark;

    const { data: updated, error } = await sb
      .from(CANCEL_REQUESTS_TABLE)
      .update(patch)
      .eq('id', open.id)
      .eq('status', open.status)
      .select('*')
      .maybeSingle();
    if (error) return c.json({ error: 'approve_failed', reason: error.message }, 500);
    if (!updated) return c.json({ error: 'stale', message: 'This request changed while you were looking at it — reload and try again.' }, 409);

    const signed = `level ${level} of ${levelsFor(docType)} approved`;
    await audit(c, docType, doc, 'APPROVE', remark.remark ? `${signed} — ${remark.remark}` : signed, null);
    await notifyCancelRequest(c.env, final ? 'approved' : 'level1', {
      requestId: String(open.id ?? '') || null,
      docType, docNumber: doc.number, reason: String(open.reason ?? ''), remark: remark.remark, companyId,
      requesterUserId: Number(open.requested_by) || null, requesterName: (open.requested_by_name as string | null) ?? null,
      actorUserId: actor.id, actorName: actor.name,
    });
    return c.json({ request: updated, execute: final });
  };
}

export function rejectCancelHandler(docType: CancelDocType) {
  return async (c: AnyCtx) => {
    let body: { reason?: unknown } = {};
    try { body = (await c.req.json()) ?? {}; } catch { return c.json({ error: 'invalid_json' }, 400); }
    const reason = readReason(body.reason);
    if (!reason.ok) return c.json(reason.refusal, 400);

    const loaded = await loadDoc(c, docType, c.req.param(DOCS[docType].param));
    if (!loaded.ok) return loaded.res;
    const { doc, companyId } = loaded;
    const sb = c.get('supabase');

    const open = await loadOpenRequest(sb, docType, doc.key, companyId);
    if (!open) return c.json({ error: 'no_open_request', message: 'There is no open cancellation request on this document.' }, 404);
    const refusal = rejectRefusal(open, signerOf(c));
    if (refusal) { const { httpStatus, ...rest } = refusal; return c.json(rest, httpStatus); }

    const actor = actorOf(c);
    const at = nowIso();
    const { data: updated, error } = await sb
      .from(CANCEL_REQUESTS_TABLE)
      .update({ status: 'REJECTED', rejected_by: actor.id, rejected_by_name: actor.name, rejected_at: at, reject_reason: reason.reason, updated_at: at })
      .eq('id', open.id)
      .eq('status', open.status)
      .select('*')
      .maybeSingle();
    if (error) return c.json({ error: 'reject_failed', reason: error.message }, 500);
    if (!updated) return c.json({ error: 'stale', message: 'This request changed while you were looking at it — reload and try again.' }, 409);

    await audit(c, docType, doc, 'REJECT', reason.reason, null);
    await notifyCancelRequest(c.env, 'rejected', {
      requestId: String(open.id ?? '') || null,
      docType, docNumber: doc.number, reason: reason.reason, companyId,
      requesterUserId: Number(open.requested_by) || null, requesterName: (open.requested_by_name as string | null) ?? null,
      actorUserId: actor.id, actorName: actor.name,
    });
    return c.json({ request: updated });
  };
}

export function withdrawCancelHandler(docType: CancelDocType) {
  return async (c: AnyCtx) => {
    const loaded = await loadDoc(c, docType, c.req.param(DOCS[docType].param));
    if (!loaded.ok) return loaded.res;
    const { doc, companyId } = loaded;
    const sb = c.get('supabase');

    const open = await loadOpenRequest(sb, docType, doc.key, companyId);
    if (!open) return c.json({ error: 'no_open_request', message: 'There is no open cancellation request on this document.' }, 404);
    const refusal = withdrawRefusal(open, signerOf(c));
    if (refusal) { const { httpStatus, ...rest } = refusal; return c.json(rest, httpStatus); }

    const at = nowIso();
    const { data: updated, error } = await sb
      .from(CANCEL_REQUESTS_TABLE)
      .update({ status: 'WITHDRAWN', updated_at: at })
      .eq('id', open.id)
      .eq('status', open.status)
      .select('*')
      .maybeSingle();
    if (error) return c.json({ error: 'withdraw_failed', reason: error.message }, 500);
    if (!updated) return c.json({ error: 'stale', message: 'This request changed while you were looking at it — reload and try again.' }, 409);

    await audit(c, docType, doc, 'WITHDRAW_FROM_APPROVAL', 'request withdrawn', null);
    return c.json({ request: updated });
  };
}

/** GET /cancel-requests?scope=open|all — the inbox, both documents. */
export const listCancelRequestsHandler = async (c: AnyCtx) => {
  const sb = c.get('supabase');
  const scope = String(c.req.query('scope') ?? 'open');
  let q = sb.from(CANCEL_REQUESTS_TABLE).select('*');
  if (scope !== 'all') q = q.in('status', [...OPEN_CANCEL_STATUSES]);
  const { data, error } = await scopeToCompany(q, c).order('requested_at', { ascending: false }).limit(500);
  if (error) return c.json({ error: 'load_failed', reason: error.message }, 500);
  let rows = (data ?? []) as Array<{ doc_type: string; doc_key: string; requested_by?: number | null }>;
  const scopeIds = await resolveSalesScopeIds(sb, c.env, c.get('houzsUser')?.id, canViewAllSalesOrders(c));
  if (scopeIds && rows.some((r) => r.doc_type === 'SO')) {
    const hu = c.get('houzsUser')?.id;
    const userIds = new Set(hu == null ? [] : await subtreeUserIds(c.env, Number(hu)));
    const owned = await readSoOwnership(sb, [...new Set(rows.filter((r) => r.doc_type === 'SO').map((r) => r.doc_key))], (sq) => scopeToCompany(sq, c));
    if (owned.error) return c.json({ error: 'load_failed', reason: owned.error }, 500);
    rows = rows.filter((r) => r.doc_type !== 'SO'
      || (r.requested_by != null && userIds.has(Number(r.requested_by)))
      || soOwnedInScope(scopeIds, owned.byDoc.get(r.doc_key)));
  }
  /* The Sales Order's own customer reference (owner 2026-09-24: 「为什么 ref 不会
     出现?每个 SO 都会有的」). A cancellation request shows in the SO Amendment
     queue beside the amendments, and that queue's Reference column was blank on
     every cancellation row because this endpoint sent the document NUMBER and
     nothing else about the order.

     Sent RAW (`ref`, `customer_so_no`) exactly as GET /so-amendments sends it,
     so the frontend resolves both kinds of row through the one display rule
     (salesOrderRefOf) and two rows for the same order can never disagree. SO rows,
     and a DO's source order below; a PO has no single order. A failed read FAILS the
     list, like the main read: a blank column would claim the order has no
     reference, which a failed read does not know. */
  const inCompany = (sq: Parameters<typeof scopeToCompany>[0]) => scopeToCompany(sq, c);
  const soRefs = await readSoRefs(sb, rows.filter((r) => r.doc_type === 'SO').map((r) => r.doc_key), inCompany);
  if (soRefs.error) return c.json({ error: 'load_failed', reason: soRefs.error }, 500);
  /* Owner 2026-09-25: every search finds a record by its SO's reference. */
  const doRefs = await readSoRefsByDoId(sb, rows.filter((r) => r.doc_type === 'DO').map((r) => r.doc_key), inCompany);
  if (doRefs.error) return c.json({ error: 'load_failed', reason: doRefs.error }, 500);
  const requests = rows.map((r) => {
    const so = r.doc_type === 'SO' ? soRefs.byDoc.get(r.doc_key) : r.doc_type === 'DO' ? doRefs.byDoId.get(r.doc_key) : undefined;
    return { ...r, doc_ref: so?.ref ?? null, doc_customer_so_no: so?.customer_so_no ?? null };
  });
  return c.json({ requests });
};



/** Mounted at /mfg-sales-orders — same prefix, same area guard as the SO router. */
export const soCancelRequests = new Hono<{ Bindings: Env; Variables: Variables }>();
soCancelRequests.use('*', supabaseAuth);
soCancelRequests.get('/:docNo/cancel-request', getCancelRequestHandler('SO'));
soCancelRequests.post('/:docNo/cancel-request', requestCancelHandler('SO'));
soCancelRequests.post('/:docNo/cancel-request/approve', approveCancelHandler('SO'));
soCancelRequests.post('/:docNo/cancel-request/reject', rejectCancelHandler('SO'));
soCancelRequests.post('/:docNo/cancel-request/withdraw', withdrawCancelHandler('SO'));

/** Mounted at /mfg-purchase-orders — same prefix, same area guard as the PO router. */
export const poCancelRequests = new Hono<{ Bindings: Env; Variables: Variables }>();
poCancelRequests.use('*', supabaseAuth);
poCancelRequests.get('/:id/cancel-request', getCancelRequestHandler('PO'));
poCancelRequests.post('/:id/cancel-request', requestCancelHandler('PO'));
poCancelRequests.post('/:id/cancel-request/approve', approveCancelHandler('PO'));
poCancelRequests.post('/:id/cancel-request/reject', rejectCancelHandler('PO'));
poCancelRequests.post('/:id/cancel-request/withdraw', withdrawCancelHandler('PO'));

/** Mounted at /cancel-requests. */
export const cancelRequestsInbox = new Hono<{ Bindings: Env; Variables: Variables }>();
cancelRequestsInbox.use('*', supabaseAuth);
cancelRequestsInbox.get('/', listCancelRequestsHandler);


/** The document's cancel-request detail is readable by any scm.access holder:
 *  the area guard's `openReadPaths` matches on this suffix. A level-1 Sales
 *  Director signs Purchase Order cancellations without holding the procurement
 *  area, and the card on the document has to load for them first. What it
 *  shows — the reason, who raised it, who signed — is the approval itself. */
export const CANCEL_REQUEST_OPEN_READ_PATH = '/cancel-request';

const APPROVER_VERB = /\/cancel-request\/(approve|reject|withdraw)$/;

type GuardCtx = {
  req: { method: string; path: string };
  get: (k: 'user' | 'houzsUser' | 'cancelExecutionAdmitted') => unknown;
};

export function cancelApproverWriteBypass(docType: CancelDocType) {
  return (c: GuardCtx): boolean => {
    if (c.req.method.toUpperCase() !== 'POST' || !APPROVER_VERB.test(c.req.path)) return false;
    return callerHoldsApproveKey(c, docType);
  };
}

function callerHoldsApproveKey(c: Pick<GuardCtx, 'get'>, docType: CancelDocType): boolean {
  const u = (c.get('houzsUser') ?? c.get('user')) as { permissions_set?: Set<string>; permissions?: string[] } | undefined;
  const granted = u?.permissions_set ?? u?.permissions ?? [];
  return approveKeysFor(docType).some((k) => hasPermission(granted, k));
}

/**
 * The area guard's `writeBypass` for the two document mounts: the approver
 * verbs on the request (above), PLUS the one cancel write that
 * `cancelApprovalGuard` — mounted before the area guard — has already found to
 * be the execution of an APPROVED request by a holder of the document's
 * approve key (`cancelExecutionAdmitted`). Nothing else on the prefix.
 */
export function cancelExecutionBypass(docType: CancelDocType) {
  const approver = cancelApproverWriteBypass(docType);
  return (c: GuardCtx): boolean => c.get('cancelExecutionAdmitted') === true || approver(c);
}


async function reasonOnlyCancel(
  c: Context<{ Bindings: Env; Variables: Variables }>,
  docType: CancelDocType,
  key: string,
  companyId: number,
  next: Next,
): Promise<Response | void> {
  let body: { reason?: unknown } = {};
  try { body = ((await c.req.json()) as { reason?: unknown } | null) ?? {}; } catch { body = {}; }
  const reason = readReason(body.reason);
  if (!reason.ok) return c.json(reason.refusal, 400);

  const actor = actorOf(c as AnyCtx);
  if (actor.id == null) {
    return c.json({ error: 'caller_unknown', message: 'Could not identify who is cancelling this document.' }, 403);
  }

  const cfg = DOCS[docType];
  const sb = (c as AnyCtx).get('supabase') ?? getSupabaseService(c.env);
  const { data: docRow, error: docErr } = await scopeToCompanyId(
    sb.from(cfg.table).select(`${cfg.numberColumn}, status`).eq(cfg.keyColumn, key),
    companyId,
  ).maybeSingle();
  if (docErr) return c.json({ error: 'load_failed', reason: docErr.message }, 500);
  const before = (docRow ?? null) as Record<string, unknown> | null;

  await next();
  if (!c.res.ok || !before) return;
  /* Both cancel handlers ANSWER 200 on a document that is already cancelled —
     they echo the cancelled state rather than refuse. Nothing was cancelled by
     this call, so nothing is recorded: a second tab must not leave a second
     "cancelled because" naming a reason that changed nothing (docs/bugs/0894-cancelling-an-already-cancelled-purchase-order-recorded-a-se.md). */
  if (String(before.status ?? '').toUpperCase() === 'CANCELLED') return;

  const at = nowIso();
  const doc = { key, number: String(before[cfg.numberColumn] ?? key), status: String(before.status ?? '') };
  await audit(c as AnyCtx, docType, doc, 'CANCEL', reason.reason, cfg.handlerRecordsCancel ? null : doc.status);
  const { error } = await sb.from(CANCEL_REQUESTS_TABLE).insert({
    company_id: companyId,
    doc_type: docType,
    doc_key: key,
    doc_number: doc.number,
    doc_status_at_request: doc.status,
    status: 'EXECUTED',
    reason: reason.reason,
    requested_by: actor.id,
    requested_by_name: actor.name,
    requested_at: at,
    executed_by: actor.id,
    executed_at: at,
  });
  if (error) console.error('[cancel-guard] reason-only ledger row failed', { docType, key, error: error.message });
}

/**
 * Middleware for the existing cancel endpoints. Passes everything that is not a
 * cancel straight through (the SO and DO status routes carry every other
 * transition too), passes a DRAFT through (discarded, never approved), and
 * otherwise refuses unless the document carries an APPROVED request. After the
 * handler answers 2xx the request is stamped EXECUTED — by the guard, because
 * the handler is the one file this feature deliberately does not edit.
 *
 * It answers nothing the handler would answer better: an unresolved company or
 * an unknown document falls through so the handler's own 409/404 stands.
 */
export function cancelApprovalGuard(docType: CancelDocType): MiddlewareHandler<{ Bindings: Env; Variables: Variables }> {
  const cfg = DOCS[docType];
  return async (c: Context<{ Bindings: Env; Variables: Variables }>, next: Next) => {
    if (c.req.method.toUpperCase() !== 'PATCH') return next();
    if (cfg.statusRoute) {
      let body: { status?: unknown } = {};
      try { body = ((await c.req.json()) as { status?: unknown } | null) ?? {}; } catch { return next(); }
      if (!asksToCancel(body.status)) return next();
    }
    const key = (c.req.param() as Record<string, string | undefined>)[cfg.param];
    if (!key) return next();
    const co = requireActiveCompanyId(c as AnyCtx);
    if (!co.ok) return next();
    if (isReasonOnly(docType)) return reasonOnlyCancel(c, docType, key, co.companyId, next);
    const sb = (c as AnyCtx).get('supabase') ?? getSupabaseService(c.env);
    const { data: doc, error: docErr } = await scopeToCompanyId(sb.from(cfg.table).select('status').eq(cfg.keyColumn, key), co.companyId).maybeSingle();
    if (docErr) return c.json({ error: 'load_failed', reason: docErr.message }, 500);
    if (!doc) return next();
    if (!cancelNeedsApproval(docType, (doc as { status?: string }).status)) return next();

    const open = await loadOpenRequest(sb, docType, key, co.companyId);
    const refusal = executionRefusal(docType, open);
    if (refusal) return c.json(refusal, 403);

    if (callerHoldsApproveKey(c, docType)) c.set('cancelExecutionAdmitted', true);

    await next();

    if (c.res.ok && open) {
      const at = nowIso();
      await sb
        .from(CANCEL_REQUESTS_TABLE)
        .update({ status: 'EXECUTED', executed_at: at, executed_by: actorOf(c).id, updated_at: at })
        .eq('id', open.id)
        .eq('status', 'APPROVED');
      if (docType === 'SO') await approveRefundsOfCancelledOrder(c, sb, co.companyId, key, open);
    }
  };
}

async function approveRefundsOfCancelledOrder(c: GuardCtx, sb: AnyCtx, companyId: number, docNo: string, open: OpenRequestRow): Promise<void> {
  const signerId = open.l2_by == null ? null : Number(open.l2_by);
  const signature = {
    userId: Number.isFinite(signerId) ? signerId : null,
    name: (open.l2_by_name as string | null | undefined) ?? null,
    at: String(open.l2_at ?? nowIso()),
  };
  const actor = (c.get('houzsUser') ?? null) as { id?: number | null; name?: string | null; email?: string | null } | null;
  const done = await approveRefundsWithCancel(sb, { companyId, docNo, signature, actor });
  if (!done.ok) console.error('[cancel-guard] order cancelled, its refund requests still wait for the approval button', { docNo, reason: done.reason });
}
