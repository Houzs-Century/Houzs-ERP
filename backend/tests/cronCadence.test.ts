import { describe, expect, it } from 'vitest';
import { planningRefreshDue } from '../src/scm/lib/cron-cadence';
import { JOB_CADENCE_MIN } from '../src/services/jobHealth';
import { PROCOV_SOFT_SECONDS } from '../src/scm/routes/procurement-overview';

const at = (iso: string) => Date.parse(iso);

describe('schedule A: MRP and Procurement Overview cadence', () => {
  it('runs every 30 min Mon-Sat 08:00-20:00 MYT (00:00-12:00 UTC), YH 14 Dec 2026', () => {
    expect(planningRefreshDue(at('2026-12-02T00:00:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-02T03:30:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-02T03:45:00Z'))).toBe(false);
    expect(planningRefreshDue(at('2026-12-05T11:15:00Z'))).toBe(false);
    expect(planningRefreshDue(at('2026-12-05T11:30:00Z'))).toBe(true);
  });

  it('runs only the :00 tick at night and on Sunday', () => {
    expect(planningRefreshDue(at('2026-12-02T12:00:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-02T12:15:00Z'))).toBe(false);
    expect(planningRefreshDue(at('2026-12-02T23:45:00Z'))).toBe(false);
    expect(planningRefreshDue(at('2026-12-06T04:00:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-06T04:30:00Z'))).toBe(false);
  });

  it('counts 24 + 12 runs on a weekday and 24 on Sunday', () => {
    const runs = (day: string) => Array.from({ length: 96 }, (_, i) => at(`${day}T00:00:00Z`) + i * 15 * 60_000).filter(planningRefreshDue).length;
    expect(runs('2026-12-02')).toBe(36);
    expect(runs('2026-12-06')).toBe(24);
  });

  it('never leaves a gap longer than the cadence System Health expects', () => {
    const due = Array.from({ length: 96 * 7 }, (_, i) => at('2026-11-30T00:00:00Z') + i * 15 * 60_000).filter(planningRefreshDue);
    const gapMin = Math.max(...due.slice(1).map((t, i) => (t - due[i]) / 60_000));
    expect(gapMin).toBe(60);
    expect(JOB_CADENCE_MIN['mrp-snapshot']).toBe(gapMin);
    expect(JOB_CADENCE_MIN['procurement-overview']).toBe(gapMin);
  });

  it('keeps the Procurement Overview cache fresh across the longest office-hours gap', () => {
    const due = Array.from({ length: 48 }, (_, i) => at('2026-12-02T00:00:00Z') + i * 15 * 60_000).filter(planningRefreshDue);
    const gapSec = Math.max(...due.slice(1).map((t, i) => (t - due[i]!) / 1000));
    expect(PROCOV_SOFT_SECONDS).toBeGreaterThan(gapSec);
  });
});
