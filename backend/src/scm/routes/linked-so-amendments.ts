import type { Context } from 'hono';
import type { Env, Variables } from '../env';
import { scopeToCompanyId } from '../lib/companyScope';
import { scmAreaGuard } from '../middleware/area-guard';
import type { LinkedSoAmendmentRequest } from '../lib/linked-doc-spec';
import { submitSoAmendment } from './mfg-sales-orders';

type Ctx = Context<{ Bindings: Env; Variables: Variables }>;

export type RaisedSoAmendment = { soDocNo: string; amendmentId: string; amendmentNo: string };

export type LinkedSoAmendmentFailure = {
  error: 'linked_so_amendment_failed';
  message: string;
  soDocNo: string;
  cause: string | null;
};

type SubmitAnswer = {
  error?: string;
  message?: string;
  reason?: string;
  amendments?: Array<{ id: string; amendment_no: string }>;
};

async function jsonBodyOrNull(res: Response): Promise<unknown> {
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch (e) {
    return e instanceof SyntaxError ? null : Promise.reject(e);
  }
}

/** Why the caller may not write in an SCM area, or null when they may: the area guard's own answer, run in place. */
export async function areaRefusal(c: Ctx, area: string, what: string): Promise<string | null> {
  const seen = { admitted: false };
  const res = await scmAreaGuard(area)(c, async () => { seen.admitted = true; });
  if (seen.admitted) return null;
  const body = res ? ((await jsonBodyOrNull(res)) as { error?: unknown } | null) : null;
  return typeof body?.error === 'string' ? body.error : `You do not have edit access to ${what}.`;
}

/** Raise each request through the ordinary SO amendment submit (same guards,
 *  lanes, approval and apply-time re-pricing). All or nothing: a refusal
 *  withdraws the ones already raised and names the reason. */
export async function raiseLinkedSoAmendments(
  c: Ctx,
  companyId: number,
  requests: LinkedSoAmendmentRequest[],
): Promise<{ ok: true; raised: RaisedSoAmendment[] } | { ok: false; failure: LinkedSoAmendmentFailure }> {
  const raised: RaisedSoAmendment[] = [];
  const first = requests.at(0);
  const denied = first ? await areaRefusal(c, 'scm.sales.orders', 'Sales Orders') : null;
  if (first && denied) {
    return {
      ok: false,
      failure: {
        error: 'linked_so_amendment_failed',
        message: `A Sales Order amendment for ${first.soDocNo} could not be raised, so nothing was saved. ${denied}`,
        soDocNo: first.soDocNo,
        cause: 'so_area_denied',
      },
    };
  }
  for (const req of requests) {
    const res = await submitSoAmendment(c, req.soDocNo, { reason: req.reason, lines: req.lines, linkedPoConfirmed: true });
    const answer = (await jsonBodyOrNull(res)) as SubmitAnswer | null;
    if (!res.ok) {
      const undone = await withdrawRaisedSoAmendments(c, companyId, raised);
      const why = answer?.message ?? answer?.reason ?? `the server answered ${res.status}`;
      return {
        ok: false,
        failure: {
          error: 'linked_so_amendment_failed',
          message: `A Sales Order amendment for ${req.soDocNo} could not be raised, so nothing was saved. ${why}`
            + (undone.length > 0 ? ` These amendments were raised but could not be taken back: ${undone.join(', ')}.` : ''),
          soDocNo: req.soDocNo,
          cause: answer?.error ?? null,
        },
      };
    }
    for (const a of answer?.amendments ?? []) {
      raised.push({ soDocNo: req.soDocNo, amendmentId: a.id, amendmentNo: a.amendment_no });
    }
  }
  return { ok: true, raised };
}

/** Delete amendments this request raised, when the save they belong to did not land. Returns the numbers it could not delete. */
export async function withdrawRaisedSoAmendments(c: Ctx, companyId: number, raised: RaisedSoAmendment[]): Promise<string[]> {
  const sb = c.get('supabase');
  const failed: string[] = [];
  for (const a of raised) {
    const { error: lineErr } = await scopeToCompanyId(sb.from('so_amendment_lines').delete().eq('amendment_id', a.amendmentId), companyId);
    const { error } = lineErr
      ? { error: lineErr }
      : await scopeToCompanyId(sb.from('so_amendments').delete().eq('id', a.amendmentId).eq('status', 'REQUESTED'), companyId);
    if (error) failed.push(a.amendmentNo);
  }
  return failed;
}
