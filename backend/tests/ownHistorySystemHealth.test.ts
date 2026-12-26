import { describe, expect, test, vi } from 'vitest';
import { Hono } from 'hono';

vi.mock('../src/middleware/auth', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  requireItPages: () => async (_c: unknown, next: () => Promise<void>) => { await next(); },
}));

import health from '../src/routes/systemHealth';

const read = async (permissions: string[]) => {
  const seen: Array<{ sql: string; args: unknown[] }> = [];
  const DB = { prepare: (sql: string) => ({ bind: (...args: unknown[]) => ({ all: async () => { seen.push({ sql, args }); return { results: [] }; } }) }) };
  const app = new Hono<any>();
  app.use('*', async (c, next) => { c.set('user', { id: 3, name: 'ZZTEST', permissions }); await next(); });
  app.route('/', health);
  const res = await app.request('/audit-feed', {}, { DB });
  return { ownOnly: ((await res.json()) as { own_only: boolean }).own_only, events: seen.filter((q) => q.sql.includes('audit_events')) };
};

describe('the system health change list', () => {
  test('without "*", the list and both summaries count only the reader\'s own changes', async () => {
    const r = await read(['it.view']);
    expect(r.ownOnly).toBe(true);
    expect(r.events).toHaveLength(3);
    for (const q of r.events) {
      expect(q.sql).toContain('actor_id = ? AND impersonator_id IS NULL');
      expect(q.args).toContain(3);
    }
  });

  test('a Super Admin lists everybody\'s', async () => {
    const r = await read(['*']);
    expect(r.ownOnly).toBe(false);
    expect(r.events.some((q) => q.sql.includes('actor_id = ?'))).toBe(false);
  });
});
