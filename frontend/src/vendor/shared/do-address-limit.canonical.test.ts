import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { DO_ADDRESS_LINE_MAX } from './do-address-limit';

test('backend/src/scm/shared/do-address-limit.ts is byte-identical to this copy', () => {
  const norm = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n');
  expect(norm('../backend/src/scm/shared/do-address-limit.ts')).toBe(norm('src/vendor/shared/do-address-limit.ts'));
  expect(DO_ADDRESS_LINE_MAX).toBe(100);
});
