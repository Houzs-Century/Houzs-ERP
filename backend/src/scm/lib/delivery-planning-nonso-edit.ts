import { scopeToAllowedCompanies, allowedCompaniesSql } from './companyScope';
import { dateOrNull } from './date-coerce';
import { assrLegGuardSql, ASSR_LEG_TIME_COL, ASSR_LEG_MSG_COL, ASSR_LEG_REMARK_COL, ASSR_LEG_AMEND_REASON_COL, ASSR_STATUS_PICK_SOURCE, ASSR_ACTUAL_COL, ASSR_CANCELLED_COL } from './assr-board-scope';
import { assrExtraMarkSql, assrExtraFieldSql, EXTRA_FIELD_COL } from './assr-extra-legs';
import { logActivity, transitionStage } from '../../services/assr';
import { sendCompletionSurvey } from '../../services/assrCompletionSurvey';
import { signalServiceCase } from '../../services/assrConnectSignals';
import { todayMyt } from './my-time';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Hono ctx / the untyped scm PostgREST client, as elsewhere in this route
type Ctx = any;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Sb = any;

export type EditResult = { status: 200 | 400 | 404 | 500; body: Record<string, unknown> };

const OK_FIELDS = { ok: true, written: { so: false, do: false }, do_id: null, so_doc_no: null, no_do_hint: null } as const;

export async function scheduleDpDate(c: Ctx, sb: Sb, id: string, scheduleDate: string | null | undefined): Promise<EditResult> {
  if (scheduleDate === undefined) {
    return { status: 400, body: { error: 'no_changes', reason: 'Only the date is editable here; assign crew on the trip.' } };
  }
  const { data: dpRow, error: dpErr } = await scopeToAllowedCompanies(
    sb.from('dp_orders').select('id, trip_id').eq('id', id), c,
  ).maybeSingle();
  if (dpErr) return { status: 500, body: { error: 'lookup_failed', reason: dpErr.message } };
  if (!dpRow) return { status: 404, body: { error: 'not_found' } };
  const newDate = dateOrNull(scheduleDate);
  const { error: upErr } = await scopeToAllowedCompanies(
    sb.from('dp_orders').update({ requested_date: newDate, updated_at: new Date().toISOString() }).eq('id', id), c,
  );
  if (upErr) return { status: 500, body: { error: 'update_failed', reason: upErr.message } };
  const tripId = ((dpRow as { trip_id?: string | null; tripId?: string | null }).trip_id
    ?? (dpRow as { tripId?: string | null }).tripId) ?? null;
  if (tripId && newDate) {
    await sb.from('trips').update({ trip_date: newDate, updated_at: new Date().toISOString() }).eq('id', tripId);
  }
  return { status: 200, body: { ok: true, dp: { id, requested_date: newDate } } };
}

/* The board's inline NON-SO field edits on a DP, service-case or project row: the
   MESSAGE status (dp + assr), the Time Slot (dp: on the order, owner 2026-10-31; assr:
   one column per leg, HC-0194), and the Remarks (all three). Each value present is
   whitelisted by the caller (the route) before this runs; the board sends one cell at a time. */
