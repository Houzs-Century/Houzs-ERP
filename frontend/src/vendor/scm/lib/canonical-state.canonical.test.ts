import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';
import { myStateLabel } from './canonical-state';
import { regionOf } from '../../shared/logistic-region';

/* One Malaysian state vocabulary, two copies: the backend labels and filters
 * with backend/src/scm/lib/canonical-state.ts, every list column here with this
 * one. If they drift, a State column groups "Penang" apart from "Pulau Pinang"
 * again while the server filter treats them as one (owner 2026-12-04). */
describe('the state vocabulary is one file on both sides', () => {
  const norm = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n');

  test('backend/src/scm/lib/canonical-state.ts is byte-identical to this one', () => {
    const fe = norm('src/vendor/scm/lib/canonical-state.ts');
    expect(fe).toContain('export function myStateLabel');
    expect(norm('../backend/src/scm/lib/canonical-state.ts')).toBe(fe);
  });

  test('a State column groups every spelling of a state as one value', () => {
    const cells = ['Penang', 'Pulau Pinang', 'P.Pinang', 'PENANG', 'Johor', 'JOHOR', 'Malacca', 'Melaka'];
    expect([...new Set(cells.map(myStateLabel))]).toEqual(['Pulau Pinang', 'Johor', 'Melaka']);
  });

  test('every spelling falls in the same Logistic Overview region', () => {
    for (const s of ['Penang', 'P.Pinang', 'Pulau Pinang']) expect(regionOf(s)).toBe('Northern');
    for (const s of ['N.S.', 'N. Sembilan', 'Negeri Sembilan']) expect(regionOf(s)).toBe('Southern');
    expect(regionOf('Wilayah Persekutuan Labuan')).toBe('East Malaysia');
    expect(regionOf('W.P. Kuala Lumpur')).toBe('KL / Selangor');
  });
});
