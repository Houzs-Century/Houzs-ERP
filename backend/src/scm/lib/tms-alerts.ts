import type { getSupabaseService } from '../../db/supabase';
import { itAlertRecipients } from '../../services/jobFailureAlerts';
import { postPersonalNoticeOnce } from '../../services/personalNotice';
import type { Env } from '../env';
import { sha256Hex } from '../shared/pos-backup-crypto';
import { scopeToCompanyId } from './companyScope';
import { problemRecipients } from './delivery-problems';
import { postageIsOn } from './postage-switch';
import { isUuid } from './tms-postage-drafts-parse';

type Sb = ReturnType<typeof getSupabaseService>;

const KINDS = ['COURIER_PROBLEM', 'UNKNOWN_STATUS_CODE', 'CREATE_FAILED'] as const;

/** The contract's `AlertRequest`. */
export type TmsAlert = { kind: (typeof KINDS)[number]; doId: string | null; title: string; body: string; dedupeKey: string };

/** The contract's `AlertResult`. */
export type TmsAlertResult = { sent: boolean; alreadySent: boolean };

export const TMS_ALERT_SOURCE = 'tms_alert';

const textWithin = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && [...v].length <= max;

/** The body of contract endpoint 8. */
export function parseTmsAlert(body: unknown): { ok: true; alert: TmsAlert } | { ok: false; message: string } {
  const raw = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const kind = KINDS.find((k) => k === raw.kind);
  if (!kind) return { ok: false, message: `kind must be one of ${KINDS.join(', ')}` };
  const { title, body: text, dedupeKey, doId } = raw;
  if (doId === undefined ? kind !== 'CREATE_FAILED' : !isUuid(doId)) return { ok: false, message: 'doId is missing or not a UUID' };
  if (!textWithin(title, 200)) return { ok: false, message: 'title must be 1 to 200 characters' };
  if (!textWithin(text, 2000)) return { ok: false, message: 'body must be 1 to 2000 characters' };
  if (!textWithin(dedupeKey, 200)) return { ok: false, message: 'dedupeKey must be 1 to 200 characters' };
  return { ok: true, alert: { kind, doId: typeof doId === 'string' ? doId.toLowerCase() : null, title, body: text, dedupeKey } };
}

/** The notice's primary key: one per company and `dedupeKey`. */
export async function tmsAlertNoticeId(companyId: number, dedupeKey: string): Promise<string> {
  return `tms-${await sha256Hex(`${companyId}:${dedupeKey}`)}`;
}

/**
 * Contract endpoint 8 (Houzs-TMS D15): ring the ERP's personal-notice bell once
 * per `dedupeKey` in a company. COURIER_PROBLEM goes to the holders of
 * scm.do.problems who work in the company; the other two go to IT. When nobody
 * may get it, both answers are false and the key is not used up; so it is for
 * COURIER_PROBLEM while postage by SPX is off. Null: the
 * company has no such DO. Throws on a database error, and the TMS asks again.
 */
export async function raiseTmsAlert(env: Env, sb: Sb, companyId: number, alert: TmsAlert): Promise<TmsAlertResult | null> {
  if (alert.doId) {
    const { data, error } = await scopeToCompanyId(sb.from('delivery_orders').select('id').eq('id', alert.doId), companyId).maybeSingle();
    if (error) throw new Error(`Could not read the DO: ${error.message}`);
    if (!data) return null;
  }
  if (alert.kind === 'COURIER_PROBLEM' && !(await postageIsOn(sb))) return { sent: false, alreadySent: false };
  const userIds = alert.kind === 'COURIER_PROBLEM' ? await problemRecipients(env, companyId) : await itAlertRecipients(env);
  return postPersonalNoticeOnce(env, await tmsAlertNoticeId(companyId, alert.dedupeKey), {
    userIds, category: 'WARNING', title: alert.title, body: alert.body, source: TMS_ALERT_SOURCE,
  });
}
