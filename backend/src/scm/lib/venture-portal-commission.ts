
import type { Env } from '../env';
import { getSupabaseService } from '../../db/supabase';
import { readFeedScope } from './venture-portal-feed-flag';
import { readVpConfig } from './venture-portal-outbox';
import {
  companiesFor,
  inScope,
  portalAnswer,
  postPart,
  vpCatalogueDecision,
  vpCatalogueVerdict,
  vpPushStateRow,
  vpSiblingUrl,
  type ScmClient,
  type VpCatalogueOutcome,
  type VpCatalogueState,
} from './venture-portal-catalogue';

/** Why vpCommissionUrl answered null — one sentence for the log and the page. */
export const VP_COMMISSION_URL_PROBLEM =
  'vp.url is not an https URL ending in /sales-orders, so the /commission receiver cannot be derived';

/** The commission receiver: the order feed's vp.url with /sales-orders → /commission. */
export function vpCommissionUrl(salesOrdersUrl: string): string | null {
  return vpSiblingUrl(salesOrdersUrl, 'commission');
}

export type VpCommissionCompanyResult = {
  companyId: number;
  action: 'unchanged' | 'refused_unchanged' | 'build_failed' | VpCatalogueOutcome;
  digest: string | null;
  bytes: number;
  httpStatus: number | null;
  note: string | null;
};

export type VpCommissionSummary = { skipped?: string; companies: VpCommissionCompanyResult[] };

/** How many marks one run clears. A burst beyond it is cleared by the next run. */
export const VP_COMMISSION_CHANGES_BATCH = 1_000;

async function clearCommissionChanges(sb: ScmClient): Promise<void> {
  const { data, error } = await sb
    .from('venture_portal_commission_changes')
    .select('id')
    .order('id', { ascending: true })
    .limit(VP_COMMISSION_CHANGES_BATCH);
  if (error) {
    console.error('[vp-commission] could not read the change marks', error.message);
    return;
  }
  const ids = ((data as Array<{ id: number | string }> | null) ?? []).map((r) => r.id);
  if (!ids.length) return;
  const { error: delErr } = await sb.from('venture_portal_commission_changes').delete().in('id', ids);
  if (delErr) console.error('[vp-commission] could not clear the change marks', delErr.message);
}

/**
 * The kick's step after Sales Attending: send the record if a close, a mark or
 * an invoice changed. While the feed is off it costs the one cached flag read the
 * drain already made; with no mark, one read of an empty table.
 */
export async function pushVenturePortalCommissionOnChange(
  env: Env,
  fetchImpl: typeof fetch = fetch,
): Promise<VpCommissionSummary> {
  const sb = getSupabaseService(env);
  if ((await readFeedScope(sb)) === 'off') return { skipped: 'feed_off', companies: [] };
  const { data, error } = await sb.from('venture_portal_commission_changes').select('id').limit(1);
  if (error) return { skipped: 'changes_read_failed', companies: [] };
  if (!(data as unknown[] | null)?.length) return { skipped: 'unchanged', companies: [] };
  return pushVenturePortalCommission(env, { force: false }, fetchImpl);
}

/**
 * Send each in-scope company's commission record if it changed since the portal
 * last accepted it — or regardless, when `force`.
 *
 * Never throws for a delivery problem: every answer is recorded on the
 * company's state row and returned. A failed read aborts BEFORE anything is
 * sent, because not knowing what was delivered is not a reason to send.
 */
export async function pushVenturePortalCommission(
  env: Env,
  opts: { force: boolean },
  fetchImpl: typeof fetch = fetch,
): Promise<VpCommissionSummary> {
  const sb = getSupabaseService(env);

  await clearCommissionChanges(sb);

  const scope = await readFeedScope(sb);
  if (scope === 'off') return { skipped: 'feed_off', companies: [] };

  const cfg = await readVpConfig(sb, env.SENTRY_ENVIRONMENT ?? null);
  if (!cfg) return { skipped: 'not_configured', companies: [] };

  const url = vpCommissionUrl(cfg.url);
  if (!url) {
    console.error(`[vp-commission] ${VP_COMMISSION_URL_PROBLEM}; nothing sent`);
    return { skipped: 'commission_url_unknown', companies: [] };
  }

  const companies = await companiesFor(env, sb, scope);
  if (companies === null) return { skipped: 'companies_read_failed', companies: [] };
  if (!companies.length) return { companies: [] };

  const { data: stateData, error: stateErr } = await sb
    .from('venture_portal_commission_state')
    .select('company_id, delivered_digest, last_digest, last_outcome')
    .in('company_id', companies);
  if (stateErr) return { skipped: 'state_read_failed', companies: [] };
  const stateByCompany = new Map<number, VpCatalogueState>(
    ((stateData as (VpCatalogueState & { company_id: number | string })[] | null) ?? [])
      .map((r) => [Number(r.company_id), r]),
  );

  const results: VpCommissionCompanyResult[] = [];
  for (const companyId of companies) {
    if (!inScope(await readFeedScope(sb), companyId)) break;

    const result: VpCommissionCompanyResult = {
      companyId, action: 'build_failed', digest: null, bytes: 0, httpStatus: null, note: null,
    };
    results.push(result);

    if (!opts.force) {
      const { data: digest, error } = await sb.rpc('vp_commission_digest', { p_company_id: companyId });
      if (error || typeof digest !== 'string' || !digest) {
        result.note = `the commission digest could not be computed: ${error?.message ?? 'no answer'}`;
        continue;
      }
      result.digest = digest;
      const decision = vpCatalogueDecision(digest, stateByCompany.get(companyId) ?? null, false);
      if (decision !== 'send') {
        result.action = decision;
        continue;
      }
    }

    const { data: snap, error: snapErr } = await sb.rpc('vp_commission_snapshot', { p_company_id: companyId });
    const snapshot = snap as { digest?: unknown; body?: unknown } | null;
    if (
      snapErr
      || typeof snapshot?.digest !== 'string'
      || snapshot.body === null
      || typeof snapshot.body !== 'object'
      || Array.isArray(snapshot.body)
    ) {
      result.note = `the commission record could not be built: ${snapErr?.message ?? 'no answer'}`;
      continue;
    }
    const digest = snapshot.digest;
    result.digest = digest;

    const body = JSON.stringify(snapshot.body);
    result.bytes = new TextEncoder().encode(body).length;

    const res = await postPart(url, cfg.secret, body, fetchImpl);
    const verdict = vpCatalogueVerdict([res.status], 1);
    const failureText = res.status >= 200 && res.status <= 299 ? '' : res.transportError ?? res.text.slice(0, 300);
    const now = new Date().toISOString();
    result.action = verdict.outcome;
    result.httpStatus = res.status;
    result.note = verdict.outcome === 'sent' ? null : `${verdict.note}${failureText ? ` — ${failureText}` : ''}`;

    const row = vpPushStateRow({
      companyId, digest, verdict, httpStatus: result.httpStatus, note: result.note,
      bytes: result.bytes, parts: null, portalResult: portalAnswer(res.text), now,
    });
    const { error: writeErr } = await sb
      .from('venture_portal_commission_state')
      .upsert(row, { onConflict: 'company_id' });
    if (writeErr) {
      console.error('[vp-commission] could not record the delivery state', companyId, writeErr.message);
      result.note = `${result.note ? `${result.note}; ` : ''}state not recorded: ${writeErr.message}`;
    }
  }

  return { companies: results };
}