export async function writeNonSoFields(
  c: Ctx, sb: Sb, type: 'dp' | 'assr' | 'project', id: string,
  fields: { deliveryMessageStatus?: string | null; timeRange?: string | null; remark?: string | null; amendReason?: string | null; jobKind?: keyof typeof ASSR_LEG_TIME_COL; seq?: number },
): Promise<EditResult> {
  const { deliveryMessageStatus, timeRange, remark, amendReason, jobKind, seq } = fields;
  if (type === 'project') return writeProjectRemark(c, id, remark);
  const assrOnlyChange = type === 'assr' && amendReason !== undefined;
  if (deliveryMessageStatus === undefined && timeRange === undefined && remark === undefined && !assrOnlyChange) {
    return { status: 400, body: { error: 'no_changes', reason: 'Only the delivery message status, time slot, remarks and amend reason are editable here.' } };
  }
  const msg = deliveryMessageStatus === '' ? null : deliveryMessageStatus;
  const note = remark === '' ? null : remark;
  if (type === 'dp') {
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (deliveryMessageStatus !== undefined) patch.delivery_message_status = msg;
    if (timeRange !== undefined) patch.time_range = timeRange === '' ? null : timeRange;
    if (remark !== undefined) patch.remark = note;
    const { data, error } = await scopeToAllowedCompanies(
      sb.from('dp_orders').update(patch).eq('id', id), c,
    ).select('id').maybeSingle();
    if (error) return { status: 500, body: { error: 'update_failed', reason: error.message } };
    if (!data) return { status: 404, body: { error: 'not_found' } };
    return { status: 200, body: { ...OK_FIELDS } };
  }
  // A service case's message status and Time Slot are per leg (HC-0193, HC-0194), so the write names the leg.
  if (!jobKind) {
    return { status: 400, body: { error: 'job_kind_required', reason: 'A service-case message status, time slot or remark belongs to one job; send jobKind.' } };
  }
  const caseId = Number(id);
  if (!Number.isFinite(caseId)) return { status: 400, body: { error: 'bad_id', reason: 'assr id must be numeric' } };
  const legCase = await c.env.DB.prepare(assrLegGuardSql(c)).bind(caseId).first();
  if (!legCase) return { status: 404, body: { error: 'not_found' } };

  const occ = seq ?? 1;
  let legId: number | null = null;
  if (occ > 1) {
    const legRow = (await c.env.DB.prepare(
      `SELECT id FROM assr_case_legs WHERE assr_id = ? AND leg_type = ? AND seq = ? AND archived_at IS NULL`,
    ).bind(caseId, jobKind, occ).first()) as { id: number } | null;
    if (!legRow) return { status: 404, body: { error: 'not_found' } };
    legId = Number(legRow.id);
  }
  try {
    if (legId != null) {
      const pairs: Array<[(typeof EXTRA_FIELD_COL)[keyof typeof EXTRA_FIELD_COL], unknown]> = [];
      if (deliveryMessageStatus !== undefined) pairs.push([EXTRA_FIELD_COL.messageStatus, msg]);
      if (timeRange !== undefined) pairs.push([EXTRA_FIELD_COL.timeRange, timeRange === '' ? null : timeRange]);
      if (remark !== undefined) pairs.push([EXTRA_FIELD_COL.remark, note]);
      if (amendReason !== undefined) pairs.push([EXTRA_FIELD_COL.amendReason, amendReason === '' ? null : amendReason]);
      for (const [col, val] of pairs) {
        const res = await c.env.DB.prepare(assrExtraFieldSql(col)).bind(val, legId, caseId).run();
        if (!res.meta.changes) return { status: 404, body: { error: 'not_found' } };
      }
    } else {
      const sets: string[] = []; const binds: unknown[] = [];
      if (deliveryMessageStatus !== undefined) { sets.push(`${ASSR_LEG_MSG_COL[jobKind]} = ?`); binds.push(msg); }
      if (timeRange !== undefined) { sets.push(`${ASSR_LEG_TIME_COL[jobKind]} = ?`); binds.push(timeRange === '' ? null : timeRange); }
      if (remark !== undefined) { sets.push(`${ASSR_LEG_REMARK_COL[jobKind]} = ?`); binds.push(note); }
      if (amendReason !== undefined) { sets.push(`${ASSR_LEG_AMEND_REASON_COL[jobKind]} = ?`); binds.push(amendReason === '' ? null : amendReason); }
      const res = await c.env.DB.prepare(
        `UPDATE assr_cases SET ${sets.join(', ')}, updated_at = datetime('now')
          WHERE id = ? AND archived_at IS NULL`,
      ).bind(...binds, caseId).run();
      if (!res.meta.changes) return { status: 404, body: { error: 'not_found' } };
    }
    if (deliveryMessageStatus !== undefined) {
      const { error } = await sb.from('wa_message_log').insert({
        batch_id: crypto.randomUUID(),
        company_id: legCase.company_id ?? null,
        doc_no: occ > 1 ? `${legCase.assr_no}#${jobKind}#${occ}` : `${legCase.assr_no}#${jobKind}`,
        phone: '',
        payload: JSON.stringify({ status: msg }),
        http_code: null,
        success: true,
        error: null,
        source: ASSR_STATUS_PICK_SOURCE,
        created_by: c.get('user')?.id ?? null,
      });
      if (error) return { status: 500, body: { error: 'update_failed', reason: String(error.message).slice(0, 200) } };
    }
  } catch (e) {
    return { status: 500, body: { error: 'update_failed', reason: String((e as Error).message).slice(0, 200) } };
  }
  return { status: 200, body: { ...OK_FIELDS } };
}

/* Board per-leg status for one service-case leg (owner 2026-11-06), the dropdown's
   Delivered / Cancelled / — (pending):
     delivered -> stamp actual_* (leg shows DELIVERED), clear cancelled_*
     cancelled -> stamp cancelled_* (leg DROPS off the board), clear actual_*
     pending   -> clear both (leg back to pending)
   It records the step and otherwise stays leg-only. The ONE exception (G5, owner
   2026-12-10, Option A): the first-trip delivery leg marked Delivered closes the
   case exactly as a crew POD does, because the stage is still pending_delivery_service
   (the same guard advanceServiceCase uses). Every other leg/status/stage stays
   leg-only — closure is otherwise a separate ASSR-module action. The caller has
   already run assrLegGuardSql, so this re-reads nothing beyond that stage check —
   it writes + logs. Here (not in the router) to keep delivery-planning.ts under its
   size ceiling. */
