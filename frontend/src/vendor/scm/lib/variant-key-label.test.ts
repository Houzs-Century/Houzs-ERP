import { describe, expect, test } from 'vitest';

import { variantKeyLabel, variantWords } from './variant-key-label';

describe('variantKeyLabel', () => {
  test('the owner example reads in plain words, not as its storage form', () => {
    expect(variantKeyLabel('fabriccode=brownie-01|seatheight=28|legheight=default', ''))
      .toBe('Fabric BROWNIE-01 · Seat height 28" · Leg height Default');
  });

  test('a bedframe key names every axis the form names', () => {
    expect(variantKeyLabel('fabriccode=bf-17|gap=15"|divanheight=8"|legheight=1"|totalheight=24"', ''))
      .toBe('Fabric BF-17 · Gap 15" · Divan height 8" · Leg height 1" · Total height 24"');
  });

  test('a bare number on a height axis gets the inch mark, once', () => {
    expect(variantKeyLabel('gap=16|legheight=2', '')).toBe('Gap 16" · Leg height 2"');
    expect(variantKeyLabel('legheight=2"', '')).toBe('Leg height 2"');
    expect(variantKeyLabel('seatheight=24.5', '')).toBe('Seat height 24.5"');
  });

  test('special orders are upper-case codes, comma separated', () => {
    expect(variantKeyLabel('fabriccode=pc151-01|special=hb fully covered,storage', ''))
      .toBe('Fabric PC151-01 · Special orders HB FULLY COVERED, STORAGE');
  });

  test('a single attribute needs no separator', () => {
    expect(variantKeyLabel('fabriccode=bf-16', '')).toBe('Fabric BF-16');
  });

  test('the unclassified bucket takes the caller-s word for it', () => {
    expect(variantKeyLabel('', '(unclassified)')).toBe('(unclassified)');
    expect(variantKeyLabel('', '')).toBe('');
  });

  test('null and undefined are the same absence as the empty bucket', () => {
    expect(variantKeyLabel(null, '(none)')).toBe('(none)');
    expect(variantKeyLabel(undefined, '(none)')).toBe('(none)');
    expect(variantKeyLabel('   ', '(none)')).toBe('(none)');
  });

  test('an unknown axis keeps its value and gets a capital', () => {
    expect(variantKeyLabel('note=a=b', '')).toBe('Note a=b');
  });

  test('a key with no = at all is passed through rather than mangled', () => {
    expect(variantKeyLabel('LEGACY-BUCKET', '')).toBe('LEGACY-BUCKET');
  });
});

describe('variantWords', () => {
  test('reads a stored key in plain words', () => {
    expect(variantWords('fabriccode=bf-17|gap=15"|divanheight=8"|legheight=1"')).toBe('Fabric BF-17 · Gap 15" · Divan height 8" · Leg height 1"');
  });
  test('an unclassified item has no words', () => {
    expect(variantWords('')).toBe('');
  });
});
