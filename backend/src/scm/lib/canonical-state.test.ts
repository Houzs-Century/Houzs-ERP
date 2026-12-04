import { describe, expect, it } from 'vitest';
import { canonicalizeMyState, isCanonicalMyState, CANONICAL_MY_STATES, myStateLabel, myStateSpellings } from './canonical-state';

describe('canonicalizeMyState', () => {
  it('returns the input unchanged for null / undefined / empty', () => {
    expect(canonicalizeMyState(null)).toBeNull();
    expect(canonicalizeMyState(undefined)).toBeNull();
    expect(canonicalizeMyState('')).toBe('');
    expect(canonicalizeMyState('   ')).toBe('   ');
  });

  it('round-trips every canonical value unchanged (idempotency)', () => {
    for (const s of CANONICAL_MY_STATES) {
      expect(canonicalizeMyState(s)).toBe(s);
      expect(canonicalizeMyState(s)).toBe(canonicalizeMyState(canonicalizeMyState(s)!));
    }
  });

  it('maps PMS UPPERCASE list to canonical', () => {
    expect(canonicalizeMyState('JOHOR')).toBe('Johor');
    expect(canonicalizeMyState('PENANG')).toBe('Pulau Pinang');
    expect(canonicalizeMyState('KL')).toBe('Kuala Lumpur');
    expect(canonicalizeMyState('NEGERI SEMBILAN')).toBe('Negeri Sembilan');
    expect(canonicalizeMyState('MELAKA')).toBe('Melaka');
    expect(canonicalizeMyState('SELANGOR')).toBe('Selangor');
    expect(canonicalizeMyState('TERENGGANU')).toBe('Terengganu');
  });

  it('handles W.P. and Wilayah Persekutuan variants', () => {
    expect(canonicalizeMyState('W.P. Kuala Lumpur')).toBe('Kuala Lumpur');
    expect(canonicalizeMyState('WP KUALA LUMPUR')).toBe('Kuala Lumpur');
    expect(canonicalizeMyState('Wilayah Persekutuan Kuala Lumpur')).toBe('Kuala Lumpur');
    expect(canonicalizeMyState('W.P. Putrajaya')).toBe('Putrajaya');
    expect(canonicalizeMyState('W.P. Labuan')).toBe('Labuan');
  });

  it('handles common misspellings', () => {
    expect(canonicalizeMyState('Malacca')).toBe('Melaka');
    expect(canonicalizeMyState('Penang')).toBe('Pulau Pinang');
    expect(canonicalizeMyState('trengganu')).toBe('Terengganu');
    expect(canonicalizeMyState('N.S.')).toBe('Negeri Sembilan');
    expect(canonicalizeMyState('P.PINANG')).toBe('Pulau Pinang');
  });

  it('does NOT corrupt foreign state names when country is not MY', () => {
    expect(canonicalizeMyState('Guangdong', 'China')).toBe('Guangdong');
    expect(canonicalizeMyState('Central', 'Singapore')).toBe('Central');
    expect(canonicalizeMyState('California', 'USA')).toBe('California');
  });

  it('applies the mapping when country is Malaysia (any case)', () => {
    expect(canonicalizeMyState('PENANG', 'Malaysia')).toBe('Pulau Pinang');
    expect(canonicalizeMyState('penang', 'malaysia')).toBe('Pulau Pinang');
    expect(canonicalizeMyState('PENANG', 'MY')).toBe('Pulau Pinang');
    expect(canonicalizeMyState('PENANG', '')).toBe('Pulau Pinang');
  });

  it('returns unknown strings unchanged (never invents a state)', () => {
    expect(canonicalizeMyState('Atlantis')).toBe('Atlantis');
    expect(canonicalizeMyState('Mars')).toBe('Mars');
    expect(canonicalizeMyState('123')).toBe('123');
  });
});

describe('isCanonicalMyState', () => {
  it('accepts only exact canonical strings', () => {
    expect(isCanonicalMyState('Pulau Pinang')).toBe(true);
    expect(isCanonicalMyState('Kuala Lumpur')).toBe(true);
    expect(isCanonicalMyState('PENANG')).toBe(false);
    expect(isCanonicalMyState('KL')).toBe(false);
    expect(isCanonicalMyState('W.P. Kuala Lumpur')).toBe(false);
  });

  it('rejects null / empty', () => {
    expect(isCanonicalMyState(null)).toBe(false);
    expect(isCanonicalMyState(undefined)).toBe(false);
    expect(isCanonicalMyState('')).toBe(false);
  });
});

/* Owner 2026-12-04: a State column showed "Penang" and "Pulau Pinang" as two
   states. Every list labels, groups and filters through these two. */
describe('myStateLabel', () => {
  it('puts every spelling of a state under one label', () => {
    const penang = ['Penang', 'PENANG', ' penang ', 'Pulau Pinang', 'P.Pinang', 'P. PINANG', 'Pinang'];
    expect(new Set(penang.map(myStateLabel))).toEqual(new Set(['Pulau Pinang']));
    expect(myStateLabel('Malacca')).toBe('Melaka');
    expect(myStateLabel('N. Sembilan')).toBe('Negeri Sembilan');
    expect(myStateLabel('N.S.')).toBe('Negeri Sembilan');
    expect(myStateLabel('W.P. Kuala Lumpur')).toBe('Kuala Lumpur');
    expect(myStateLabel('WPKL')).toBe('Kuala Lumpur');
    expect(myStateLabel('Wilayah Persekutuan Putrajaya')).toBe('Putrajaya');
    expect(myStateLabel('WP Labuan')).toBe('Labuan');
    expect(myStateLabel('Trengganu')).toBe('Terengganu');
    expect(myStateLabel('Johor Bahru')).toBe('Johor');
  });

  it('keeps an unknown value, trimmed, and blanks as empty', () => {
    expect(myStateLabel(' Guangdong ')).toBe('Guangdong');
    expect(myStateLabel(null)).toBe('');
    expect(myStateLabel('  ')).toBe('');
  });
});

describe('myStateSpellings', () => {
  it('lists the stored spellings a filter on any one of them must match', () => {
    const s = myStateSpellings('Penang');
    for (const want of ['PULAU PINANG', 'PENANG', 'P.PINANG', 'P. PINANG', 'P PINANG']) expect(s).toContain(want);
    expect(myStateSpellings('Pulau Pinang').sort()).toEqual(s.sort());
    expect(myStateSpellings('negeri sembilan')).toEqual(expect.arrayContaining(['N.S.', 'N.S', 'NS', 'N. SEMBILAN']));
  });

  it('never mixes two states, and passes an unknown value through', () => {
    expect(myStateSpellings('Penang').some((v) => canonicalizeMyState(v) !== 'Pulau Pinang')).toBe(false);
    expect(myStateSpellings('Guangdong')).toEqual(['Guangdong']);
    expect(myStateSpellings('  ')).toEqual([]);
  });
});
