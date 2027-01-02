import { beforeEach, describe, expect, it, vi } from 'vitest';

const { started, failed, fns } = vi.hoisted(() => {
  const ok = async () => ({ companies: [] });
  return {
    started: [] as string[],
    failed: [] as string[],
    fns: { catalogue: vi.fn(ok), attendance: vi.fn(ok), commission: vi.fn(ok), retail: vi.fn(ok), photos: vi.fn(ok) },
  };
});
vi.mock('../src/services/jobRuns', () => ({
  jobTracker: () => async (job: string, work: () => Promise<unknown>) => {
    started.push(job);
    if (!job.startsWith('vp-') || job === 'vp-feed') return { companies: [] };
    try { return await work(); } catch (e) { failed.push(job); throw e; }
  },
  markStaleJobRuns: vi.fn(),
  purgeOldJobRuns: vi.fn(),
}));
vi.mock('../src/scm/lib/venture-portal-catalogue', async (orig) => ({ ...(await orig<object>()), pushVenturePortalCatalogue: fns.catalogue }));
vi.mock('../src/scm/lib/venture-portal-attendance', async (orig) => ({ ...(await orig<object>()), pushVenturePortalAttendance: fns.attendance }));
vi.mock('../src/scm/lib/venture-portal-commission', async (orig) => ({ ...(await orig<object>()), pushVenturePortalCommission: fns.commission }));
vi.mock('../src/scm/lib/venture-portal-retail', async (orig) => ({ ...(await orig<object>()), pushVenturePortalRetail: fns.retail }));
vi.mock('../src/scm/lib/venture-portal-delivery-photos', async (orig) => ({ ...(await orig<object>()), pushVenturePortalDeliveryPhotos: fns.photos }));

const worker = (await import('../src/index')).default;

async function slot(cron: string, vars: Record<string, unknown>) {
  started.length = 0;
  failed.length = 0;
  const pending: Promise<unknown>[] = [];
  await worker.scheduled({ cron, scheduledTime: Date.parse('2027-01-04T04:10:00Z') } as never, vars as never,
    { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} } as never);
  await Promise.allSettled(pending);
}

const AUTOCOUNT = ['so-pull', 'ac-writeback', 'ac-relink-sweep', 'ac-delivery-dates'];

describe('the five-minute slot', () => {
  beforeEach(() => {
    for (const k of ['log', 'error', 'warn'] as const) vi.spyOn(console, k).mockImplementation(() => {});
  });

  it('starts no AutoCount job while the AutoCount switch is off, and all four when it is on', async () => {
    await slot('*/5 * * * *', { AUTOCOUNT_SYNC_DISABLED: 'true' });
    expect(started.filter((j) => AUTOCOUNT.includes(j))).toEqual([]);
    await slot('*/5 * * * *', { AUTOCOUNT_SYNC_DISABLED: 'false' });
    expect(started.filter((j) => AUTOCOUNT.includes(j)).sort()).toEqual([...AUTOCOUNT].sort());
  });

  it('records each Venture Portal feed as its own run; a refused one fails and the next still goes', async () => {
    fns.attendance.mockResolvedValueOnce({ companies: [{ companyId: 1, action: 'refused_unchanged' }] } as never);
    await slot('*/5 * * * *', { AUTOCOUNT_SYNC_DISABLED: 'true' });
    expect(started.filter((j) => j.startsWith('vp-'))).toEqual(['vp-feed', 'vp-catalogue', 'vp-attendance', 'vp-commission', 'vp-retail', 'vp-delivery-photos']);
    expect(failed).toEqual(['vp-attendance']);
    expect(started).toContain('gps-velocity');
  });
});

describe('the every-minute slot', () => {
  it('keeps a note when the iTrack call fails', async () => {
    const put = vi.fn(async (_key: string, _value: string) => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ code: 20001 })));
    await slot('* * * * *', { ITRACK_ACCOUNT: 'zztest', ITRACK_PASSWORD: 'zztest', SESSION_CACHE: { get: async () => null, put, delete: async () => {} } });
    vi.unstubAllGlobals();
    expect(put.mock.calls.filter(([key]) => key === 'gps:failing:itrack')).toHaveLength(1);
  });
});
