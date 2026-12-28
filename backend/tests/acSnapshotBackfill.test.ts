import { beforeEach, describe, expect, test, vi } from 'vitest';
import { runSOSnapshot } from '../src/services/acSnapshot';
import { BACKFILL_PER_RUN } from '../src/services/acSnapshotBackfill';

const client = vi.hoisted(() => ({
  getAll: vi.fn(async () => []),
  getSince: vi.fn(async (): Promise<unknown[]> => []),
  getSingle: vi.fn(async (_docNo: string): Promise<unknown> => null),
}));
vi.mock('../src/services/autocount', async (original) => ({
  ...(await original()),
  AutoCountClient: class {
    getAll = client.getAll;
    getSince = client.getSince;
    getSingle = client.getSingle;
  },
}));
vi.mock('../src/services/logger', () => ({ writeLog: vi.fn() }));

const docNo = (n: number) => `SO-${String(n).padStart(6, '0')}`;
const order = (d: string) => ({ DocNo: d, LastModified: '2026-01-05T10:00:00' });

function fakeEnv(mirrorTop: number) {
  const stored = new Set<string>([docNo(3)]);
  const settings = new Map<string, string>();
  const messages: string[] = [];
  const statement = (sql: string, args: unknown[]) => ({
    first: async () => {
      if (sql.includes('max(last_modified)')) return { last_modified: '2026-09-22T11:00:00' };
      if (sql.includes('FROM system_settings')) {
        const value = settings.get(String(args[0]));
        return value ? { value } : null;
      }
      if (sql.includes('max(doc_no)')) return { doc_no: docNo(mirrorTop) };
      return null;
    },
    all: async () => ({ results: [...stored].map((doc_no) => ({ doc_no })) }),
    run: async () => {
      if (sql.includes('INSERT INTO ac_snapshot_sales_orders')) {
        for (let i = 0; i < args.length; i += 17) stored.add(String(args[i]));
      } else if (sql.includes('INSERT INTO system_settings')) settings.set(String(args[0]), String(args[1]));
      else if (sql.includes('INSERT INTO ac_snapshot_runs')) messages.push(`${args[2]} ${args[6]}`);
      return {};
    },
  });
  const env = {
    DB: { prepare: (sql: string) => ({ ...statement(sql, []), bind: (...a: unknown[]) => statement(sql, a) }) },
  } as never;
  const state = () => JSON.parse(settings.get('ac_snapshot_so_backfill') ?? 'null');
  return { env, stored, messages, state };
}

const asked = () => client.getSingle.mock.calls.map((c) => c[0]);

describe('Sales Order snapshot backfill', () => {
  beforeEach(() => {
    client.getSince.mockReset().mockResolvedValue([]);
    client.getSingle.mockReset().mockImplementation(async (d) => order(d));
  });

  test('walks the number series downwards a slice per run and then stops', async () => {
    const top = BACKFILL_PER_RUN + 10;
    const db = fakeEnv(top);

    await runSOSnapshot(db.env, 'SCHEDULED');
    expect(asked()).toHaveLength(BACKFILL_PER_RUN);
    expect(asked()[0]).toBe(docNo(top));
    expect(db.state()).toMatchObject({ next: 10, done: false });
    expect(db.messages[0]).toContain(`backfill ${docNo(top)}..${docNo(11)}: ${BACKFILL_PER_RUN} stored`);

    client.getSingle.mockClear();
    await runSOSnapshot(db.env, 'SCHEDULED');
    expect(asked()).toEqual([10, 9, 8, 7, 6, 5, 4, 2, 1].map(docNo));
    expect(db.state()).toMatchObject({ next: 0, done: true });
    expect(db.stored.size).toBe(top);

    client.getSingle.mockClear();
    await runSOSnapshot(db.env, 'SCHEDULED');
    expect(client.getSingle).not.toHaveBeenCalled();
    expect(db.messages[2]).toContain('backfill complete');
  });

  test('a number AutoCount does not have is passed over', async () => {
    client.getSingle.mockImplementation(async (d) => (d === docNo(5) ? null : order(d)));
    const db = fakeEnv(6);
    await runSOSnapshot(db.env, 'SCHEDULED');
    expect(db.state()).toMatchObject({ done: true, retry: [] });
    expect(db.messages[0]).toContain('4 stored, 1 not in AutoCount');
  });

  test('a failed lookup is asked again after the walk', async () => {
    client.getSingle.mockImplementation(async (d) => {
      if (d === docNo(5)) throw new Error('getSingle HTTP 500');
      return order(d);
    });
    const db = fakeEnv(6);
    await runSOSnapshot(db.env, 'SCHEDULED');
    expect(db.state()).toMatchObject({ next: 0, retry: [5], done: false });

    client.getSingle.mockReset().mockImplementation(async (d) => order(d));
    await runSOSnapshot(db.env, 'SCHEDULED');
    expect(asked()).toEqual([docNo(5)]);
    expect(db.state()).toMatchObject({ retry: [], done: true });
  });

  test('a lookup that never works is given up after seven nights', async () => {
    client.getSingle.mockImplementation(async (d) => {
      if (d === docNo(5)) throw new Error('getSingle HTTP 500');
      return order(d);
    });
    const db = fakeEnv(6);
    for (let night = 0; night < 8; night++) await runSOSnapshot(db.env, 'SCHEDULED');
    expect(db.state()).toMatchObject({ retry: [5], done: true });
  });

  test('a night where every lookup fails does not move the cursor', async () => {
    client.getSingle.mockRejectedValue(new Error('getSingle HTTP 530'));
    const db = fakeEnv(6);
    await runSOSnapshot(db.env, 'SCHEDULED');
    expect(db.state()).toBeNull();
    expect(db.messages[0]).toContain('all 5 lookups failed');
  });

  test('a thrown backfill leaves the incremental result intact', async () => {
    client.getSince.mockResolvedValue([order(docNo(900))]);
    const db = fakeEnv(6);
    const broken = db.env as unknown as { DB: { prepare: (sql: string) => unknown } };
    const prepare = broken.DB.prepare;
    broken.DB.prepare = (sql) => {
      if (sql.includes('system_settings')) throw new Error('settings unavailable');
      return prepare(sql);
    };

    const result = await runSOSnapshot(db.env, 'SCHEDULED');
    expect(result).toMatchObject({ fetched: 1, stored: 1, failed: 0 });
    expect(db.stored.has(docNo(900))).toBe(true);
    expect(db.messages[0]).toMatch(/^SYNCED .*backfill failed: settings unavailable$/);
  });

  test('a manual run does not backfill', async () => {
    await runSOSnapshot(fakeEnv(6).env, 'MANUAL');
    expect(client.getSingle).not.toHaveBeenCalled();
  });
});
