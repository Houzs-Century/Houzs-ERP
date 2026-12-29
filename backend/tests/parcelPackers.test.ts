import { Hono } from 'hono';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../src/scm/env';

const h = vi.hoisted(() => ({ roster: vi.fn() }));
vi.mock('../src/lib/announcementAudience', () => ({ loadRoster: h.roster }));

const { parcelPackersHandler } = await import('../src/scm/routes/delivery-order-parcel-packers');

async function ask(ids: string, company: number | null = 1) {
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    if (company !== null) c.set('companyId', company as Variables['companyId']);
    await next();
  });
  app.get('/parcel-packers', parcelPackersHandler);
  const res = await app.request(`/parcel-packers?ids=${ids}`);
  return { status: res.status, json: await res.json() };
}

beforeEach(() => h.roster.mockReset().mockResolvedValue([{ id: 4, name: 'Ali', email: 'a@example.com' }, { id: 7, name: 'Siti', email: 's@example.com' }]));

it('names only the staff asked for, from the staff of the open company, with nothing but the name', async () => {
  expect(await ask('4,99,x')).toEqual({ status: 200, json: { names: [{ id: 4, name: 'Ali' }] } });
  expect(h.roster.mock.calls[0]![1]).toEqual([1]);
});

it('reads nobody when no id is asked for', async () => {
  expect((await ask('')).json).toEqual({ names: [] });
  expect(h.roster).not.toHaveBeenCalled();
});

it('refuses without a company, and more than 100 staff at a time', async () => {
  expect((await ask('4', null)).status).toBe(409);
  expect((await ask(Array.from({ length: 101 }, (_, i) => i + 1).join(','))).status).toBe(400);
});
