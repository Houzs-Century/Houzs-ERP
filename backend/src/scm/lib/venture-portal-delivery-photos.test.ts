import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Env } from '../env';

let currentSb: ReturnType<typeof import('./fake-postgrest').fakeSb>;
vi.mock('../../db/supabase', () => ({ getSupabaseService: () => currentSb }));

const { fakeSb } = await import('./fake-postgrest');
const { VP_PHOTOS_PER_RUN, pushVenturePortalDeliveryPhotos, vpDeliveryPhotosUrl } = await import('./venture-portal-delivery-photos');
const { resetFeedFlagCache } = await import('./venture-portal-feed-flag');
const { vpPushOrThrow } = await import('./vp-push-verdict');

type Row = Record<string, unknown>;
const ORDERS_URL = 'https://venture-portal-chi.vercel.app/api/erp/v1/sales-orders';
const PHOTOS_URL = 'https://venture-portal-chi.vercel.app/api/erp/v1/delivery-photos';
const PICTURE = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);

const photo = (n: number, of = 'a') => ({ photoId: `photo-${of}${n}`, n, key: `slips/2099/01/${of}${n}.jpg`, mime: 'image/jpeg', bytes: 11 });
const delivery = (id: string, photos = [photo(1, id), photo(2, id)], more: Row = {}) => ({
  deliveryId: `do-${id}`, doNo: `2990-DO-9999-00${id}`, state: 'delivered', deliveredAt: '2099-01-05T07:12:00Z', town: 'Petaling Jaya', homeType: 'Condo',
  photos, lines: [{ itemCode: 'DEMO-2S', qty: 1, modelId: 'm1', modelCode: 'Demo', orderNo: 'SECRET-ORDER', seatSize: '28' }], digest: `digest-${id}`, tries: 0, ...more,
});

function world(opts: { on?: string | null; flag?: string; deliveries?: Row[]; refused?: string[]; files?: Record<string, Uint8Array | null>; url?: string } = {}) {
  const sb = fakeSb({
    app_config: [
      { key: 'scm.venture_portal_feed', value: opts.flag ?? 'all' },
      ...(opts.on === null ? [] : [{ key: 'scm.venture_portal_delivery_photos', value: opts.on ?? 'on' }]),
    ],
    sync_config: [{ k: 'vp.url', v: opts.url ?? ORDERS_URL }, { k: 'vp.secret', v: 's'.repeat(48) }],
    venture_portal_delivery_state: [],
    companies: [{ id: 1 }, { id: 2 }],
  }, {});
  const all = (opts.deliveries ?? [delivery('a')]) as Array<ReturnType<typeof delivery>>;
  sb.rpcHandlers.vp_deliveries_due = (a) => (Number(a.p_company_id) !== 2 ? null : {
    snapshotAt: '2099-01-05T07:20:00.000Z', refused: opts.refused ?? [],
    deliveries: all.filter((d) => state(d.deliveryId)?.sent_digest !== d.digest && state(d.deliveryId)?.last_outcome !== 'failed').slice(0, Number(a.p_limit))
      .map((d) => ({ ...d, tries: state(d.deliveryId)?.last_digest === d.digest ? state(d.deliveryId)!.attempts : 0 })),
  });
  currentSb = sb;
  const env = { POD_BUCKET: { get: async (key: string) => {
    const f = opts.files && key in opts.files ? opts.files[key] : PICTURE;
    return f ? { arrayBuffer: async () => f.slice().buffer } : null;
  } } } as unknown as Env;
  return env;
}
const state = (id: string) => (currentSb.tables.venture_portal_delivery_state as Row[]).find((r) => r.delivery_order_id === id);

function portal(opts: { text?: number | Error | Array<number | Error>; photo?: Record<string, number | Error>; body?: unknown } = {}) {
  const held = new Set<string>();
  const calls: Array<{ method: string; url: string; init: RequestInit }> = [];
  const texts = Array.isArray(opts.text) ? [...opts.text] : null;
  const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ method: String(init.method), url, init });
    if (init.method === 'PUT') {
      const id = url.split('/').at(-1)!;
      const answer = opts.photo?.[id] ?? 200;
      if (answer instanceof Error) throw answer;
      if (answer === 200) held.add(id);
      return new Response('{}', { status: answer });
    }
    const answer = texts ? texts.shift() ?? 200 : opts.text as number | Error | undefined ?? 200;
    if (answer instanceof Error) throw answer;
    const sent = JSON.parse(String(init.body)) as { deliveries: Array<{ photos: Array<{ photoId: string }> }> };
    const want = sent.deliveries.flatMap((d) => d.photos.map((p) => p.photoId)).filter((id) => !held.has(id));
    return new Response(JSON.stringify(opts.body ?? { want }), { status: answer });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls, opts };
}
const puts = (p: ReturnType<typeof portal>) => p.calls.filter((c) => c.method === 'PUT').map((c) => c.url.split('/').at(-1));
const posts = (p: ReturnType<typeof portal>) => p.calls.filter((c) => c.method === 'POST');

