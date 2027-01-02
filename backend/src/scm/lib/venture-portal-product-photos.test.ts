import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../env';

let currentSb: ReturnType<typeof import('./fake-postgrest').fakeSb>;
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => currentSb }));

const { fakeSb } = await import('./fake-postgrest');
const { VP_PRODUCT_PHOTOS_KEY, VP_PRODUCT_PHOTOS_PER_RUN, productPhotosInMarketing, pullVenturePortalProductPhotos } = await import('./venture-portal-product-photos');
const { resetFeedFlagCache } = await import('./venture-portal-feed-flag');
const { modelPhotoAt, modelPhotoKey } = await import('./model-photo');
const { vpPushOrThrow } = await import('./vp-push-verdict');

type Row = Record<string, unknown>;
const LIST = 'https://venture-portal-chi.vercel.app/api/erp/v1/product-photos';
const V1 = 'a'.repeat(32), V2 = 'b'.repeat(32);
const KABBIN = '11111111-1111-4111-8111-111111111111', SELLAT = '22222222-2222-4222-8222-222222222222', HOUZS = '33333333-3333-4333-8333-333333333333';
const P = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]), PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]);

let files: Map<string, string>;
function world(models: Row[], opts: { flag?: string; kept?: string; url?: string } = {}): Env {
  currentSb = fakeSb({
    app_config: [{ key: 'scm.venture_portal_feed', value: opts.flag ?? 'all' }, ...(opts.kept ? [{ key: VP_PRODUCT_PHOTOS_KEY, value: opts.kept }] : [])],
    sync_config: [{ k: 'vp.url', v: opts.url ?? 'https://venture-portal-chi.vercel.app/api/erp/v1/sales-orders' }, { k: 'vp.secret', v: 's'.repeat(48) }],
    companies: [{ id: 1, code: 'HOUZS' }, { id: 2, code: '2990' }],
    product_models: models,
  }, {});
  files = new Map(models.flatMap((m) => (m.photo_url ? [[modelPhotoKey(String(m.photo_url), String(m.id))!, 'image/jpeg']] : [])) as Array<[string, string]>);
  return {
    SO_ITEM_PHOTOS: {
      put: async (key: string, _: unknown, o: { httpMetadata: { contentType: string } }) => void files.set(key, o.httpMetadata.contentType),
      delete: async (key: string) => void files.delete(key),
    },
  } as unknown as Env;
}
const model = (id: string, photo: number | null, company = 2) => ({ id, company_id: company, photo_url: photo === null ? null : modelPhotoAt(id, P(photo), 'jpg').url });
const photoOf = (id: string) => (currentSb.tables.product_models as Row[]).find((m) => m.id === id)?.photo_url ?? null;
const kept = () => JSON.parse(String((currentSb.tables.app_config as Row[]).find((r) => r.key === VP_PRODUCT_PHOTOS_KEY)?.value ?? 'null'));

function portal(list: { version: string; photos: unknown[] } | number | Error | string, photo: Record<string, Uint8Array | number | Error> = {}) {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push(url.replace(LIST, ''));
    expect(new Headers(init.headers).get('x-sync-secret')).toBe('s'.repeat(48));
    const at = new URL(url), id = at.pathname.split('/').at(-1)!;
    if (id !== 'product-photos') {
      const answer = photo[id] ?? JPG;
      if (answer instanceof Error) throw answer;
      return typeof answer === 'number' ? new Response('{}', { status: answer }) : new Response(answer as unknown as BodyInit, { status: 200 });
    }
    if (list instanceof Error) throw list;
    if (typeof list === 'number') return new Response('{"error":"held off by the portal"}', { status: list });
    if (typeof list === 'string') return new Response(list, { status: 200 });
    const same = at.searchParams.get('have') === list.version && !at.searchParams.get('not');
    return new Response(JSON.stringify(same ? { version: list.version, same: true } : list), { status: 200 });
  });
  return { calls, pull: (env: Env) => pullVenturePortalProductPhotos(env, fetchImpl as unknown as typeof fetch) };
}
const inMarketing = () => productPhotosInMarketing(currentSb as unknown as Parameters<typeof productPhotosInMarketing>[0]);
const says = (modelId: string, photo: number | null) => ({ modelId, photoId: photo === null ? null : P(photo), mime: 'image/jpeg', bytes: 7 });

