/* AutoCount is retired (owner 2026-12-27): the three night-read slots are gone from
   scheduled() and wrangler.toml. This file now guards the retirement — firing the old
   cron strings must run nothing, with the sync flag in either position. */
import { beforeEach, describe, expect, test, vi } from 'vitest';

const ran = vi.hoisted(() => [] as string[]);
const failing = vi.hoisted(() => new Set<string>());
const job = vi.hoisted(() => (name: string) => async () => {
  ran.push(name);
  if (failing.has(name)) throw new Error(`${name} failed`);
  return { message: name };
});

vi.mock('../src/services/jobRuns', () => ({
  jobTracker: () => <T>(_: string, work: () => Promise<T>) => work(),
  markStaleJobRuns: vi.fn(),
  purgeOldJobRuns: vi.fn(),
}));
vi.mock('../src/services/doMirror', async (original) => ({ ...(await original()), runDoMirrorSync: job('do-mirror') }));
vi.mock('../src/services/po', async (original) => ({ ...(await original()), runPODocsPull: job('po-docs-pull'), runPOPull: job('po-pull') }));
vi.mock('../src/services/acSnapshot', () => ({ runSOSnapshot: job('ac-snapshot-so'), runPOSnapshot: job('ac-snapshot-po') }));

const worker = (await import('../src/index')).default;

async function fire(cron: string, vars: Record<string, string> = {}) {
  const pending: Promise<unknown>[] = [];
  await worker.scheduled(
    { cron, scheduledTime: Date.UTC(2026, 11, 26, 2, 0) } as never,
    { ...vars } as never,
    { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as never,
  );
  await Promise.all(pending);
}

const retired = ['20 2 * * *', '40 2 * * *', '0 3 * * *'];

describe('the retired night AutoCount slots', () => {
  beforeEach(() => {
    ran.length = 0;
    failing.clear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  test.each(retired)('%s runs nothing', async (cron) => {
    await fire(cron);
    expect(ran).toEqual([]);
  });

  test.each(retired)('%s runs nothing even with the sync flag back on', async (cron) => {
    await fire(cron, { AUTOCOUNT_SYNC_DISABLED: 'false' });
    expect(ran).toEqual([]);
  });
});
