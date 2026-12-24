import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { addressLineTwoView } from './address-two-lines';

test('backend/src/scm/shared/address-two-lines.ts is byte-identical to this copy', () => {
  const norm = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n');
  expect(norm('../backend/src/scm/shared/address-two-lines.ts')).toBe(norm('src/vendor/shared/address-two-lines.ts'));
  expect(addressLineTwoView('Batu 5, Jalan Kuala', 'Selangor', null, { postcode: '45000', city: 'Kuala Selangor', state: 'Selangor' }))
    .toBe('Batu 5, Jalan Kuala Selangor');
});
