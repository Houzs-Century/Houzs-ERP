import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const rawCron = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
const rawWrangler = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');

const cron = rawCron.replace(/\r\n/g, '\n');
const wrangler = rawWrangler.replace(/\r\n/g, '\n');

describe('iTrack positions are pulled every minute (owner 2026-12-16)', () => {
  test('production has the every-minute trigger; staging has only its own timer for kept answers, and the review copy has none', () => {
    const lists = [...wrangler.matchAll(/^crons = \[([^\]]*)\]/gm)].map((m) => m[1] ?? '');
    expect(lists).toHaveLength(3);
    expect(lists[0]).toContain('"* * * * *"');
    expect(lists.slice(1).map((l) => l.trim())).toEqual(['"*/2 * * * *"', '']);
  });

  test('the minute slot runs the iTrack poll, the database memory recorder and the question for the 2990 product photos only, and the 5-minute slot neither of the first two', () => {
    const start = cron.indexOf('if (event.cron === "* * * * *")');
    const five = cron.indexOf('if (event.cron === "*/5 * * * *")');
    expect(start).toBeGreaterThan(-1);
    expect(five).toBeGreaterThan(start);
    const minute = cron.slice(start, five);
    expect(minute).toContain('pollItrack(env)');
    expect(minute).toContain('return;');
    expect(minute.match(/ctx\.waitUntil\(/g)).toHaveLength(3);
    expect(minute).toContain('recordDatabaseMemory(env, event.scheduledTime)');
    expect(minute).toContain('pullVenturePortalProductPhotos(env)');
    expect(cron.slice(five)).not.toContain('pollItrack(env)');
    expect(cron.slice(five)).not.toContain('recordDatabaseMemory(');
  });
});