beforeEach(() => resetFeedFlagCache());

describe('a delivery goes to the portal', () => {
  test('the words first, then each photo it asks for, on the order feed`s key', async () => {
    const env = world();
    const p = portal();
    const r = await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(r).toEqual({ companies: [{ companyId: 2, action: 'sent', deliveries: 1, photos: 2, note: null }] });
    expect(p.calls.map((c) => `${c.method} ${c.url}`)).toEqual([`POST ${PHOTOS_URL}`, `PUT ${PHOTOS_URL}/photo-a1`, `PUT ${PHOTOS_URL}/photo-a2`]);
    for (const c of p.calls) expect(new Headers(c.init.headers).get('x-sync-secret')).toBe('s'.repeat(48));
    expect(new Headers(p.calls[1]!.init.headers).get('content-type')).toBe('image/jpeg');
    expect(state('do-a')).toMatchObject({ company_id: 2, do_number: '2990-DO-9999-00a', sent_digest: 'digest-a', last_outcome: 'sent', last_error: null, attempts: 0 });
  });

  test('exactly the agreed keys leave: no storage key and no order number', async () => {
    const env = world();
    const p = portal();
    await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    const body = String(posts(p)[0]!.init.body);
    expect(JSON.parse(body)).toEqual({
      snapshotAt: '2099-01-05T07:20:00.000Z', companyId: 2, deliveries: [{
        deliveryId: 'do-a', doNo: '2990-DO-9999-00a', state: 'delivered', deliveredAt: '2099-01-05T07:12:00Z', town: 'Petaling Jaya', homeType: 'Condo',
        photos: [{ photoId: 'photo-a1', n: 1, mime: 'image/jpeg', bytes: 11 }, { photoId: 'photo-a2', n: 2, mime: 'image/jpeg', bytes: 11 }],
        sofas: [{ modelId: 'm1', modelCode: 'Demo', layout: '2S', parts: ['2S'], seatSize: '28', fabricCode: '', colour: '', leg: '', specials: [] }],
      }] });
    expect(body).not.toMatch(/slips|SECRET/);
  });

  test('a run with nothing changed sends nothing, and a later photo sends only itself', async () => {
    const list = [delivery('a')];
    const env = world({ deliveries: list });
    const p = portal();
    await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    p.calls.length = 0;
    expect((await pushVenturePortalDeliveryPhotos(env, p.fetchImpl)).companies[0]!.action).toBe('unchanged');
    expect(p.calls).toEqual([]);

    Object.assign(list[0]!, { photos: [photo(1), photo(2), photo(3)], digest: 'digest-a-more' });
    await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(puts(p)).toEqual(['photo-a3']);
  });

  test('withdrawn carries no photo and no sofa', async () => {
    const env = world({ deliveries: [delivery('a', [], { state: 'withdrawn', deliveredAt: null, town: '', homeType: '', lines: [], digest: 'withdrawn' })] });
    const p = portal();
    await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(JSON.parse(String(posts(p)[0]!.init.body)).deliveries[0]).toMatchObject({ state: 'withdrawn', deliveredAt: null, photos: [], sofas: [] });
    expect(puts(p)).toEqual([]);
  });
});

