import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { addMonths, splitSales } from './forecast-auto';

describe('the two copies of this module are the same file', () => {
  test('backend/src/scm/shared/forecast-auto.ts is byte-identical to this one', () => {
    const here = resolve(process.cwd(), 'src/vendor/shared/forecast-auto.ts');
    const there = resolve(process.cwd(), '../backend/src/scm/shared/forecast-auto.ts');
    const norm = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
    const a = norm(there);
    expect(a.length).toBeGreaterThan(500);
    expect(a).toBe(norm(here));
  });

  test('the copy works the forecast out, not a stub', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(splitSales(300, { a: 1, b: 2 }, null)).toEqual({ a: 100, b: 200 });
  });
});
