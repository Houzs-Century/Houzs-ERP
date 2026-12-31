/* Every cron slot in wrangler.toml has its branch in scheduled(), and the delivered-and-invoiced jobs run apart from the 10:00 batch (owner 2026-12-21). */
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const index = read('../src/index.ts');
const crons = [...(/^crons = \[([^\]]*)\]/m.exec(read('../wrangler.toml'))?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
const branches = [...index.matchAll(/event\.cron === "([^"]+)"/g)].map((m) => ({ cron: m[1]!, at: m.index }));
const slot = (cron: string): string => {
  const i = branches.findIndex((b) => b.cron === cron);
  return index.slice(branches[i]!.at, branches[i + 1]?.at);
};
const tracked = (cron: string) => [...slot(cron).matchAll(/track\("([a-z0-9-]+)"/g)].map((m) => m[1]!);

describe('the cron slots', () => {
  test('each trigger has one branch, and each branch has its trigger', () => {
    expect(crons.length).toBeGreaterThan(0);
    expect(branches.map((b) => b.cron).sort()).toEqual([...crons].sort());
  });

  test('delivered orders and their invoices have their own slot at 10:10, one after another', () => {
    expect(tracked('10 2 * * *')).toEqual(['deliver-due', 'final-invoice', 'delivery-invoice', 'return-credit']);
    expect(slot('10 2 * * *').match(/ctx\.waitUntil\(/g)).toHaveLength(1);
    expect(tracked('0 2 * * *')).not.toContain('deliver-due');
  });

  test('the half-hourly group never starts in the same minute as the five or fifteen minute groups', () => {
    const minutes = crons.find((c) => c.startsWith('3,33'))!.split(' ')[0]!.split(',').map(Number);
    expect(minutes).toHaveLength(2);
    expect(minutes.filter((m) => m % 5 === 0)).toEqual([]);
  });

  test('the service case digest runs in the half-hourly slot, away from the 10:00 batch that runs out of memory', () => {
    expect(tracked('3,33 * * * *')).toContain('assr-digest');
    expect(tracked('0 2 * * *')).not.toContain('assr-digest');
    expect(slot('3,33 * * * *')).toMatch(/if \(h === 2\) \{\s*ctx\.waitUntil\(\s*track\("assr-digest"/);
  });
});
