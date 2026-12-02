import { describe, expect, it } from 'vitest';
import { planningRefreshDue } from '../src/scm/lib/cron-cadence';

const at = (iso: string) => Date.parse(iso);

describe('schedule A: MRP and Procurement Overview cadence', () => {
  it('runs every 15 min Mon-Sat 08:00-20:00 MYT (00:00-12:00 UTC)', () => {
    expect(planningRefreshDue(at('2026-12-02T00:00:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-02T03:45:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-05T11:45:00Z'))).toBe(true);
  });

  it('runs only the :00 tick at night and on Sunday', () => {
    expect(planningRefreshDue(at('2026-12-02T12:00:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-02T12:15:00Z'))).toBe(false);
    expect(planningRefreshDue(at('2026-12-02T23:45:00Z'))).toBe(false);
    expect(planningRefreshDue(at('2026-12-06T04:00:00Z'))).toBe(true);
    expect(planningRefreshDue(at('2026-12-06T04:30:00Z'))).toBe(false);
  });

  it('counts 48 + 12 runs on a weekday and 24 on Sunday', () => {
    const runs = (day: string) => Array.from({ length: 96 }, (_, i) => at(`${day}T00:00:00Z`) + i * 15 * 60_000).filter(planningRefreshDue).length;
    expect(runs('2026-12-02')).toBe(60);
    expect(runs('2026-12-06')).toBe(24);
  });
});
