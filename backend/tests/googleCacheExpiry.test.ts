/* Google Maps data kept at most 29 days (owner 2026-12-17, option B): address lookups are
   deleted, a lorry day keeps its distance and time and loses its route line and coordinates. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXPIRED_STOP_KEY, GOOGLE_CACHE_DAYS, googleCacheCutoff, isPastGoogleWindow } from '../src/scm/lib/google-cache-expiry';
import { computeDayRoutes } from '../src/scm/lib/lorry-day-runs';

const NOW = new Date('2026-12-17T16:05:00Z');

describe('the 29-day window', () => {
  it('cuts off 29 days before now', () => {
    expect(googleCacheCutoff(NOW)).toBe('2026-11-18T16:05:00.000Z');
  });

  it('treats a route date older than 29 Malaysia days as past the window', () => {
    expect(isPastGoogleWindow('2026-11-18', NOW)).toBe(true);
    expect(isPastGoogleWindow('2026-11-19', NOW)).toBe(false);
    expect(isPastGoogleWindow('2026-12-17', NOW)).toBe(false);
  });

  it('never asks Google again for a lorry day past the window', async () => {
    const sb = { from: () => { throw new Error('no read expected'); } } as never;
    await expect(computeDayRoutes(sb, { GOOGLE_MAPS_API_KEY: 'k' } as never, '2026-10-30')).resolves.toEqual([]);
  });
});

describe('the nightly pg_cron job', () => {
  const sql = readFileSync(new URL('../src/db/migrations-pg/20261217T1600_google_cache_expiry_pg_cron.sql', import.meta.url), 'utf8');

  it('deletes and clears on the same window the reads skip', () => {
    expect(sql.match(/interval '(\d+) days'/g)!.slice(0, 2)).toEqual([`interval '${GOOGLE_CACHE_DAYS} days'`, `interval '${GOOGLE_CACHE_DAYS} days'`]);
  });

  it('marks a cleared lorry day the way computeDayRoutes reads it', () => {
    expect(sql).toContain(`stop_key = '${EXPIRED_STOP_KEY}'`);
    expect(sql).toContain(`stop_key <> '${EXPIRED_STOP_KEY}'`);
  });

  it('keeps distance and time: only the route line and the stop coordinates are cleared', () => {
    expect(sql).toMatch(/SET polyline = NULL, stop_key = 'expired'\n/);
    expect(sql).not.toMatch(/SET[^;]*distance_m/);
  });

  it('runs at 00:05 Malaysia time, 16:05 UTC', () => {
    expect(sql).toContain("'google-cache-expiry',\n  '5 16 * * *'");
  });
});
