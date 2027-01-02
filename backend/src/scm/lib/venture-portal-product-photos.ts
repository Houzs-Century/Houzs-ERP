import type { Env } from '../env';
import { getSupabaseService } from '../../db/supabase';
import { pictureTypeOf } from '../../lib/file-content';
import { MIRRORED_COMPANY_CODE, scopeToCompanyId } from './companyScope';
import { modelPhotoAt, modelPhotoKey } from './model-photo';
import { paginateAll } from './paginate-all';
import { inScope, vpSiblingUrl, type ScmClient } from './venture-portal-catalogue';
import { readFeedScope } from './venture-portal-feed-flag';
import { readVpConfig } from './venture-portal-outbox';

/** The list of photos this ERP has put in, as JSON. While the row is there, 2990's product photos are changed in Marketing View alone. */
export const VP_PRODUCT_PHOTOS_KEY = 'scm.venture_portal_product_photos';

/** The refusal of every other way to change one. */
export const PHOTO_IN_MARKETING = {
  error: 'photo_in_marketing',
  reason: 'Product photos of 2990 are changed in Marketing View, under Product. They come here by themselves.',
};

/** One run's share; what is left comes with the next run. */
export const VP_PRODUCT_PHOTOS_PER_RUN = 20;
const PHOTO_MAX_BYTES = 4 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const VERSION = /^[0-9a-f]{32}$/;
const PHOTO_ID = /^[A-Za-z0-9_-]{8,64}$/;

type PortalPhoto = { modelId: string; photoId: string | null };
type PortalList = { version: string; photos: PortalPhoto[] | 'same' };
type Kept = { version: string; not: string[] };
type ModelRow = { id: string; photo_url: string | null };
type Run = { env: Env; sb: ScmClient; companyId: number; url: string; secret: string; fetchImpl: typeof fetch };

export type VpProductPhotosSummary = {
  skipped?: string;
  companies: Array<{ companyId: number; action: 'unchanged' | 'held_off' | 'taken' | 'retry'; photos: number; note: string | null }>;
};

const words = (e: unknown) => String((e as Error | undefined)?.message ?? e).slice(0, 200);

/** Are 2990's product photos changed in Marketing View? Never throws: unread, the answer is no. */
export async function productPhotosInMarketing(sb: ScmClient): Promise<boolean> {
  const { data, error } = await sb.from('app_config').select('key').eq('key', VP_PRODUCT_PHOTOS_KEY).maybeSingle();
  return !error && data !== null;
}

async function readKept(sb: ScmClient): Promise<Kept | null> {
  const { data, error } = await sb.from('app_config').select('value').eq('key', VP_PRODUCT_PHOTOS_KEY).maybeSingle();
  if (error) throw new Error(error.message);
  try {
    const v = JSON.parse((data as { value?: string } | null)?.value ?? '') as Partial<Kept> | null;
    if (!v || typeof v.version !== 'string' || !VERSION.test(v.version)) return null;
    return { version: v.version, not: Array.isArray(v.not) ? v.not.filter((id): id is string => typeof id === 'string') : [] };
  } catch {
    return null;
  }
}

function wholeListOf(body: unknown): PortalList | null {
  const b = body as { version?: unknown; same?: unknown; photos?: unknown } | null;
  if (typeof b?.version !== 'string' || !VERSION.test(b.version)) return null;
  if (b.same === true) return { version: b.version, photos: 'same' };
  if (!Array.isArray(b.photos)) return null;
  const photos = b.photos as Array<Partial<PortalPhoto> | null>;
  const whole = photos.every((p) => typeof p?.modelId === 'string' && p.modelId !== ''
    && (p.photoId === null || (typeof p.photoId === 'string' && PHOTO_ID.test(p.photoId))));
  return whole ? { version: b.version, photos: photos as PortalPhoto[] } : null;
}

