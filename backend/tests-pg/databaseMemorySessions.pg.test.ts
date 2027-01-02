import postgres, { type Sql } from 'postgres';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import type { MemorySample } from '../src/services/databaseMemory';
import type { Env } from '../src/types';

const url = process.env.TEST_DATABASE_URL ?? '';
const describePg = url ? describe : describe.skip;

vi.mock('../src/db/pg', () => ({
  resolveDatabaseUrl: () => url,
  getSql: () => postgres(url, { max: 1, prepare: false, fetch_types: false }),
}));

const { recordDatabaseMemory } = await import('../src/services/databaseMemory');

let other: Sql;

describePg('the database memory recorder on real Postgres', () => {
  beforeAll(() => {
    other = postgres(url, { max: 1, connection: { application_name: 'zztest-other' } });
  });
  afterAll(async () => {
    await other?.end();
    vi.unstubAllGlobals();
  });

  test('names who is connected and the longest statement, without its values', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 503 }));
    const kept = new Map<string, string>();
    const env = {
      SUPABASE_URL: 'https://zztest.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'test-key',
      SESSION_CACHE: { get: async () => null, put: async (key: string, value: string) => void kept.set(key, value) },
    } as unknown as Env;

    const busy = other.unsafe("SELECT pg_sleep(2), 'Zz Secret' AS customer");
    const settled = busy.then(() => undefined);
    await vi.waitFor(async () => {
      await recordDatabaseMemory(env, Date.parse('2026-12-28T04:37:00Z'));
      const { sessions } = JSON.parse(kept.get('dbmem:latest')!) as MemorySample;
      expect(sessions?.groups).toContainEqual(expect.objectContaining({ app: 'zztest-other', state: 'active', count: 1 }));
      expect(sessions?.longest).toMatchObject({ app: 'zztest-other', shape: 'SELECT pg_sleep(?), ? AS customer' });
    });
    expect([...kept.values()].join()).not.toContain('Zz Secret');
    await settled;
  });
});
