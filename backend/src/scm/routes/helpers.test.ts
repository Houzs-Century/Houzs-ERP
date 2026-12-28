import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { Env, Variables } from '../env';
import { fakeSb } from '../lib/fake-postgrest';

vi.mock('../middleware/auth', () => ({ supabaseAuth: (_c: unknown, next: () => Promise<void>) => next() }));

const { helpers } = await import('./helpers');

function harness() {
  const sb = fakeSb({ helpers: [{ id: 'h1', helper_code: 'HLP-001', name: 'Ali', full_name: null, in_house: true, threepl_company_id: null, active: true }] });
  const app = new Hono<{ Bindings: Env; Variables: Variables }>();
  app.use('*', async (c, next) => {
    c.set('supabase', sb as unknown as Variables['supabase']);
    await next();
  });
  app.route('/helpers', helpers);
  const send = (method: string, path: string, body: unknown) =>
    app.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { send };
}

type Reply = { helper: { name: string; full_name: string | null }; error: string };

describe('helper full name and short name', () => {
  it('saves the full name without touching the short name, and blank clears it', async () => {
    const { send } = harness();
    const saved = await send('PATCH', '/helpers/h1', { fullName: ' Sowkat Ali ' });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as Reply).helper).toMatchObject({ name: 'Ali', full_name: 'Sowkat Ali' });
    const cleared = await send('PATCH', '/helpers/h1', { fullName: '' });
    expect(((await cleared.json()) as Reply).helper).toMatchObject({ name: 'Ali', full_name: null });
  });

  it('creates with both names, and refuses a full name past the limit', async () => {
    const { send } = harness();
    const made = await send('POST', '/helpers', { name: 'Azri', fullName: 'Muhammad Azri Firdaus' });
    expect(made.status).toBe(201);
    expect(((await made.json()) as Reply).helper).toMatchObject({ name: 'Azri', full_name: 'Muhammad Azri Firdaus' });
    const long = await send('PATCH', '/helpers/h1', { fullName: 'x'.repeat(121) });
    expect(long.status).toBe(400);
    expect(((await long.json()) as Reply).error).toBe('name_too_long');
  });
});