beforeEach(() => resetFeedFlagCache());

describe('what Marketing put up is what the product shows', () => {
  test('the photos already here under the same id are not fetched again: the first list changes nothing, and is noted', async () => {
    const env = world([model(KABBIN, 1), model(SELLAT, 2)]);
    const was = [photoOf(KABBIN), photoOf(SELLAT)];
    const p = portal({ version: V1, photos: [says(KABBIN, 1), says(SELLAT, 2)] });
    expect(await inMarketing()).toBe(false);
    expect(await p.pull(env)).toEqual({ companies: [{ companyId: 2, action: 'taken', photos: 0, note: null }] });
    expect([p.calls, [photoOf(KABBIN), photoOf(SELLAT)], kept()]).toEqual([['', `?have=${V1}`], was, { version: V1, not: [] }]);
    expect(await inMarketing()).toBe(true);
    expect((await p.pull(env)).companies[0]!.action).toBe('unchanged');
    expect(p.calls.slice(2)).toEqual([`?have=${V1}`]);
  });

  test('a new one is fetched, stands in the form the POS opens, and the one before is taken away', async () => {
    const env = world([model(KABBIN, 1), model(SELLAT, null)], { kept: JSON.stringify({ version: V1, not: [] }) });
    const p = portal({ version: V2, photos: [says(KABBIN, 7), says(SELLAT, 8)] }, { [P(8)]: PNG });
    expect(await p.pull(env)).toEqual({ companies: [{ companyId: 2, action: 'taken', photos: 2, note: null }] });
    expect(photoOf(KABBIN)).toBe(`/product-models/${KABBIN}/photo/product-models%2F${KABBIN}%2F${P(7)}.jpg`);
    expect([...files].sort()).toEqual([[`product-models/${KABBIN}/${P(7)}.jpg`, 'image/jpeg'], [`product-models/${SELLAT}/${P(8)}.png`, 'image/png']]);
    expect(p.calls).toEqual([`?have=${V1}`, `/${P(7)}`, `/${P(8)}`, `?have=${V2}`]);
  });

  test('one taken off in Marketing goes; a product the list does not name, or of another company, stays as it is', async () => {
    const env = world([model(KABBIN, 1), model(SELLAT, 2), model(HOUZS, 3, 1)]);
    const p = portal({ version: V1, photos: [says(KABBIN, null), says(HOUZS, 9), says(P(99), 4)] });
    await p.pull(env);
    expect([photoOf(KABBIN), photoOf(SELLAT), photoOf(HOUZS)]).toEqual([null, modelPhotoAt(SELLAT, P(2), 'jpg').url, modelPhotoAt(HOUZS, P(3), 'jpg').url]);
    expect([...files.keys()]).toEqual([`product-models/${SELLAT}/${P(2)}.jpg`, `product-models/${HOUZS}/${P(3)}.jpg`]);
    expect(p.calls).toEqual(['', `?have=${V1}`]);
  });

  test('one that could not be put in keeps the photo it has, is named, and is tried again; the job says so', async () => {
    const env = world([model(KABBIN, 1), model(SELLAT, 2)]);
    const list = { version: V1, photos: [says(KABBIN, 7), says(SELLAT, 8)] };
    const first = await portal(list, { [P(7)]: 500 }).pull(env);
    expect(first.companies[0]).toEqual({ companyId: 2, action: 'retry', photos: 1, note: `${KABBIN}: http 500` });
    expect(() => vpPushOrThrow(first)).toThrow(/http 500/);
    expect([photoOf(KABBIN), kept()]).toEqual([modelPhotoAt(KABBIN, P(1), 'jpg').url, { version: V1, not: [KABBIN] }]);
    const again = portal(list);
    expect((await again.pull(env)).companies[0]).toMatchObject({ action: 'taken', photos: 1 });
    expect([again.calls, kept().not]).toEqual([[`?have=${V1}&not=${KABBIN}`, `/${P(7)}`, `?have=${V1}`], []]);
  });

  test.each([['no picture', new TextEncoder().encode('<svg onload=alert(1)>'), /not a JPG, PNG or WebP/], ['a GIF', new TextEncoder().encode('GIF89a....'), /not a JPG, PNG or WebP/], ['over 4 MB', new Uint8Array(4 * 1024 * 1024 + 1).fill(1), /over 4 MB/], ['the line cut', new Error('socket closed'), /socket closed/]])(
    'what comes as a photo and is %s is not put in', async (_, bytes, why) => {
      const env = world([model(KABBIN, 1)]);
      const r = await portal({ version: V1, photos: [says(KABBIN, 7)] }, { [P(7)]: bytes as Uint8Array }).pull(env);
      expect(r.companies[0]!.note).toMatch(why);
      expect([photoOf(KABBIN), [...files.keys()]]).toEqual([modelPhotoAt(KABBIN, P(1), 'jpg').url, [`product-models/${KABBIN}/${P(1)}.jpg`]]);
    });

  test('many at once go a share at a time, and no run is said to have failed for it', async () => {
    const ids = Array.from({ length: VP_PRODUCT_PHOTOS_PER_RUN + 3 }, (_, i) => P(1000 + i));
    const env = world(ids.map((id) => model(id, null)));
    const p = portal({ version: V1, photos: ids.map((id, i) => says(id, i + 1)) });
    const r = await p.pull(env);
    expect([r.companies[0]!.action, r.companies[0]!.photos, kept().not.length]).toEqual(['taken', VP_PRODUCT_PHOTOS_PER_RUN, 3]);
    expect((await p.pull(env)).companies[0]).toMatchObject({ action: 'taken', photos: 3 });
    expect(ids.every((id) => photoOf(id))).toBe(true);
  });
});

