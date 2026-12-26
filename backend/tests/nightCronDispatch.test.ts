/* The night AutoCount reads each own a cron slot, and the second of a pair runs when the first fails (2026-12-26). */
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

const slots: Array<[string, string[]]> = [
  ['20 2 * * *', ['do-mirror']],
  ['40 2 * * *', ['po-docs-pull', 'po-pull']],
  ['0 3 * * *', ['ac-snapshot-so', 'ac-snapshot-po']],
];

describe('the night AutoCount slots', () => {
  beforeEach(() => {
    ran.length = 0;
    failing.clear();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  test.each(slots)('%s runs its own jobs, in turn, and no others', async (cron, jobs) => {
    await fire(cron);
    expect(ran).toEqual(jobs);
  });

  test.each(slots.slice(1))('%s still runs the second job when the first throws', async (cron, jobs) => {
    failing.add(jobs[0]!);
    await fire(cron);
    expect(ran).toEqual(jobs);
  });

  test.each(slots)('%s does nothing while AutoCount sync is switched off', async (cron) => {
    await fire(cron, { AUTOCOUNT_SYNC_DISABLED: 'true' });
    expect(ran).toEqual([]);
  });
});
