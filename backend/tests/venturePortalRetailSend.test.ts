import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../src/scm/env';

const { resend, held } = vi.hoisted(() => ({ resend: vi.fn(), held: { keys: [] as string[] } }));
vi.mock('../src/scm/middleware/auth', () => ({ supabaseAuth: async (_c: unknown, next: () => Promise<void>) => next() }));
vi.mock('../src/scm/lib/houzs-perms', async (orig) => ({ ...(await orig<object>()), hasHouzsPerm: (_c: unknown, key: string) => held.keys.includes(key) }));
vi.mock('../src/scm/lib/venture-portal-retail', async (orig) => ({ ...(await orig<object>()), resendVenturePortalRetail: resend }));

const { venturePortalFeed } = await import('../src/scm/routes/venture-portal-feed');
const app = new Hono<{ Bindings: Env; Variables: Variables }>().route('/venture-portal-feed', venturePortalFeed);
const send = () => app.request('/venture-portal-feed/retail/send', { method: 'POST', body: '{}' }, {} as Env);

beforeEach(() => {
  resend.mockReset().mockResolvedValue({ companies: [{ companyId: 2, action: 'sent', httpStatus: 200, note: null }] });
});

describe('POST /venture-portal-feed/retail/send', () => {
  it.each(['scm.venture_portal.manage', 'settings.manage'])('sends the price list again for whoever holds %s', async (key) => {
    held.keys = [key];
    const res = await send();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ companies: [{ companyId: 2, action: 'sent' }] });
    expect(resend).toHaveBeenCalledTimes(1);
  });

  it('refuses somebody who may only look, and sends nothing', async () => {
    held.keys = ['scm.venture_portal.read'];
    expect((await send()).status).toBe(403);
    expect(resend).not.toHaveBeenCalled();
  });
});
