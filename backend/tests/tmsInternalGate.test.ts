import { Hono } from 'hono';
import { describe, expect, test } from 'vitest';
import { requireTmsServiceToken, type TmsInternalEnv } from '../src/scm/routes/tms-internal';
import type { Env } from '../src/types';

const TOKEN = 'tms-test-token';

function appWith() {
  const app = new Hono<TmsInternalEnv>();
  app.use('*', requireTmsServiceToken);
  app.get('/probe', (c) => c.json({ companyId: c.get('companyId'), actingUser: c.get('actingUser'), actor: c.get('actor') }));
  return app;
}

const goodHeaders = { authorization: `Bearer ${TOKEN}`, 'x-company-id': '1', 'x-acting-user': 'user-42' };
const env = (token: string | undefined) => ({ TMS_SERVICE_TOKEN: token }) as unknown as Env;

describe('/internal/tms gate', () => {
  test('the right token and headers reach the handler, with the company and "done by TMS" actor', async () => {
    const res = await appWith().request('/probe', { headers: goodHeaders }, env(TOKEN));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ companyId: 1, actingUser: 'user-42', actor: 'TMS (user-42)' });
  });

  test.each([
    ['no token', { ...goodHeaders, authorization: '' }],
    ['a wrong token', { ...goodHeaders, authorization: 'Bearer nope' }],
    ['a token without Bearer', { ...goodHeaders, authorization: TOKEN }],
  ])('%s answers 401 bad_service_token', async (_name, headers) => {
    const res = await appWith().request('/probe', { headers }, env(TOKEN));
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: 'bad_service_token', message: 'Service token missing or wrong' });
  });

  test('an unset secret refuses every call, even an empty bearer', async () => {
    const res = await appWith().request('/probe', { headers: { ...goodHeaders, authorization: 'Bearer ' } }, env(undefined));
    expect(res.status).toBe(401);
  });

  test.each([
    ['missing', undefined],
    ['zero', '0'],
    ['not a number', 'HOUZS'],
  ])('X-Company-Id %s answers 400 invalid_body', async (_name, company) => {
    const headers: Record<string, string> = { ...goodHeaders };
    if (company === undefined) delete headers['x-company-id'];
    else headers['x-company-id'] = company;
    const res = await appWith().request('/probe', { headers }, env(TOKEN));
    expect(res.status).toBe(400);
    expect((await res.json()) as { error: string }).toMatchObject({ error: 'invalid_body' });
  });

  test('a missing X-Acting-User answers 400 invalid_body', async () => {
    const res = await appWith().request('/probe', { headers: { ...goodHeaders, 'x-acting-user': ' ' } }, env(TOKEN));
    expect(res.status).toBe(400);
  });

  test('a request from the public internet (it carries cf) answers 404 even with the right token', async () => {
    const req = new Request('http://erp.test/probe', { headers: goodHeaders });
    Object.defineProperty(req, 'cf', { value: { colo: 'KUL' } });
    const res = await appWith().fetch(req, env(TOKEN));
    expect(res.status).toBe(404);
  });
});
