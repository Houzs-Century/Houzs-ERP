import { Hono } from 'hono';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { fakeSb } from '../lib/fake-postgrest';
import { modelPhotoAt } from '../lib/model-photo';
import { VP_PRODUCT_PHOTOS_KEY } from '../lib/venture-portal-product-photos';

vi.mock('../middleware/auth', () => ({ supabaseAuth: async (_: unknown, next: () => Promise<void>) => { await next(); } }));
const { productModels } = await import('./product-models');

type Row = Record<string, unknown>;
const PHOTO = '00000000-0000-4000-8000-000000000001';
const COMPANIES = [{ id: 1, code: 'HOUZS', name: 'Houzs' }, { id: 2, code: '2990', name: "2990's Home" }];
const REFUSED = { error: 'photo_in_marketing', reason: 'Product photos of 2990 are changed in Marketing View, under Product. They come here by themselves.' };

let sb: ReturnType<typeof fakeSb>;
let bucket: { put: ReturnType<typeof vi.fn>; delete: ReturnType<typeof vi.fn> };
const world = (inMarketing: boolean) => {
  sb = fakeSb({
    app_config: inMarketing ? [{ key: VP_PRODUCT_PHOTOS_KEY, value: '{}' }] : [],
    product_models: COMPANIES.map((c) => ({ id: `m${c.id}`, company_id: c.id, model_code: `M${c.id}`, name: 'Sofa', category: 'SOFA', active: true, allowed_options: {}, photo_url: modelPhotoAt(`m${c.id}`, PHOTO, 'jpg').url })),
    mfg_products: [], product_categories: [{ code: 'SOFA', label: 'Sofa', active: true }],
  }, {});
  bucket = { put: vi.fn(async () => undefined), delete: vi.fn(async () => undefined) };
};
const call = (companyId: number, path: string, init: RequestInit = {}) => {
  const app = new Hono();
  app.use('*', async (c, next) => {
    const set = c.set as unknown as (k: string, v: unknown) => void;
    set('supabase', sb); set('companyId', companyId); set('companies', COMPANIES); set('user', { id: 'u1' });
    await next();
  });
  app.route('/product-models', productModels as unknown as Hono);
  return app.request(`/product-models${path}`, init, { SO_ITEM_PHOTOS: bucket });
};
const json = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const upload = (): RequestInit => { const body = new FormData(); body.set('file', new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1])], 'a.jpg', { type: 'image/jpeg' })); return { method: 'POST', body }; };
const photoOf = (id: string) => (sb.tables.product_models as Row[]).find((m) => m.id === id)!.photo_url;

beforeEach(() => world(true));

describe('a photo of 2990 that comes from Marketing View', () => {
  test('is changed by nothing else: not sent up, not removed, not pointed elsewhere', async () => {
    const was = photoOf('m2');
    for (const [path, init] of [['/m2/photo', upload()], ['/m2/photo', { method: 'DELETE' }], ['/m2', json('PATCH', { photoUrl: null })], ['/m2', json('PATCH', { name: 'Other', photoUrl: 'https://x.test/a.jpg' })],
      ['', json('POST', { modelCode: 'NEW', name: 'New', category: 'SOFA', photoUrl: 'https://x.test/a.jpg' })]] as Array<[string, RequestInit]>) {
      const r = await call(2, path, init);
      expect([r.status, await r.json()]).toEqual([409, REFUSED]);
    }
    expect([photoOf('m2'), (sb.tables.product_models as Row[]).length, bucket.put.mock.calls.length, bucket.delete.mock.calls.length]).toEqual([was, 2, 0, 0]);
  });

  test('the pages are told, for 2990 alone', async () => {
    const said = async (co: number) => {
      const list = (await (await call(co, '')).json()) as { models: Row[] };
      const one = (await (await call(co, `/m${co}`)).json()) as { model: Row };
      return [list.models.map((m) => m.photo_in_marketing), one.model.photo_in_marketing];
    };
    expect([await said(2), await said(1)]).toEqual([[[true], true], [[false], false]]);
  });

  test('a photo of Houzs is sent up here as ever', async () => {
    expect((await call(1, '/m1/photo', upload())).status).toBe(201);
    expect(photoOf('m1')).not.toContain(PHOTO);
  });
});

test('until the first list was put in, 2990 sends its own up here', async () => {
  world(false);
  expect((await call(2, '/m2/photo', upload())).status).toBe(201);
  expect(photoOf('m2')).toMatch(/^\/product-models\/m2\/photo\/product-models%2Fm2%2F[0-9a-f-]{36}\.jpg$/);
  expect((await call(2, '/m2/photo', { method: 'DELETE' })).status).toBe(200);
  expect(photoOf('m2')).toBeNull();
});
