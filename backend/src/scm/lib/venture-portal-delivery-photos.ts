import type { Env } from '../env';
import { getSupabaseService } from '../../db/supabase';
import { readDeliveryPhotosOn, readFeedScope } from './venture-portal-feed-flag';
import { classifyVpResponse, readVpConfig } from './venture-portal-outbox';
import {
  classifyVpCatalogueResponse,
  companiesFor,
  inScope,
  postPart,
  vpSiblingUrl,
  type ScmClient,
  type VpCatalogueOutcome,
} from './venture-portal-catalogue';
import { stripPhotoMetadata } from './strip-photo-metadata';
import { codesWithoutModel, sofasOf, type VpDeliveryLine } from './vp-delivery-sofas';

/** Why vpDeliveryPhotosUrl answered null — one sentence for the log and the page. */
export const VP_DELIVERY_PHOTOS_URL_PROBLEM =
  'vp.url is not an https URL ending in /sales-orders, so the /delivery-photos receiver cannot be derived';

/** The delivery photo receiver: the order feed's vp.url with /sales-orders → /delivery-photos. */
export function vpDeliveryPhotosUrl(salesOrdersUrl: string): string | null {
  return vpSiblingUrl(salesOrdersUrl, 'delivery-photos');
}

/** One run's share; what is left goes on the next run, five minutes later. */
export const VP_DELIVERIES_PER_RUN = 10;
export const VP_PHOTOS_PER_RUN = 40;
const VP_PHOTO_TIMEOUT_MS = 30_000;

const PHOTO_REFUSED = new Set([400, 410, 413, 415, 422]);
const PHOTO_NOT_KNOWN = 404;

type DuePhoto = { photoId: string; n: number; key: string; mime: string; bytes: number | null };
type DueDelivery = {
  deliveryId: string;
  doNo: string;
  state: 'delivered' | 'withdrawn';
  deliveredAt: string | null;
  town: string;
  homeType: string;
  photos: DuePhoto[];
  lines: VpDeliveryLine[];
  digest: string;
  tries: number;
};
type Due = { snapshotAt: string; refused: string[]; deliveries: DueDelivery[] };

type Run = {
  env: Env;
  url: string;
  secret: string;
  companyId: number;
  snapshotAt: string;
  stillOn: () => Promise<boolean>;
  fetchImpl: typeof fetch;
};

type Sent = { status: number; note: string | null; counts: boolean; stop: boolean; photos: number } &
  ({ outcome: Exclude<VpCatalogueOutcome, 'sent'> } | { outcome: 'sent'; taken: number });

export type VpDeliveryCompanyResult = {
  companyId: number;
  action: 'unchanged' | 'refused_unchanged' | 'build_failed' | VpCatalogueOutcome;
  deliveries: number;
  photos: number;
  note: string | null;
};
export type VpDeliverySummary = { skipped?: string; companies: VpDeliveryCompanyResult[] };

function deliveryBody(run: Run, d: DueDelivery): string {
  return JSON.stringify({
    snapshotAt: run.snapshotAt,
    companyId: run.companyId,
    deliveries: [{
      deliveryId: d.deliveryId,
      doNo: d.doNo,
      state: d.state,
      deliveredAt: d.deliveredAt,
      town: d.town,
      homeType: d.homeType,
      photos: d.photos.map(({ photoId, n, mime, bytes }) => ({ photoId, n, mime, bytes })),
      sofas: sofasOf(d.lines),
    }],
  });
}

function wantedPhotos(answer: string): string[] | null {
  try {
    const want = (JSON.parse(answer) as { want?: unknown } | null)?.want;
    return Array.isArray(want) ? want.filter((id): id is string => typeof id === 'string') : null;
  } catch {
    return null;
  }
}

