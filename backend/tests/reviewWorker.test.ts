/* The store-review copy's Worker (src/review/). Its sign-in is handed to strangers, so a setting that reaches the
   app, an outside call that leaves, or a login that can read more than the copy must stop the merge. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { egressPolicy, FIXED, KEPT, reviewEnv, settingsProblems, type ReviewBindings } from '../src/review/env';
import { guardedFetch } from '../src/review/fetch-guard';
import { proveDatabase, type Proof, type Query } from '../src/review/proof';
import { changesReviewAccount, isClosed } from '../src/review/refusals';

const REF = 'abcdefghij0123456789';
const jwt = (claims: object) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;
const settings = (over: Record<string, unknown> = {}) =>
  ({
    HYPERDRIVE: { connectionString: 'postgres://review' },
    SESSION_CACHE: {},
    POD_BUCKET: {},
    SO_ITEM_PHOTOS: {},
    PUBLIC_ASSETS: {},
    SLIPS: {},
    SUPABASE_URL: `https://${REF}.supabase.co`,
    SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: REF, role: 'service_role' }),
    SESSION_SIGNING_KEY: 'k'.repeat(32),
    TOTP_ENCRYPTION_KEY: 'k'.repeat(32),
    PUBLIC_APP_URL: 'https://erp.example.test',
    REVIEW_PROJECT_REF: REF,
    STORE_REVIEW_COPY_EMAIL: 'reviewer@example.test',
    ...over,
  }) as unknown as ReviewBindings;

const ACCOUNT = { id: 7, roleId: 3, positionId: 4, departmentId: 5 };

describe('the settings the app is given', () => {
  test('every name the app declares and the list does not keep is dropped', () => {
    const declared = [...readFileSync(new URL('../src/types.ts', import.meta.url), 'utf8')
      .split(/export (?:type|interface) Env\b/)[1]!.split('\n}')[0]!.matchAll(/^ {2}([A-Z][A-Z0-9_]+)\??:/gm)].map((m) => m[1]!);
    expect(declared).toContain('DASHBOARD_API_KEY');
    const everything = Object.fromEntries([...declared, 'REVIEW_PROJECT_REF', 'STORE_REVIEW_COPY_EMAIL', 'SOMETHING_NEW'].map((n) => [n, 'live']));
    const given = reviewEnv({ ...everything, ...settings() } as unknown as ReviewBindings);
    expect(Object.keys(given).sort()).toEqual([...KEPT, ...Object.keys(FIXED)].sort());
  });

  test('the switches are the copy\'s own, whatever is set on the Worker', () => {
    const given = reviewEnv(settings({ ROUTE_CHANGE_SEND_ENABLED: 'true', AUTOCOUNT_SYNC_DISABLED: 'false', SESSION_FALLBACK_ENABLED: 'true' }));
    expect(given.ROUTE_CHANGE_SEND_ENABLED).toBe('false');
    expect(given.AUTOCOUNT_SYNC_DISABLED).toBe('true');
    expect(given.SESSION_FALLBACK_ENABLED).toBe('false');
  });

  test('a missing setting or another project is a reason not to serve', () => {
    expect(settingsProblems(settings())).toEqual([]);
    for (const name of [...KEPT, 'REVIEW_PROJECT_REF', 'STORE_REVIEW_COPY_EMAIL']) {
      expect(settingsProblems(settings({ [name]: undefined })), name).toContain(`${name} is not set`);
    }
    const other = 'zzzzzzzzzz0123456789';
    expect(settingsProblems(settings({ SUPABASE_URL: `https://${other}.supabase.co` }))).not.toEqual([]);
    expect(settingsProblems(settings({ SUPABASE_URL: `https://${REF}.supabase.co.example.test` }))).not.toEqual([]);
    expect(settingsProblems(settings({ SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: other, role: 'service_role' }) }))).not.toEqual([]);
    expect(settingsProblems(settings({ SUPABASE_SERVICE_ROLE_KEY: jwt({ ref: REF, role: 'anon' }) }))).not.toEqual([]);
    expect(settingsProblems(settings({ SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_opaque' }))).toEqual([]);
  });
});

describe('the outside calls', () => {
  const sent: Request[] = [];
  const guard = guardedFetch((async (r: Request) => (sent.push(r), new Response('ok'))) as unknown as typeof fetch, () => egressPolicy(settings()));
  const rest = `https://${REF}.supabase.co/rest/v1/users`;
  const own = 'https://erp.example.test';

  test('the review REST API and a static file on our own host go out, without following redirects', async () => {
    sent.length = 0;
    await guard(rest, { headers: { 'accept-profile': 'scm' } });
    await guard(rest, { method: 'POST', headers: { 'content-profile': 'public' }, body: '{}' });
    await guard(`${own}/fonts/a-bold.ttf`);
    expect(sent.map((r) => r.redirect)).toEqual(['manual', 'manual', 'manual']);
  });

  test.each([
    ['another project', 'https://zzzzzzzzzz0123456789.supabase.co/rest/v1/users'],
    ['an unknown host', 'https://api.resend.com/emails'],
    ['the REST host without TLS', `http://${REF}.supabase.co/rest/v1/users`],
    ['file storage', `https://${REF}.supabase.co/storage/v1/object/x`],
    ['the auth service', `https://${REF}.supabase.co/auth/v1/token`],
    ['edge functions', `https://${REF}.supabase.co/functions/v1/x`],
    ['a way out of the REST path', `https://${REF}.supabase.co/rest/v1/%2e%2e/%2e%2e/auth/v1/token`],
    ['an encoded slash', `https://${REF}.supabase.co/rest/v1/..%2fauth`],
    ['our own API', `${own}/api/auth/me`],
    ['our own API in capitals', `${own}/API/logo.png`],
    ['our own API, encoded', `${own}/%61pi/logo.png`],
    ['our own API behind a second slash', `${own}//api/logo.png`],
    ['a page on our own host', `${own}/reset`],
    ['a file with a query', `${own}/a.png?u=1`],
  ])('%s is refused', async (_name, url) => {
    sent.length = 0;
    await expect(guard(url)).rejects.toThrow('outside call refused');
    expect(sent).toEqual([]);
  });

  test('another schema, a write to our host and a credential on a file read are refused', async () => {
    sent.length = 0;
    await expect(guard(rest, { headers: { 'accept-profile': 'archive_old' } })).rejects.toThrow('schema');
    await expect(guard(`${own}/a.png`, { method: 'POST', body: 'x' })).rejects.toThrow('only reads');
    for (const header of ['authorization', 'cookie', 'apikey', 'x-api-key']) {
      await expect(guard(`${own}/a.png`, { headers: { [header]: 'v' } })).rejects.toThrow('no credential');
    }
    expect(sent).toEqual([]);
  });

  test('with no policy nothing goes out', async () => {
    const closed = guardedFetch((async () => new Response('ok')) as unknown as typeof fetch, () => null);
    await expect(closed(rest)).rejects.toThrow('not set up');
  });
});

describe('the app runs on the guarded fetch', () => {
  const realFetch = globalThis.fetch;
  const realCaches = Reflect.get(globalThis, 'caches') as unknown;
  const wire = vi.fn(async (_r: Request) => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));

  beforeAll(async () => {
    vi.resetModules();
    globalThis.fetch = wire as unknown as typeof fetch;
    await import('../src/review/install-guard');
  });
  afterAll(() => {
    globalThis.fetch = realFetch;
    Reflect.set(globalThis, 'caches', realCaches);
    vi.resetModules();
  });

  test('the Supabase client sends through it, and cannot reach another project', async () => {
    const { setEgressPolicy } = await import('../src/review/install-guard');
    const { getSupabaseService } = await import('../src/db/supabase');
    setEgressPolicy(egressPolicy(settings()));
    await getSupabaseService(reviewEnv(settings())).from('warehouses').select('id');
    expect(wire).toHaveBeenCalledTimes(1);
    expect(wire.mock.calls[0]![0].url).toContain(`https://${REF}.supabase.co/rest/v1/warehouses`);
    expect(wire.mock.calls[0]![0].redirect).toBe('manual');

    wire.mockClear();
    const elsewhere = reviewEnv(settings({ SUPABASE_URL: 'https://zzzzzzzzzz0123456789.supabase.co' }));
    const { error } = await getSupabaseService(elsewhere).from('warehouses').select('id');
    expect(error?.message).toContain('outside call refused');
    expect(wire).not.toHaveBeenCalled();
  }, 30_000);

  test('a service that takes fetch as a default argument gets the guarded one', async () => {
    const { loadPos2990KpiRules } = await import('../src/scm/lib/pos-2990-kpi-rules');
    wire.mockClear();
    await expect(loadPos2990KpiRules('Bearer someone')).rejects.toThrow('outside call refused');
    expect(wire).not.toHaveBeenCalled();
  });

  test('the edge cache shared with the live Worker is neither read nor written', async () => {
    const cache = (Reflect.get(globalThis, 'caches') as CacheStorage).default;
    await cache.put('https://erp.example.test/__config-cache/branding?co=1', new Response('x'));
    expect(await cache.match('https://erp.example.test/__config-cache/branding?co=1')).toBeUndefined();
  });

  test('the entry serves requests only: no cron and no queue', async () => {
    const entry = (await import('../src/review/index')).default;
    expect(Object.keys(entry)).toEqual(['fetch']);
  }, 60_000);
});

describe('no other way out of the Worker', () => {
  const root = fileURLToPath(new URL('../src', import.meta.url));
  const sources = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => [f.replace(/\\/g, '/'), readFileSync(`${root}/${f}`, 'utf8')] as const);
  const holding = (pattern: RegExp) => sources.filter(([, text]) => pattern.test(text)).map(([name]) => name);

  test('no second HTTP client, socket or WebSocket is imported or opened', () => {
    expect(sources.length).toBeGreaterThan(400);
    expect(holding(/(from\s+|import\(|require\()\s*['"](undici|node-fetch|cross-fetch|axios|cloudflare:sockets|(node:)?(https?|net|tls))['"]/)).toEqual([]);
    expect(holding(/new (WebSocket|EventSource)\b|\.channel\(/)).toEqual([]);
  });

  test('every place that makes a session is one whose answer the copy marks or closes', () => {
    const makes = /(?<!function )\b(createSession|createFieldSession)\(|INSERT INTO sessions|\b(signIn|useLink|changePassword)\(c\.get/g;
    const found = Object.fromEntries(
      sources.filter(([name]) => name.startsWith('routes/') || name.startsWith('scm/routes/'))
        .map(([name, text]) => [name, text.match(makes)?.length ?? 0] as const)
        .filter(([, n]) => n > 0),
    );
    // A new one: add its address to ANSWERS_WITH_SESSION (review/session.ts) or CLOSED, then raise the count.
    expect(found).toEqual({
      'routes/auth.ts': 4, // /api/auth/*
      'routes/fieldPinLogin.ts': 1, // /api/auth/pin-login
      'routes/pos.ts': 3, // /api/pos is closed
      'routes/threeplPortal.ts': 3, // /api/threepl/auth/*
      'routes/users.ts': 2, // /api/users/<id>/impersonate
    });
  });

  test('no module keeps its own reference to fetch', () => {
    // outside-calls.ts takes its copy inside a request, after the guard is in place, so it holds the guarded one.
    expect(holding(/^\s*(export )?(const|let|var) [\w$]+(\s*:[^=\n]+)?\s*=\s*(globalThis\.)?fetch\b(?!\s*\()/m)).toEqual(['lib/outside-calls.ts']);
    expect(holding(/\bfetch\.bind\(/)).toEqual(['review/install-guard.ts']);
  });
});

describe('the database proof', () => {
  const good = { who: 'review_app', powerful: 0, memberships: 0 };
  const run = (over: { me?: object; open?: object[]; marks?: object[]; users?: object[]; rest?: string; archived?: object[]; held?: object[] } = {}) => {
    const query: Query = async (text) => {
      if (text.includes('current_user::text')) return [{ ...good, ...over.me }];
      if (text.includes('has_schema_privilege')) return (over.open ?? []) as Record<string, unknown>[];
      if (text.includes('review_copy_marker')) return (over.marks ?? [{ id: 'm1', archive_schema: 'archive_old' }]) as Record<string, unknown>[];
      if (text.includes('FROM pg_namespace WHERE nspname')) return (over.archived ?? [{ found: 1 }]) as Record<string, unknown>[];
      if (text.includes('review_copy_guard')) return (over.held ?? [{ held: 1 }]) as Record<string, unknown>[];
      return (over.users ?? [{ id: 7, role_id: 3, position_id: 4, department_id: 5 }]) as Record<string, unknown>[];
    };
    return proveDatabase(query, async () => ({ id: over.rest ?? 'm1', archive: 'archive_old' }), 'Reviewer@Example.Test');
  };

  test('a restricted login on the marked database names the review account', async () => {
    expect(await run()).toEqual({ account: ACCOUNT, problems: [] });
  });

  test.each([
    ['another login', { me: { who: 'postgres' } }],
    ['a powerful login', { me: { powerful: 1 } }],
    ['a login in another role', { me: { memberships: 1 } }],
    ['earlier content left open', { open: [{ role: 'service_role' }] }],
    ['no marker', { marks: [] }],
    ['a marker naming no archive', { marks: [{ id: 'm1' }] }],
    ['a marker naming a schema that is not an archive', { marks: [{ id: 'm1', archive_schema: 'public' }] }],
    ['no archive schema at all', { archived: [] }],
    ['an account the database does not hold still', { held: [] }],
    ['a REST API on another database', { rest: 'm2' }],
    ['no review account', { users: [] }],
  ])('%s is refused', async (_name, over) => {
    const proof = await run(over);
    expect(proof.account).toBeNull();
    expect(proof.problems).toHaveLength(1);
  });
});

describe('the handler', () => {
  const seen: Request[] = [];
  const answer = vi.fn((_path: string) => Response.json({ ok: true }));
  const app = { fetch: (r: Request) => (seen.push(r), answer(new URL(r.url).pathname)) };
  const proved = vi.fn(async (): Promise<Proof> => ({ account: ACCOUNT, problems: [] }));
  const make = async (prove = proved) => (await import('../src/review/handler')).reviewHandler(app, prove);
  const ctx = {} as ExecutionContext;
  const call = async (path: string, init: RequestInit = {}, env = settings(), prove = proved) =>
    (await make(prove))(new Request(`https://erp.example.test${path}`, init), env, ctx);
  const signedIn = { authorization: 'Bearer rv1.abc', cookie: 'hz_review=1; other=2' };
  const realFetch = globalThis.fetch;
  const realCaches = Reflect.get(globalThis, 'caches') as unknown;
  afterAll(() => {
    globalThis.fetch = realFetch;
    Reflect.set(globalThis, 'caches', realCaches);
  });

  test.each([
    '/api/mcp', '/api/mcp/brief/x', '/.well-known/oauth-authorization-server', '/api/pos/login', '/api/pos-device/pair',
    '/api/pos-admin', '/api/totp/setup', '/api/auth/totp/login', '/api/auth/bootstrap', '/api/sync/pull',
    '/api/sync/so-mirror', '/api/mail-center/inbound', '/api/chat-callback', '/api/assr-form-intake',
    '/api/delivery-sheet/so-export', '/api/connect/payments', '/api/public/meetings/x', '/api/%6Dcp',
  ])('%s is closed', async (path) => {
    seen.length = 0;
    expect((await call(path, { method: 'POST', headers: signedIn })).status).toBe(403);
    expect(seen).toEqual([]);
  });

  test('a look-alike of a closed address is left to the app', () => {
    for (const path of ['/api/mcp-admin', '/api/record-reads', '/api/posters', '/api/public/do-scan']) expect(isClosed(path), path).toBe(false);
  });

  test('a missing setting, a failed proof and a thrown error are all 503 and never reach the app', async () => {
    seen.length = 0;
    expect((await call('/api/companies', {}, settings({ HYPERDRIVE: undefined }))).status).toBe(503);
    expect((await call('/api/companies', {}, settings(), vi.fn(async (): Promise<Proof> => ({ account: null, problems: ['x'] })))).status).toBe(503);
    expect((await call('/api/companies', {}, settings(), vi.fn(async (): Promise<Proof> => { throw new Error('down'); }))).status).toBe(503);
    expect(seen).toEqual([]);
  });

  test('a proof is reused for a minute, and a failed one is asked again', async () => {
    const prove = vi.fn<() => Promise<Proof>>().mockResolvedValueOnce({ account: null, problems: ['x'] }).mockResolvedValue({ account: ACCOUNT, problems: [] });
    const handle = await make(prove);
    const ask = () => handle(new Request('https://erp.example.test/api/companies'), settings(), ctx);
    expect([(await ask()).status, (await ask()).status, (await ask()).status]).toEqual([503, 200, 200]);
    expect(prove).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['an unmarked session token', { authorization: 'Bearer abc' }],
    ['a service key', { authorization: 'Basic abc' }],
    ['a cookie alone', { cookie: 'hz_review=1; session=abc' }],
  ])('%s does not reach the app', async (_name, headers) => {
    seen.length = 0;
    const res = await call('/api/companies', { headers });
    expect(seen[0]!.headers.get('authorization')).toBeNull();
    expect(seen[0]!.headers.get('cookie')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test.each(['/api/portal/case', '/api/supplier-portal/case'])('a link token reaches %s, and a refused one keeps the review cookie', async (path) => {
    seen.length = 0;
    answer.mockReturnValueOnce(Response.json({ error: 'no longer valid' }, { status: 401 }));
    const res = await call(path, { headers: { authorization: 'Bearer link-token', cookie: 'hz_review=1' } });
    expect(seen[0]!.headers.get('authorization')).toBe('Bearer link-token');
    expect(seen[0]!.headers.get('cookie')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  test.each(['/api/assr/portal/case', '/api/portal-settings'])('an unmarked token does not reach %s', async (path) => {
    seen.length = 0;
    await call(path, { headers: { authorization: 'Bearer link-token' } });
    expect(seen[0]!.headers.get('authorization')).toBeNull();
  });

  test('a marked token reaches the app without its mark, and the review cookie is renewed', async () => {
    seen.length = 0;
    const res = await call('/api/companies', { headers: signedIn });
    expect(seen[0]!.headers.get('authorization')).toBe('Bearer abc');
    expect(seen[0]!.headers.get('cookie')).toBeNull();
    expect(res.headers.get('set-cookie')).toBe('hz_review=1; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=43200');
  });

  test.each(['/api/auth/login', '/api/auth/pin-login', '/api/auth/me/anything'])('a token in the answer of %s is marked', async (path) => {
    answer.mockReturnValueOnce(Response.json({ token: 'fresh', user_id: 7 }));
    const res = await call(path, { method: 'GET' });
    expect(await res.json()).toEqual({ token: 'rv1.fresh', user_id: 7 });
    expect(res.headers.get('set-cookie')).toContain('hz_review=1;');
  });

  test.each([
    '/api/users/9/impersonate', '/api/threepl/auth/login', '/api/threepl/auth/link/use', '/api/threepl/auth/password',
  ])('the session token %s answers with is marked', async (path) => {
    answer.mockReturnValueOnce(Response.json({ token: 'fresh' }));
    const res = await call(path, { method: 'POST', headers: signedIn });
    expect(await res.json()).toEqual({ token: 'rv1.fresh' });
  });

  test('a share link token is not a session token and is left as it is', async () => {
    answer.mockReturnValueOnce(Response.json({ token: 'portal' }));
    const res = await call('/api/assr/1/portal-link', { method: 'POST', headers: signedIn });
    expect(await res.json()).toEqual({ token: 'portal' });
  });

  test.each([
    ['a refused credential', '/api/companies', 401],
    ['a sign-out', '/api/auth/logout', 200],
    ['a sign-out everywhere', '/api/auth/logout-all', 200],
  ])('%s clears the review cookie', async (_name, path, status) => {
    answer.mockReturnValueOnce(Response.json({ ok: true }, { status }));
    const res = await call(path, { method: 'POST', headers: signedIn });
    expect(res.headers.get('set-cookie')).toContain('hz_review=; HttpOnly');
    expect(res.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  test.each([
    ['POST', '/api/auth/me/password'], ['PATCH', '/api/auth/me'], ['POST', '/api/auth/reset/tok'], ['POST', '/api/auth/accept-invite'],
    ['PATCH', '/api/users/7'], ['DELETE', '/api/users/7'], ['POST', '/api/users/07/reset-password'], ['PUT', '/api/users/%37/companies'],
    ['PUT', '/api/users/me/profile-pic'], ['DELETE', '/api/field-pin/0x7'], ['PUT', '/api/users/0x7/full-access-granter'],
    ['PUT', '/api/users/70e-1/full-access-granter'], ['DELETE', '/api/field-pin/70e-1'], ['DELETE', '/api/field-pin/7'], ['PATCH', '/api/roles/3/page-access'],
    ['DELETE', '/api/positions/4'], ['PUT', '/api/position-policy/4'], ['PUT', '/api/position-capabilities/4'], ['DELETE', '/api/departments/5'],
  ])('%s %s is refused', async (method, path) => {
    seen.length = 0;
    expect((await call(path, { method, headers: signedIn })).status).toBe(403);
    expect(seen).toEqual([]);
  });

  test('reading the account and changing somebody else stay open', () => {
    for (const [method, path] of [['GET', '/api/users/7'], ['GET', '/api/auth/me'], ['PATCH', '/api/users/8'], ['PATCH', '/api/roles/9'], ['POST', '/api/users/invite'], ['POST', '/api/auth/login']]) {
      expect(changesReviewAccount(method!, path!, ACCOUNT), `${method} ${path}`).toBe(false);
    }
  });
});

describe('only its rebuild deploys it', () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const [rest = '', block = ''] = read('../wrangler.toml').split(/^\[env\.review\]$/m);

  test('the env has no cron, no queue and no public address, and shares no database, store or bucket', () => {
    expect(block).toMatch(/^main = "src\/review\/index\.ts"$/m);
    expect(block).toMatch(/^workers_dev = false$/m);
    expect(block).toMatch(/^preview_urls = false$/m);
    expect(block).toMatch(/^\[env\.review\.triggers\]\ncrons = \[\]$/m);
    expect(block).not.toMatch(/queues|^routes?\b/m);
    const ids = [...block.matchAll(/^id = "([0-9a-f]{32})"$/gm)].map((m) => m[1]!);
    expect(ids).toHaveLength(2);
    for (const own of [...ids, 'houzs-erp-review']) expect(rest).not.toContain(`"${own}"`);
    expect(block).not.toMatch(/supabase\.co|REVIEW_PROJECT_REF *=|STORE_REVIEW_COPY_EMAIL *=/);
    expect([...block.matchAll(/^bucket_name = "(.+)"$/gm)].map((m) => m[1])).toEqual(Array(4).fill('houzs-erp-review'));
  });

  test('one workflow deploys it, only when a rebuild is confirmed, and the website reaches it by binding', () => {
    const dir = fileURLToPath(new URL('../../.github/workflows', import.meta.url));
    const names = /(--env|-e)[ =]["']?review\b/;
    expect(readdirSync(dir).filter((f) => names.test(readFileSync(`${dir}/${f}`, 'utf8')))).toEqual(['review-copy.yml']);
    for (const p of ['../package.json', '../../package.json']) expect(read(p)).not.toMatch(names);
    const step = read('../../.github/workflows/review-copy.yml').split(/^ {6}- /m).filter((s) => names.test(s));
    expect(step).toHaveLength(1);
    expect(step[0]).toContain("if: inputs.mode == 'apply' && inputs.confirm == 'REBUILD THE REVIEW COPY'");
    expect(read('../../.github/workflows/review-copy.yml')).toContain("environment: ${{ inputs.mode == 'apply' && inputs.confirm == 'REBUILD THE REVIEW COPY' && 'Production' || '' }}");
    expect(read('../../frontend/wrangler.toml')).toMatch(/^\[\[services\]\]\nbinding = "REVIEW_APP"\nservice = "houzs-erp-review"$/m);
  });
});
