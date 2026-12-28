/* The Sales Order snapshot reads the whole book only to fill an empty table (2026-12-26). */
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { runSOSnapshot } from '../src/services/acSnapshot';

const client = vi.hoisted(() => ({ getAll: vi.fn(async () => []), getSince: vi.fn(async () => []) }));
vi.mock('../src/services/autocount', async (original) => ({
  ...(await original()),
  AutoCountClient: class {
    getAll = client.getAll;
    getSince = client.getSince;
  },
}));
vi.mock('../src/services/logger', () => ({ writeLog: vi.fn() }));

const envWith = (newest: string | null) =>
  ({
    DB: {
      prepare: (sql: string) => ({
        first: async () => (sql.includes('max(last_modified)') ? { last_modified: newest } : null),
        bind: () => ({ run: async () => ({}) }),
      }),
    },
  }) as never;

describe('runSOSnapshot', () => {
  beforeEach(() => {
    client.getAll.mockClear();
    client.getSince.mockClear();
  });

  test.each([
    ['2026-12-10T14:33:05', '2026-12-08T14:33:05'],
    ['2027-01-01 00:00:00', '2026-12-30 00:00:00'],
  ])('a stored %s asks for changes since two days earlier', async (newest, since) => {
    await runSOSnapshot(envWith(newest), 'SCHEDULED');
    expect(client.getSince).toHaveBeenCalledWith(since);
    expect(client.getAll).not.toHaveBeenCalled();
  });

  test('an empty table is filled from getAll', async () => {
    await runSOSnapshot(envWith(null), 'SCHEDULED');
    expect(client.getAll).toHaveBeenCalledOnce();
    expect(client.getSince).not.toHaveBeenCalled();
  });
});