async function putPhoto(run: Run, p: DuePhoto, bytes: Uint8Array): Promise<{ status: number; problem: string | null }> {
  try {
    const res = await run.fetchImpl(`${run.url}/${p.photoId}`, {
      method: 'PUT',
      headers: { 'Content-Type': p.mime, 'x-sync-secret': run.secret },
      body: bytes,
      signal: AbortSignal.timeout(VP_PHOTO_TIMEOUT_MS),
    });
    return { status: res.status, problem: res.ok ? null : (await res.text().catch(() => '')).slice(0, 200) || null };
  } catch (e) {
    return { status: 0, problem: String((e as Error | undefined)?.message ?? e).slice(0, 200) };
  }
}

function startingAfterTheOneThatFailed(wanted: DuePhoto[], tries: number): DuePhoto[] {
  const first = wanted.length ? tries % wanted.length : 0;
  return [...wanted.slice(first), ...wanted.slice(0, first)];
}

async function sendDelivery(run: Run, d: DueDelivery): Promise<Sent> {
  const res = await postPart(run.url, run.secret, deliveryBody(run, d), run.fetchImpl);
  const verdict = classifyVpCatalogueResponse(res.status);
  if (verdict.outcome !== 'sent') {
    const why = res.transportError ?? res.text.slice(0, 300);
    return {
      outcome: verdict.outcome, status: res.status, note: why ? `${verdict.note} — ${why}` : verdict.note,
      counts: classifyVpResponse(res.status).attempt, stop: verdict.outcome === 'retry', photos: 0,
    };
  }
  const want = wantedPhotos(res.text);
  if (!want) {
    return { outcome: 'retry', status: res.status, note: 'the portal did not say which photos it wants', counts: true, stop: true, photos: 0 };
  }

  const notes: string[] = codesWithoutModel(d.lines).map((code) => `no product model for ${code}`);
  const notTaken: string[] = [];
  let photos = 0;
  for (const p of startingAfterTheOneThatFailed(d.photos.filter((x) => want.includes(x.photoId)), d.tries)) {
    if (!(await run.stillOn())) {
      return { outcome: 'retry', status: res.status, note: 'switched off before it was done', counts: false, stop: true, photos };
    }
    const file = await run.env.POD_BUCKET.get(p.key);
    if (!file) {
      notTaken.push(`photo ${p.n}: the file is not in the ERP's storage`);
      continue;
    }
    const clean = stripPhotoMetadata(new Uint8Array(await file.arrayBuffer()));
    if (!clean) {
      notTaken.push(`photo ${p.n}: not a JPG, WebP or PNG picture`);
      continue;
    }
    const put = await putPhoto(run, p, clean);
    if (put.status >= 200 && put.status <= 299) {
      photos += 1;
    } else if (PHOTO_REFUSED.has(put.status)) {
      notTaken.push(`photo ${p.n}: the portal did not take it (http ${put.status})`);
    } else {
      return {
        outcome: 'retry', status: put.status, note: `photo ${p.n}: http ${put.status}${put.problem ? ` — ${put.problem}` : ''}`,
        counts: classifyVpResponse(put.status).attempt, stop: put.status !== PHOTO_NOT_KNOWN, photos,
      };
    }
  }
  return { outcome: 'sent', status: res.status, note: [...notes, ...notTaken].join('; ') || null, counts: false, stop: false, photos, taken: d.photos.length - notTaken.length };
}

async function record(sb: ScmClient, companyId: number, d: DueDelivery, row: Record<string, unknown>): Promise<string | null> {
  const now = new Date().toISOString();
  const { error } = await sb.from('venture_portal_delivery_state').upsert({
    delivery_order_id: d.deliveryId, company_id: companyId, do_number: d.doNo, last_digest: d.digest,
    last_attempt_at: now, updated_at: now, ...row,
  }, { onConflict: 'delivery_order_id' });
  return error ? error.message : null;
}

/**
 * Send 2990's delivered sofas and their photos that changed since the portal last took them in full.
 * vp_deliveries_due says which; it answers NULL for a company that sends none.
 *
 * Each delivery is recorded as tried before its first request, so one the portal may hold is never
 * forgotten, and as sent only once every photo the portal asked for has a final answer. Each try starts one
 * photo further, so one that keeps failing does not hold back the rest. Never throws for a delivery problem;
 * a failed read sends nothing.
 */
