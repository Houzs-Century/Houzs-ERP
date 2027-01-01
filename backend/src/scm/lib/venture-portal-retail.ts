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
  type VpCatalogueOutcome,
  type VpCatalogueState,
} from './venture-portal-catalogue';

/** Why vpRetailUrl answered null — one sentence for the log and the page. */
export const VP_RETAIL_URL_PROBLEM =
  'vp.url is not an https URL ending in /sales-orders, so the /retail-prices receiver cannot be derived';

/** The retail price receiver: the order feed's vp.url with /sales-orders → /retail-prices. */
export function vpRetailUrl(salesOrdersUrl: string): string | null {
  return vpSiblingUrl(salesOrdersUrl, 'retail-prices');
}

export type VpRetailCompanyResult = {
  companyId: number;
  action: 'unchanged' | 'refused_unchanged' | 'build_failed' | VpCatalogueOutcome;
  httpStatus: number | null;
  note: string | null;
};

export type VpRetailSummary = { skipped?: string; companies: VpRetailCompanyResult[] };

const objects = (v: unknown): Record<string, unknown>[] =>
  (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : [])
    .filter((x): x is Record<string, unknown> => x !== null && typeof x === 'object');

/** The parts of a price list newer than its first receiver, counted the way the
 *  portal's answer counts them (owner 2027-01-01). */
const VP_RETAIL_COUNTS: Readonly<Record<string, (body: Record<string, unknown>) => number>> = {
  levelPrices: (b) => objects(b.products).reduce((n, p) => n + objects(p.levelPrices).length, 0),
  comboLevelPrices: (b) => objects(b.combos).reduce((n, c) => n + objects(c.levelPricesSen).reduce((m, at) => m + Object.keys(at).length, 0), 0),
  fabrics: (b) => objects(b.fabrics).length,
  promotions: (b) => objects(b.promotions).length,
  deliveryRules: (b) => objects((b.delivery as Record<string, unknown> | null | undefined)?.rules).length,
  orderAddOns: (b) => objects(b.orderAddOns).length,
};

/**
 * What the portal's answer to one price list means. A receiver older than the
 * list drops the parts it does not know and still answers 200, and an accepted
 * list is not sent again until it changes. So a 200 that does not say it kept a
 * part that was sent is not a delivery: the list goes again on the next run.
 */
export function vpRetailVerdict(status: number, body: Record<string, unknown>, answer: unknown): ReturnType<typeof vpCatalogueVerdict> {
  const verdict = vpCatalogueVerdict([status], 1);
  if (verdict.outcome !== 'sent') return verdict;
  const kept = (part: string): number => Number((answer as Record<string, unknown> | null)?.[part]) || 0;
  const sent = Object.entries(VP_RETAIL_COUNTS).map(([part, count]) => ({ part, n: count(body) }));
  const lost = sent.filter(({ part, n }) => n > 0 && kept(part) === 0).map(({ part }) => part);
  if (lost.length > 0) {
    return { outcome: 'retry', delivered: 'clear', note: `the portal answered ${status} but did not keep ${lost.join(', ')}; the list goes again on the next run` };
  }
  const short = sent.filter(({ part, n }) => kept(part) < n).map(({ part, n }) => `${kept(part)} of ${n} ${part}`);
  return { ...verdict, note: short.length > 0 ? `the portal kept ${short.join(', ')}` : '' };
}

/**
 * Send 2990's Home's retail price list if it changed since the portal last
 * accepted it. The SQL decides who has one: vp_retail_digest answers NULL for
 * every other company, and those are passed over without a request.
 *
 * Never throws for a delivery problem; a failed read aborts before anything is sent.
 */
export const pushVenturePortalRetail = (env: Env, fetchImpl: typeof fetch = fetch): Promise<VpRetailSummary> =>
  sendRetail(env, { force: false }, fetchImpl);