async function askPortal(run: Run, kept: Kept | null): Promise<{ status: number; list: PortalList | null; problem: string }> {
  const at = new URL(run.url);
  if (kept) at.searchParams.set('have', kept.version);
  if (kept?.not.length) at.searchParams.set('not', kept.not.join(','));
  try {
    const res = await run.fetchImpl(at.toString(), { headers: { 'x-sync-secret': run.secret }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    if (!res.ok) return { status: res.status, list: null, problem: `http ${res.status}${text ? ` - ${text.slice(0, 200)}` : ''}` };
    return { status: res.status, list: wholeListOf(JSON.parse(text)), problem: 'the portal answered with no list of photos' };
  } catch (e) {
    return { status: 0, list: null, problem: words(e) };
  }
}

type WhyNot = string | null;

async function takeAway(run: Run, key: string): Promise<void> {
  try {
    await run.env.SO_ITEM_PHOTOS.delete(key);
  } catch (e) {
    console.error(`[vp-product-photos] ${key} is no longer shown, and is still in the storage: ${words(e)}`);
  }
}

async function putIn(run: Run, model: ModelRow, photoId: string | null): Promise<WhyNot> {
  const before = model.photo_url ? modelPhotoKey(model.photo_url, model.id) : null;
  const point = async (photo_url: string | null) => {
    const { error } = await scopeToCompanyId(run.sb.from('product_models').update({ photo_url }).eq('id', model.id), run.companyId);
    return error?.message ?? null;
  };
  if (photoId === null) {
    const problem = await point(null);
    if (!problem && before) await takeAway(run, before);
    return problem;
  }

  const res = await run.fetchImpl(`${run.url}/${photoId}`, { headers: { 'x-sync-secret': run.secret }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return `http ${res.status}`;
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > PHOTO_MAX_BYTES) return 'over 4 MB';
  const type = await pictureTypeOf(bytes);
  const ext = type ? EXT[type] : undefined;
  if (!type || !ext) return 'not a JPG, PNG or WebP picture';

  const at = modelPhotoAt(model.id, photoId, ext);
  await run.env.SO_ITEM_PHOTOS.put(at.key, bytes, { httpMetadata: { contentType: type }, customMetadata: { modelId: model.id, uploadedBy: 'venture-portal' } });
  const problem = await point(at.url);
  if (problem) return problem;
  if (before && before !== at.key) await takeAway(run, before);
  return null;
}

const photoIdOf = (key: string | null) => key?.split('/').at(-1)?.replace(/\.[a-z]+$/, '') ?? '';

async function takeOver(run: Run, list: PortalPhoto[]): Promise<{ not: string[]; notes: string[]; photos: number } | { problem: string }> {
  const { data, error } = await paginateAll<ModelRow>((from, to) =>
    scopeToCompanyId(run.sb.from('product_models').select('id, photo_url'), run.companyId).order('id').range(from, to));
  if (error) return { problem: `the products could not be read: ${error.message}` };
  const models = new Map((data ?? []).map((m) => [m.id, m]));

  const not: string[] = [], notes: string[] = [];
  let photos = 0;
  for (const p of list) {
    const model = models.get(p.modelId);
    if (!model) continue;
    const has = model.photo_url ? photoIdOf(modelPhotoKey(model.photo_url, model.id)) : null;
    if (has === p.photoId) continue;
    if (photos + notes.length >= VP_PRODUCT_PHOTOS_PER_RUN) {
      not.push(p.modelId);
      continue;
    }
    const problem = await putIn(run, model, p.photoId).catch(words);
    if (problem) {
      not.push(p.modelId);
      notes.push(`${p.modelId}: ${problem}`);
    } else {
      photos += 1;
    }
  }
  return { not, notes, photos };
}

/**
 * Brings the photos of 2990's products over from Marketing View (the portal's contract, section 17): asks which photo each
 * product has, fetches the ones this ERP does not have, and points product_models.photo_url at them, which the POS reads.
 *
 * The portal is told what is in place: with the version of the list, and the products that could not be put in. A product the
 * list does not name keeps its photo. Nothing is changed unless the whole list was read. Never throws for a photo.
 */
export async function pullVenturePortalProductPhotos(env: Env, fetchImpl: typeof fetch = fetch): Promise<VpProductPhotosSummary> {
  const sb = getSupabaseService(env);
  const scope = await readFeedScope(sb);
  if (scope === 'off') return { skipped: 'feed_off', companies: [] };
  const cfg = await readVpConfig(sb, env.SENTRY_ENVIRONMENT ?? null);
  if (!cfg) return { skipped: 'not_configured', companies: [] };
  const url = vpSiblingUrl(cfg.url, 'product-photos');
  if (!url) return { skipped: 'product_photos_url_unknown', companies: [] };
  const { data: company, error } = await sb.schema('public').from('companies').select('id').eq('code', MIRRORED_COMPANY_CODE).maybeSingle();
  if (error) return { skipped: 'companies_read_failed', companies: [] };
  const companyId = Number((company as { id?: number | string } | null)?.id);
  if (!Number.isInteger(companyId) || !inScope(scope, companyId)) return { skipped: 'feed_off', companies: [] };

  const run: Run = { env, sb, companyId, url, secret: cfg.secret, fetchImpl };
  const done = (action: 'unchanged' | 'held_off' | 'taken' | 'retry', photos: number, note: string | null): VpProductPhotosSummary =>
    ({ companies: [{ companyId, action, photos, note }] });
  const answer = await askPortal(run, await readKept(sb));
  if (answer.status === 503) return done('held_off', 0, null);
  if (!answer.list) return done('retry', 0, answer.problem);
  if (answer.list.photos === 'same') return done('unchanged', 0, null);

  const took = await takeOver(run, answer.list.photos);
  if ('problem' in took) return done('retry', 0, took.problem);
  const kept: Kept = { version: answer.list.version, not: took.not };
  const { error: unwritten } = await sb.from('app_config').upsert({
    key: VP_PRODUCT_PHOTOS_KEY,
    value: JSON.stringify(kept),
    description: 'Venture Portal -> ERP: the list of 2990 product photos that is in place here (version, and the products still missing). While this row exists they are changed in Marketing View alone. Written by scm/lib/venture-portal-product-photos.ts.',
    updated_at: new Date().toISOString(),
  }, { onConflict: 'key' });
  if (unwritten) return done('retry', took.photos, `the list could not be noted: ${unwritten.message}`);
  await askPortal(run, kept);
  return done(took.notes.length ? 'retry' : 'taken', took.photos, took.notes.join('; ').slice(0, 400) || null);
}