describe('nothing is changed unless the whole list was read', () => {
  const bad: Array<[string, Parameters<typeof portal>[0], string]> = [
    ['held off by the portal', 503, 'held_off'], ['the key is not taken', 401, 'retry'], ['a fault', 500, 'retry'], ['no answer', new Error('timed out'), 'retry'], ['no JSON', '<html>', 'retry'],
    ['no version', { version: 'x', photos: [] }, 'retry'], ['a photo without its product', { version: V1, photos: [says(KABBIN, 7), { photoId: P(8) }] }, 'retry'],
    ['an id that is a way out of the folder', { version: V1, photos: [{ modelId: KABBIN, photoId: '../../x/evil' }] }, 'retry'], ['no photo said at all', { version: V1, photos: [{ modelId: KABBIN }] }, 'retry'],
  ];
  test.each(bad)('%s', async (_, list, action) => {
    const env = world([model(KABBIN, 1)]);
    const p = portal(list);
    expect((await p.pull(env)).companies[0]!.action).toBe(action);
    expect([photoOf(KABBIN), kept(), p.calls.length]).toEqual([modelPhotoAt(KABBIN, P(1), 'jpg').url, null, 1]);
  });

  test('with the feed off, not for 2990, or with an address of another shape nobody is asked', async () => {
    for (const [opts, skipped] of [[{ flag: 'off' }, 'feed_off'], [{ flag: '1' }, 'feed_off'], [{ url: 'https://venture-portal-chi.vercel.app/hook' }, 'product_photos_url_unknown']] as const) {
      resetFeedFlagCache();
      const p = portal({ version: V1, photos: [] });
      expect([(await p.pull(world([model(KABBIN, 1)], opts))).skipped, p.calls]).toEqual([skipped, []]);
    }
  });
});
