import { describe, expect, it, vi } from 'vitest';
import { cachedSwr, writeSwr } from '../src/scm/lib/kv-swr';
import { planningRefreshDue, planningRefreshStepMin } from '../src/scm/lib/cron-cadence';
import { JOB_CADENCE_MIN } from '../src/services/jobHealth';
import { PROCOV_HARD_SECONDS, PROCOV_SOFT_SECONDS } from '../src/scm/routes/procurement-overview';

const started = vi.hoisted(() => [] as string[]);
vi.mock('../src/services/jobRuns', () => ({
  jobTracker: () => async (job: string) => { started.push(job); return {}; },
  markStaleJobRuns: vi.fn(),
  purgeOldJobRuns: vi.fn(),
}));
const worker = (await import('../src/index')).default;

const at = (iso: string) => Date.parse(iso);
const quarterHours = (from: string, n: number) => Array.from({ length: n }, (_, i) => at(from) + i * 15 * 60_000);

async function ticksStarting(job: string, ticks: number[]): Promise<number[]> {
  const due: number[] = [];
  for (const scheduledTime of ticks) {
    started.length = 0;
    const pending: Promise<unknown>[] = [];
    await worker.scheduled(
      { cron: '*/15 * * * *', scheduledTime } as never, {} as never,
      { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as never,
    );
    await Promise.all(pending);
    if (started.includes(job)) due.push(scheduledTime);
  }
  return due;
}

describe('schedule A: MRP cadence', () => {
  it('runs every 30 min Mon-Sat 07:45-19:45 MYT (23:45-11:45 UTC), YH 14 Dec 2026', () => {
    expect(planningRefreshDue(at('2026-12-01T23:45:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-02T00:15:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-02T03:45:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-02T03:30:00Z'))).toBe(false);
    expect(planningRefreshDue(at('2026-12-05T11:15:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-05T11:30:00Z'))).toBe(false);
  });

  it('runs only the :45 tick at night and on Sunday', () => {
    expect(planningRefreshDue(at('2026-12-02T12:00:00Z'))).toBe(false);
    expect(planningRefreshDue(at('2026-12-02T12:15:00Z'))).toBe(false);
    expect(planningRefreshDue(at('2026-12-02T12:45:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-06T04:15:00Z'))).toBe(false);
    expect(planningRefreshDue(at('2026-12-06T04:45:00Z'))).toBe(true);
  });

  it('never starts on a :00 or :30 tick, just before the half-hourly jobs, nor with the Procurement Overview (database froze 28 and 29 Dec 2026)', async () => {
    const week = quarterHours('2026-11-30T00:00:00Z', 96 * 7);
    expect(week.filter(planningRefreshDue).filter((t) => new Date(t).getUTCMinutes() % 30 === 0)).toEqual([]);
    const overview = await ticksStarting('procurement-overview', week);
    expect(overview.filter(planningRefreshDue)).toEqual([]);
  });

  it('counts 24 + 12 runs on a weekday and 24 on Sunday', () => {
    const runs = (day: string) => quarterHours(`${day}T00:00:00Z`, 96).filter(planningRefreshDue).length;
    expect(runs('2026-12-02')).toBe(36);
    expect(runs('2026-12-06')).toBe(24);
  });

  it('never leaves a gap longer than the cadence System Health expects', () => {
    const due = quarterHours('2026-11-30T00:00:00Z', 96 * 7).filter(planningRefreshDue);
    const gapMin = Math.max(...due.slice(1).map((t, i) => (t - due[i]) / 60_000));
    expect(gapMin).toBe(60);
    expect(JOB_CADENCE_MIN['mrp-snapshot']).toBe(gapMin);
  });

  it('planningRefreshStepMin says how long until the next run, for every run of the week', () => {
    const due = quarterHours('2026-11-30T00:00:00Z', 96 * 8).filter(planningRefreshDue);
    expect(due.slice(0, -1).map(planningRefreshStepMin)).toEqual(due.slice(1).map((t, i) => (t - due[i]!) / 60_000));
  });

  it('is what the worker runs mrp-snapshot on', async () => {
    const day = quarterHours('2026-12-02T00:00:00Z', 96);
    expect(await ticksStarting('mrp-snapshot', day)).toEqual(day.filter(planningRefreshDue));
  });
});

describe('the deploy watchdog is started by the worker itself', () => {
  it('on every 15-minute tick, day and night', async () => {
    const day = quarterHours('2026-12-06T00:00:00Z', 96);
    expect(await ticksStarting('deploy-watchdog', day)).toEqual(day);
    expect(JOB_CADENCE_MIN['deploy-watchdog']).toBe(15);
  });
});

describe('the Procurement Overview is rebuilt once an hour, day and night', () => {
  it('starts 24 times on a weekday and on a Sunday, on the :00 tick', async () => {
    for (const day of ['2026-12-02', '2026-12-06']) {
      const due = await ticksStarting('procurement-overview', quarterHours(`${day}T00:00:00Z`, 96));
      expect(due).toHaveLength(24);
      expect(due.every((t) => new Date(t).getUTCMinutes() === 0)).toBe(true);
    }
  });

  it('never leaves a gap longer than System Health expects or the cached copy stays fresh', async () => {
    const due = await ticksStarting('procurement-overview', quarterHours('2026-11-30T00:00:00Z', 96 * 7));
    const gapMin = Math.max(...due.slice(1).map((t, i) => (t - due[i]!) / 60_000));
    expect(gapMin).toBe(60);
    expect(JOB_CADENCE_MIN['procurement-overview']).toBe(gapMin);
    expect(PROCOV_SOFT_SECONDS).toBeGreaterThan(gapMin * 60);
  });

  it('serves a copy 60 minutes old without a rebuild', async () => {
    const store = new Map<string, string>();
    const kv = {
      get: async (k: string) => JSON.parse(store.get(k) ?? 'null'),
      put: async (k: string, v: string) => void store.set(k, v),
    } as unknown as KVNamespace;
    await writeSwr(kv, 'k', 'kept', PROCOV_SOFT_SECONDS, PROCOV_HARD_SECONDS, 0);
    const compute = vi.fn(async () => 'rebuilt');
    const waitUntil = vi.fn();
    const r = await cachedSwr({
      kv, key: 'k', softSeconds: PROCOV_SOFT_SECONDS, hardSeconds: PROCOV_HARD_SECONDS,
      compute, cacheable: () => true, waitUntil, now: () => 60 * 60_000,
    });
    expect(r).toMatchObject({ result: 'kept', source: 'fresh' });
    expect(compute).not.toHaveBeenCalled();
    expect(waitUntil).not.toHaveBeenCalled();
  });
});