/** Send the list now, also when the portal already holds it or has refused it. */
export const resendVenturePortalRetail = (env: Env, fetchImpl: typeof fetch = fetch): Promise<VpRetailSummary> =>
  sendRetail(env, { force: true }, fetchImpl);

async function sendRetail(env: Env, opts: { force: boolean }, fetchImpl: typeof fetch): Promise<VpRetailSummary> {
  const sb = getSupabaseService(env);
  const scope = await readFeedScope(sb);
  if (scope === 'off') return { skipped: 'feed_off', companies: [] };

  const cfg = await readVpConfig(sb, env.SENTRY_ENVIRONMENT ?? null);
  if (!cfg) return { skipped: 'not_configured', companies: [] };

  const url = vpRetailUrl(cfg.url);
  if (!url) {
    console.error(`[vp-retail] ${VP_RETAIL_URL_PROBLEM}; nothing sent`);
    return { skipped: 'retail_url_unknown', companies: [] };
  }

  const companies = await companiesFor(env, sb, scope);
  if (companies === null) return { skipped: 'companies_read_failed', companies: [] };

  const { data: stateData, error: stateErr } = await sb
    .from('venture_portal_retail_state')
    .select('company_id, delivered_digest, last_digest, last_outcome')
    .in('company_id', companies);
  if (stateErr) return { skipped: 'state_read_failed', companies: [] };
  const stateByCompany = new Map<number, VpCatalogueState>(
    ((stateData as (VpCatalogueState & { company_id: number | string })[] | null) ?? [])
      .map((r) => [Number(r.company_id), r]),
  );

  const results: VpRetailCompanyResult[] = [];
  for (const companyId of companies) {
    if (!inScope(await readFeedScope(sb), companyId)) break;

    const { data: digest, error } = await sb.rpc('vp_retail_digest', { p_company_id: companyId });
    if (!error && digest === null) continue;

    const result: VpRetailCompanyResult = { companyId, action: 'build_failed', httpStatus: null, note: null };
    results.push(result);
    if (error || typeof digest !== 'string') {
      result.note = `the retail price digest could not be computed: ${error?.message ?? 'no answer'}`;
      continue;
    }
    const decision = vpCatalogueDecision(digest, stateByCompany.get(companyId) ?? null, opts.force);
    if (decision !== 'send') {
      result.action = decision;
      continue;
    }

    const { data: snap, error: snapErr } = await sb.rpc('vp_retail_snapshot', { p_company_id: companyId });
    const snapshot = snap as { digest?: unknown; body?: unknown } | null;
    if (snapErr || typeof snapshot?.digest !== 'string' || snapshot.body === null || typeof snapshot.body !== 'object') {
      result.note = `the retail price list could not be built: ${snapErr?.message ?? 'no answer'}`;
      continue;
    }

    const body = JSON.stringify(snapshot.body);
    const res = await postPart(url, cfg.secret, body, fetchImpl);
    const answer = portalAnswer(res.text);
    const verdict = vpRetailVerdict(res.status, snapshot.body as Record<string, unknown>, answer);
    const failureText = res.status >= 200 && res.status <= 299 ? '' : res.transportError ?? res.text.slice(0, 300);
    result.action = verdict.outcome;
    result.httpStatus = res.status;
    result.note = `${verdict.note}${failureText ? ` — ${failureText}` : ''}` || null;

    const row = vpPushStateRow({
      companyId, digest: snapshot.digest, verdict, httpStatus: res.status, note: result.note,
      bytes: new TextEncoder().encode(body).length, parts: null, portalResult: answer, now: new Date().toISOString(),
    });
    const { error: writeErr } = await sb.from('venture_portal_retail_state').upsert(row, { onConflict: 'company_id' });
    if (writeErr) {
      console.error('[vp-retail] could not record the delivery state', companyId, writeErr.message);
      result.note = `${result.note ? `${result.note}; ` : ''}state not recorded: ${writeErr.message}`;
    }
  }
  return { companies: results };
}