describe('nothing leaves', () => {
  test.each([
    ['the switch was never touched', { on: null }, 'feed_off'],
    ['the switch is off', { on: 'off' }, 'feed_off'],
    ['the whole feed is off', { flag: 'off' }, 'feed_off'],
    ['the receiver cannot be derived', { url: 'https://example.com/other' }, 'delivery_photos_url_unknown'],
  ])('%s', async (_why, opts, skipped) => {
    const env = world(opts);
    const p = portal();
    expect(await pushVenturePortalDeliveryPhotos(env, p.fetchImpl)).toEqual({ skipped, companies: [] });
    expect(p.calls).toEqual([]);
    expect(currentSb.rpcCalls).toEqual([]);
    expect(vpDeliveryPhotosUrl('http://x.test/sales-orders')).toBeNull();
  });

  test('when 2990 is not among the feed`s companies', async () => {
    const p = portal();
    expect(await pushVenturePortalDeliveryPhotos(world({ flag: '1' }), p.fetchImpl)).toEqual({ companies: [] });
    expect(p.calls).toEqual([]);
  });

  test('when the deliveries cannot be read, or the attempt cannot be written down first', async () => {
    const p = portal();
    let env = world();
    currentSb.rpcHandlers.vp_deliveries_due = () => ({ oops: true });
    expect((await pushVenturePortalDeliveryPhotos(env, p.fetchImpl)).companies[0]!.action).toBe('build_failed');
    env = world();
    const from = currentSb.from;
    currentSb.from = ((t: string) => (t === 'venture_portal_delivery_state' ? { upsert: async () => ({ error: { message: 'no write' } }) } : from(t))) as typeof from;
    expect((await pushVenturePortalDeliveryPhotos(env, p.fetchImpl)).companies[0]!.note).toContain('no write');
    expect(p.calls).toEqual([]);
  });
});

