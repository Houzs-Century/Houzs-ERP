import { beforeEach, describe, expect, it, vi } from 'vitest';

const { started, failed, fns } = vi.hoisted(() => {
  const ok = async () => ({ companies: [] });
  return {
    started: [] as string[],
    failed: [] as string[],
    fns: { catalogue: vi.fn(ok), attendance: vi.fn(ok), commission: vi.fn(ok), retail: vi.fn(ok), photos: vi.fn(ok), productPhotos: vi.fn(ok) },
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
vi.mock('../src/scm/lib/venture-portal-product-photos', async (orig) => ({ ...(await orig<object>()), pullVenturePortalProductPhotos: fns.productPhotos }));

const worker = (await import('../src/index')).default;

async function slot(cron: string, vars: Record<string, string>, at = '2027-01-04T04:10:00Z') {
  started.length = 0;
  failed.length = 0;
  const pending: Promise<unknown>[] = [];
  await worker.scheduled({ cron, scheduledTime: Date.parse(at) } as never, vars as never,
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
    expect(started.filter((j) => j.startsWith('vp-'))).toEqual(['vp-product-photos', 'vp-feed', 'vp-catalogue', 'vp-attendance', 'vp-commission', 'vp-retail', 'vp-delivery-photos']);
    expect(failed).toEqual(['vp-attendance']);
    expect(started).toContain('gps-velocity');
  });

  it('asks Marketing for the product photos every minute, once: recorded in the five-minute slot, unrecorded between', async () => {
    const asked = async (cron: string, at: string) => {
      fns.productPhotos.mockClear();
      await slot(cron, { AUTOCOUNT_SYNC_DISABLED: 'true' }, at);
      return [fns.productPhotos.mock.calls.length, started.includes('vp-product-photos')];
    };
    expect(await asked('*/5 * * * *', '2027-01-04T04:10:00Z')).toEqual([1, true]);
    expect(await asked('* * * * *', '2027-01-04T04:10:00Z')).toEqual([0, false]);
    for (const m of ['11', '12', '13', '14']) expect(await asked('* * * * *', `2027-01-04T04:${m}:00Z`)).toEqual([1, false]);
    fns.productPhotos.mockRejectedValueOnce(new Error('down'));
    await expect(asked('* * * * *', '2027-01-04T04:16:00Z')).resolves.toEqual([1, false]);
  });
});