export async function pushVenturePortalDeliveryPhotos(env: Env, fetchImpl: typeof fetch = fetch): Promise<VpDeliverySummary> {
  const sb = getSupabaseService(env);
  if (!(await readDeliveryPhotosOn(sb))) return { skipped: 'feed_off', companies: [] };
  const scope = await readFeedScope(sb);
  if (scope === 'off') return { skipped: 'feed_off', companies: [] };

  const cfg = await readVpConfig(sb, env.SENTRY_ENVIRONMENT ?? null);
  if (!cfg) return { skipped: 'not_configured', companies: [] };
  const url = vpDeliveryPhotosUrl(cfg.url);
  if (!url) {
    console.error(`[vp-delivery-photos] ${VP_DELIVERY_PHOTOS_URL_PROBLEM}; nothing sent`);
    return { skipped: 'delivery_photos_url_unknown', companies: [] };
  }
  const companies = await companiesFor(env, sb, scope);
  if (companies === null) return { skipped: 'companies_read_failed', companies: [] };

  const results: VpDeliveryCompanyResult[] = [];
  for (const companyId of companies) {
    const { data, error } = await sb.rpc('vp_deliveries_due', { p_company_id: companyId, p_limit: VP_DELIVERIES_PER_RUN });
    if (!error && data === null) continue;
    const result: VpDeliveryCompanyResult = { companyId, action: 'unchanged', deliveries: 0, photos: 0, note: null };
    results.push(result);
    const due = data as Due | null;
    if (error || !Array.isArray(due?.deliveries)) {
      result.action = 'build_failed';
      result.note = `the deliveries could not be read: ${error?.message ?? 'no answer'}`;
      continue;
    }
    if (due.refused.length) {
      result.action = 'refused_unchanged';
      result.note = `refused by the portal: ${due.refused.join(', ')}`;
    }

    const stillOn = async () => (await readDeliveryPhotosOn(sb)) && inScope(await readFeedScope(sb), companyId);
    const run: Run = { env, url, secret: cfg.secret, companyId, snapshotAt: due.snapshotAt, stillOn, fetchImpl };
    for (const d of due.deliveries) {
      if (result.photos >= VP_PHOTOS_PER_RUN || !(await stillOn())) break;

      const unrecorded = await record(sb, companyId, d, { sent_digest: null, last_outcome: 'retry', last_error: 'the last run stopped before it was done', attempts: d.tries });
      if (unrecorded) {
        result.action = 'build_failed';
        result.note = `${d.doNo}: nothing sent, the attempt could not be recorded: ${unrecorded}`;
        break;
      }
      const sent = await sendDelivery(run, d).catch((e: unknown): Sent => ({
        outcome: 'retry', status: 0, note: `the ERP could not go on: ${String((e as Error | undefined)?.message ?? e).slice(0, 200)}`, counts: true, stop: true, photos: 0,
      }));
      const lost = await record(sb, companyId, d, {
        last_outcome: sent.outcome, last_http_status: sent.status, last_error: sent.note,
        attempts: sent.outcome === 'sent' ? 0 : d.tries + (sent.counts ? 1 : 0),
        ...(sent.outcome === 'sent' ? { sent_digest: d.digest, sent_at: new Date().toISOString(), sent_photos: sent.taken } : {}),
      });
      if (lost) console.error('[vp-delivery-photos] could not record the result', d.doNo, lost);

      result.photos += sent.photos;
      if (sent.outcome === 'sent') {
        result.deliveries += 1;
        if (result.action === 'unchanged') result.action = 'sent';
      } else {
        result.action = sent.outcome;
        result.note = `${d.doNo}: ${sent.note}`;
      }
      if (sent.stop) break;
    }
  }
  return { companies: results };
}