describe('a send that does not go through', () => {
  test.each([[503, 0], [401, 0], [500, 1], [new Error('timed out'), 1]])('a photo answered %s: not sent, the run stops, and next time only what is missing goes', async (answer, attempts) => {
    const env = world({ deliveries: [delivery('a'), delivery('b')] });
    const p = portal({ photo: { 'photo-a2': answer as number | Error } });
    const r = await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(r.companies[0]).toMatchObject({ action: 'retry', deliveries: 0, photos: 1 });
    expect(() => vpPushOrThrow(r)).toThrow('photo 2');
    expect(state('do-a')).toMatchObject({ sent_digest: null, last_outcome: 'retry', attempts });
    expect(state('do-b')).toBeUndefined();

    p.opts.photo = {};
    p.calls.length = 0;
    await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(puts(p)).toEqual(['photo-a2', 'photo-b1', 'photo-b2']);
    expect(state('do-a')).toMatchObject({ sent_digest: 'digest-a', attempts: 0 });
  });

  test('a photo the portal does not know waits for the next run; the other deliveries still go', async () => {
    const env = world({ deliveries: [delivery('a'), delivery('b')] });
    const p = portal({ photo: { 'photo-a1': 404 } });
    await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(state('do-a')!.sent_digest).toBeNull();
    expect(state('do-b')!.sent_digest).toBe('digest-b');
  });

  test.each([410, 413, 415])('a photo refused with %s is listed and not tried again', async (status) => {
    const env = world();
    const p = portal({ photo: { 'photo-a1': status } });
    expect((await pushVenturePortalDeliveryPhotos(env, p.fetchImpl)).companies[0]!.action).toBe('sent');
    expect(state('do-a')).toMatchObject({ sent_digest: 'digest-a', last_error: `photo 1: the portal did not take it (http ${status})` });
    p.calls.length = 0;
    await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(p.calls).toEqual([]);
  });

  test('a missing file, a file that is no picture, and a sofa with no model are written down', async () => {
    const d = delivery('a', undefined, { lines: [{ itemCode: 'NEWONE-2S', qty: 1 }] });
    const env = world({ deliveries: [d], files: { 'slips/2099/01/a1.jpg': null, 'slips/2099/01/a2.jpg': new TextEncoder().encode('%PDF-1.7 signed paper') } });
    const p = portal();
    await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(puts(p)).toEqual([]);
    expect(state('do-a')!.last_error).toBe('no product model for NEWONE-2S; photo 1: the file is not in the ERP\'s storage; photo 2: not a JPG, WebP or PNG picture');
  });

  test('words the portal cannot read are parked for a person, and the next delivery still goes', async () => {
    const env = world({ deliveries: [delivery('a'), delivery('b')] });
    const p = portal({ text: [422, 200] });
    const r = await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(state('do-a')).toMatchObject({ last_outcome: 'failed', attempts: 1, last_http_status: 422 });
    expect(state('do-b')).toMatchObject({ last_outcome: 'sent' });
    expect(() => vpPushOrThrow(r)).toThrow('422');
  });

  test('one already refused keeps the job red until somebody deals with it', async () => {
    const r = await pushVenturePortalDeliveryPhotos(world({ deliveries: [], refused: ['2990-DO-9999-009'] }), portal().fetchImpl);
    expect(() => vpPushOrThrow(r)).toThrow('2990-DO-9999-009');
  });

  test('a portal that is down is asked once, not once per delivery', async () => {
    const env = world({ deliveries: [delivery('a'), delivery('b')] });
    for (const text of [503, 404, new Error('no route')]) {
      const p = portal({ text });
      await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
      expect(p.calls).toHaveLength(1);
    }
    const silent = portal({ body: { ok: true } });
    await pushVenturePortalDeliveryPhotos(env, silent.fetchImpl);
    expect(state('do-a')).toMatchObject({ sent_digest: null, last_error: 'the portal did not say which photos it wants' });
  });

  test('a run cut off half way leaves the delivery to be sent again, and says so', async () => {
    const env = world();
    const reached = new Promise<void>((resolve) => { env.POD_BUCKET.get = () => { resolve(); return new Promise(() => {}); }; });
    void pushVenturePortalDeliveryPhotos(env, portal().fetchImpl);
    await reached;
    expect(state('do-a')).toMatchObject({ sent_digest: null, last_outcome: 'retry', last_error: 'the last run stopped before it was done' });
  });

  test('a photo that keeps failing does not hold back the ones after it', async () => {
    const env = world({ deliveries: [delivery('a', [1, 2, 3, 4].map((n) => photo(n)))] });
    const p = portal({ photo: { 'photo-a2': 500 } });
    for (const _run of [1, 2, 3]) await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect([...new Set(puts(p))].sort()).toEqual(['photo-a1', 'photo-a2', 'photo-a3', 'photo-a4']);
    expect(state('do-a')).toMatchObject({ sent_digest: null, last_outcome: 'retry', last_error: 'photo 2: http 500 — {}', attempts: 3 });
    p.opts.photo = {};
    p.calls.length = 0;
    await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(puts(p)).toEqual(['photo-a2']);
    expect(state('do-a')).toMatchObject({ sent_digest: 'digest-a', last_error: null, attempts: 0 });
  });

  test('storage that fails is written down and counts as a try', async () => {
    const env = world({ deliveries: [delivery('a'), delivery('b')] });
    env.POD_BUCKET.get = async () => { throw new Error('storage is away'); };
    const r = await pushVenturePortalDeliveryPhotos(env, portal().fetchImpl);
    expect(state('do-a')).toMatchObject({ sent_digest: null, last_outcome: 'retry', last_error: 'the ERP could not go on: storage is away', attempts: 1 });
    expect(state('do-b')).toBeUndefined();
    expect(() => vpPushOrThrow(r)).toThrow('storage is away');
  });

  test.each(['scm.venture_portal_delivery_photos', 'scm.venture_portal_feed'])('%s turned off half way: no more photos, and the rest goes once it is on', async (key) => {
    const env = world({ deliveries: [delivery('a', [1, 2, 3].map((n) => photo(n))), delivery('b')] });
    const p = portal();
    const turn = (value: string) => { (currentSb.tables.app_config as Row[]).find((r) => r.key === key)!.value = value; resetFeedFlagCache(); };
    const fetchImpl = (async (url: string, init: RequestInit) => { const answer = await p.fetchImpl(url, init); if (init.method === 'PUT') turn('off'); return answer; }) as typeof fetch;
    await pushVenturePortalDeliveryPhotos(env, fetchImpl);
    expect(puts(p)).toEqual(['photo-a1']);
    expect(posts(p)).toHaveLength(1);
    expect(state('do-a')).toMatchObject({ sent_digest: null, last_outcome: 'retry', last_error: 'switched off before it was done', attempts: 0 });
    turn(key === 'scm.venture_portal_feed' ? 'all' : 'on');
    await pushVenturePortalDeliveryPhotos(env, p.fetchImpl);
    expect(puts(p)).toEqual(['photo-a1', 'photo-a2', 'photo-a3', 'photo-b1', 'photo-b2']);
  });

  test('one run carries its share of photos and leaves the rest for the next', async () => {
    const many = ['a', 'b', 'c'].map((id) => delivery(id, Array.from({ length: VP_PHOTOS_PER_RUN / 2 }, (_, i) => photo(i + 1, id))));
    const env = world({ deliveries: many });
    const p = portal();
    expect((await pushVenturePortalDeliveryPhotos(env, p.fetchImpl)).companies[0]).toMatchObject({ deliveries: 2, photos: VP_PHOTOS_PER_RUN });
    expect((await pushVenturePortalDeliveryPhotos(env, p.fetchImpl)).companies[0]).toMatchObject({ deliveries: 1, photos: VP_PHOTOS_PER_RUN / 2 });
  });
});
