/* Security audit ERP-17 / ERP-10 (2026-12-15): creating, renaming and deleting a
   department wrote no audit row, so a rename to "Management" left no trace. */
import { beforeEach, describe, expect, test, vi } from 'vitest';

const audits: Array<Record<string, unknown>> = [];
let rows: Array<{ id: number; name: string }> = [];

vi.mock('../src/middleware/auth', () => ({
  requirePermission: () => async (_c: unknown, next: () => Promise<void>) => { await next(); },
  requirePermissionOrSalesDirector: () => async (_c: unknown, next: () => Promise<void>) => { await next(); },
}));
vi.mock('../src/services/audit', () => ({ audit: async (_c: unknown, e: Record<string, unknown>) => { audits.push(e); } }));
vi.mock('../src/services/configCache', () => ({ bumpConfigVersion: async () => {} }));
vi.mock('../src/db/client', () => {
  const chain = (result: () => unknown) => {
    const q: any = {
      from: () => q, where: () => q, limit: () => Promise.resolve(result()), orderBy: () => Promise.resolve(result()),
      values: () => q, returning: () => Promise.resolve([{ id: 77 }]), set: () => q,
      then: (ok: (v: unknown) => unknown) => Promise.resolve(result()).then(ok),
    };
    return q;
  };
  return {
    getDb: () => ({
      select: () => chain(() => rows),
      insert: () => chain(() => []),
      update: () => chain(() => []),
      delete: () => chain(() => []),
    }),
  };
});

import departmentsApp from '../src/routes/departments';

const env = { DB: { prepare: () => ({ bind: () => ({ run: async () => ({}), all: async () => ({ results: [] }) }) }) } };
const send = (method: string, path: string, body?: unknown) =>
  departmentsApp.request(path, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, env);

beforeEach(() => { audits.length = 0; rows = []; });

describe('department writes are audited', () => {
  test('create', async () => {
    const res = await send('POST', '/', { name: 'ZZTEST Dept' });
    expect(res.status).toBe(201);
    expect(audits).toEqual([expect.objectContaining({ action: 'department.create', entityId: 77 })]);
  });

  test('rename names the old and the new name', async () => {
    rows = [{ id: 5, name: 'ZZTEST Ops' }];
    const res = await send('PATCH', '/5', { name: 'Management' });
    expect(res.status).toBe(200);
    expect(audits).toEqual([expect.objectContaining({
      action: 'department.update', entityId: 5, summary: 'Renamed department "ZZTEST Ops" to "Management"',
    })]);
  });

  test('delete', async () => {
    rows = [{ id: 5, name: 'ZZTEST Ops' }];
    const res = await send('DELETE', '/5');
    expect(res.status).toBe(200);
    expect(audits).toEqual([expect.objectContaining({ action: 'department.delete', entityId: 5 })]);
  });
});
