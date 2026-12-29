import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { departmentParts } from './forecast-departments';
import { splitByWeights } from './forecast-pnl';

describe('the forecast by department works out the same on both sides', () => {
  test.each(['forecast-departments.ts', 'forecast-places.ts', 'forecast-pnl.ts', 'forecast-rebates.ts', 'opex-rate.ts', 'report-laying.ts'])('backend/src/scm/shared/%s is byte-identical to the copy here', (file) => {
    const norm = (p: string) => readFileSync(resolve(process.cwd(), p, file), 'utf8').replace(/\r\n/g, '\n');
    const server = norm('../backend/src/scm/shared');
    expect(server.length).toBeGreaterThan(500);
    expect(server).toBe(norm('src/vendor/shared'));
  });

  test('the copies split a figure, not stubs', () => {
    expect(departmentParts(2_000, { operation: 750, ga: 250 }, 'none')).toEqual({ operation: 1_500, ga: 500 });
    expect(splitByWeights(100, undefined, 'ga')).toEqual({ ga: 100 });
  });
});
