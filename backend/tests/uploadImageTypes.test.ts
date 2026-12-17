import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import usersApp from '../src/routes/users';
import assrApp from '../src/routes/assr';
import { rasterImageType } from '../src/lib/raster-image-type';

type Obj = { value: ArrayBuffer; contentType: string };

function fakeBucket(seed: Record<string, Obj> = {}) {
  const store = new Map<string, Obj>(Object.entries(seed));
  return {
    store,
    put: async (key: string, value: ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }) => {
      store.set(key, { value, contentType: opts?.httpMetadata?.contentType ?? 'application/octet-stream' });
    },
    get: async (key: string) => {
      const hit = store.get(key);
      return hit ? { body: hit.value, writeHttpMetadata: (h: Headers) => h.set('content-type', hit.contentType) } : null;
    },
  };
}

function fakeDb(answers: Array<[RegExp, unknown]>) {
  const writes: string[] = [];
  return {
    writes,
    prepare(sql: string) {
      return {
        bind: () => ({
          first: async () => answers.find(([re]) => re.test(sql))?.[1] ?? null,
          all: async () => ({ results: [] }),
          run: async () => { writes.push(sql); return { meta: { changes: 1 } }; },
        }),
      };
    },
  };
}

function mount(app: Hono<any>, user: unknown, vars: Record<string, unknown> = {}) {
  const parent = new Hono();
  parent.use('*', async (c, next) => {
    c.set('user' as never, user as never);
    for (const [k, v] of Object.entries(vars)) c.set(k as never, v as never);
    await next();
  });
  parent.route('/', app);
  return parent;
}

const ADMIN = { id: 7, permissions_set: new Set(['users.manage', 'service_cases.manage']) };

describe('security audit ERP-26: uploads take a raster image type only', () => {
  test('rasterImageType', () => {
    expect(rasterImageType('image/png')).toBe('image/png');
    expect(rasterImageType('IMAGE/JPEG; charset=x')).toBe('image/jpeg');
    for (const t of ['image/svg+xml', 'text/html', 'application/xhtml+xml', '', null, undefined]) expect(rasterImageType(t)).toBeNull();
  });

  test.each(['/me/profile-pic', '/9/profile-pic'])('PUT %s refuses SVG and HTML', async (path) => {
    const bucket = fakeBucket();
    const env = { POD_BUCKET: bucket, DB: fakeDb([]) };
    for (const type of ['image/svg+xml', 'text/html']) {
      const res = await mount(usersApp as Hono<any>, ADMIN).request(path, { method: 'PUT', headers: { 'content-type': type }, body: '<svg onload=alert(1)>' }, env);
      expect(res.status, type).toBe(415);
    }
    expect(bucket.store.size).toBe(0);
    const ok = await mount(usersApp as Hono<any>, ADMIN).request(path, { method: 'PUT', headers: { 'content-type': 'image/png' }, body: new Uint8Array([1, 2]) }, env);
    expect(ok.status).toBe(200);
  });

  test('a profile picture stored as SVG before the fix is served as a download', async () => {
    const bucket = fakeBucket({ 'user/9/old.svg': { value: new TextEncoder().encode('<svg/>').buffer as ArrayBuffer, contentType: 'image/svg+xml' } });
    const env = { POD_BUCKET: bucket, DB: fakeDb([[/profile_pic_r2_key FROM users/, { profile_pic_r2_key: 'user/9/old.svg' }]]) };
    const res = await mount(usersApp as Hono<any>, ADMIN).request('/9/profile-pic', {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/octet-stream');
    expect(res.headers.get('content-disposition')).toBe('attachment');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  test('ASSR thumbnail: refuses SVG, and refuses a case outside the caller\'s companies', async () => {
    const key = 'assr/5/evidence-a.jpg';
    const answers: Array<[RegExp, unknown]> = [
      [/FROM assr_attachments/, { assr_id: 5 }],
      [/FROM assr_cases WHERE id/, { id: 5, created_by: 1, assigned_to: null, assigned_to_2: null, doc_no: null, company_id: 2 }],
    ];
    const put = (vars: Record<string, unknown>, type: string) => {
      const bucket = fakeBucket();
      return mount(assrApp as Hono<any>, ADMIN, vars)
        .request(`/5/attachments/thumb?key=${encodeURIComponent(key)}`, { method: 'PUT', headers: { 'content-type': type }, body: new Uint8Array([1]) }, { POD_BUCKET: bucket, DB: fakeDb(answers) })
        .then((res) => ({ res, bucket }));
    };
    const foreign = await put({ allowedCompanyIds: [1] }, 'image/jpeg');
    expect(foreign.res.status).toBe(404);
    expect(foreign.bucket.store.size).toBe(0);
    const svg = await put({ allowedCompanyIds: [1, 2] }, 'image/svg+xml');
    expect(svg.res.status).toBe(400);
    const ok = await put({ allowedCompanyIds: [1, 2] }, 'image/jpeg');
    expect(ok.res.status).toBe(201);
  });
});