export async function writeAssrLegStatus(
  c: Ctx, caseId: number, jobKind: keyof typeof ASSR_ACTUAL_COL, status: 'delivered' | 'cancelled' | 'pending', by: string,
): Promise<EditResult> {
  const today = todayMyt();
  const deliveredAt = status === 'delivered' ? today : null;
  const cancelledAt = status === 'cancelled' ? today : null;
  const action = status === 'delivered' ? 'leg_delivered' : status === 'cancelled' ? 'leg_cancelled' : 'leg_reopened';
  const verb = status === 'delivered' ? 'marked delivered' : status === 'cancelled' ? 'cancelled' : 'reopened';
  const closesCase = jobKind === 'delivery' && status === 'delivered';
  try {
    // company-scope: the case was admitted by the caller's assrLegGuardSql predicate;
    // read its stage now to mirror the crew-POD close (G5, owner 2026-12-10).
    const fresh = closesCase
      ? ((await c.env.DB.prepare(`SELECT stage FROM assr_cases WHERE id = ?`).bind(caseId).first()) as { stage: string | null } | null)
      : null;
    const stage = String(fresh?.stage ?? '');
    const res = await c.env.DB.prepare(
      `UPDATE assr_cases SET ${ASSR_ACTUAL_COL[jobKind]} = ?, ${ASSR_CANCELLED_COL[jobKind]} = ?, updated_at = datetime('now')
        WHERE id = ? AND archived_at IS NULL`,
    ).bind(deliveredAt, cancelledAt, caseId).run();
    if (!res.meta.changes) return { status: 404, body: { error: 'not_found' } };
    await logActivity(c.env, caseId, action, null, status === 'pending' ? null : today,
      `${jobKind} leg ${verb} on the Delivery Planning board by ${by}`, null, 'service');
    if (status === 'delivered') await signalServiceCase(c.env, caseId, 'leg_completed');
    if (closesCase && stage === 'pending_delivery_service') {
      const userId = Number(c.get('houzsUser')?.id) || 0;
      await transitionStage(c.env, caseId, 'completed', userId, 'Delivered on the board', undefined, c.get('sessionOrigin'));
      await sendCompletionSurvey(c.env, caseId, c.get('sessionOrigin'));
    }
  } catch (e) {
    return { status: 500, body: { error: 'update_failed', reason: String((e as Error).message).slice(0, 200) } };
  }
  return { status: 200, body: { ok: true, assr: { id: caseId, job_kind: jobKind, status, delivered_at: deliveredAt, cancelled_at: cancelledAt } } };
}

/* Same Delivered / Cancelled / pending dropdown for an EXTRA (2nd, 3rd ...) trip
   (owner 2026-12-08): writes the assr_case_legs row by id instead of the case
   columns. The caller has already company-checked the case (assrLegGuardSql) and
   resolved legId from (case, leg, seq). Never closes the case. */
export async function writeAssrExtraLegStatus(
  c: Ctx, caseId: number, legId: number, legLabel: string, status: 'delivered' | 'cancelled' | 'pending', by: string,
): Promise<EditResult> {
  const today = todayMyt();
  const deliveredAt = status === 'delivered' ? today : null;
  const cancelledAt = status === 'cancelled' ? today : null;
  const action = status === 'delivered' ? 'leg_delivered' : status === 'cancelled' ? 'leg_cancelled' : 'leg_reopened';
  const verb = status === 'delivered' ? 'marked delivered' : status === 'cancelled' ? 'cancelled' : 'reopened';
  try {
    const res = await c.env.DB.prepare(assrExtraMarkSql()).bind(deliveredAt, cancelledAt, legId, caseId).run();
    if (!res.meta.changes) return { status: 404, body: { error: 'not_found' } };
    await logActivity(c.env, caseId, action, null, status === 'pending' ? null : today,
      `${legLabel} leg ${verb} on the Delivery Planning board by ${by}`, null, 'service');
    if (status === 'delivered') await signalServiceCase(c.env, caseId, 'leg_completed');
  } catch (e) {
    return { status: 500, body: { error: 'update_failed', reason: String((e as Error).message).slice(0, 200) } };
  }
  return { status: 200, body: { ok: true, assr: { id: caseId, leg_id: legId, status, delivered_at: deliveredAt, cancelled_at: cancelledAt } } };
}

async function writeProjectRemark(c: Ctx, id: string, remark: string | null | undefined): Promise<EditResult> {
  if (remark === undefined) {
    return { status: 400, body: { error: 'no_changes', reason: 'Only the remarks are editable on a project row; edit the rest in Projects.' } };
  }
  const projectId = Number(id);
  if (!Number.isInteger(projectId)) return { status: 400, body: { error: 'bad_id', reason: 'project id must be numeric' } };
  try {
    const res = await c.env.DB.prepare(
      `UPDATE projects SET delivery_remark = ?, updated_at = datetime('now')
        WHERE id = ? AND archived_at IS NULL${allowedCompaniesSql(c)}`,
    ).bind(remark === '' ? null : remark, projectId).run();
    if (!res.meta.changes) return { status: 404, body: { error: 'not_found' } };
  } catch (e) {
    return { status: 500, body: { error: 'update_failed', reason: String((e as Error).message).slice(0, 200) } };
  }
  return { status: 200, body: { ...OK_FIELDS } };
}
