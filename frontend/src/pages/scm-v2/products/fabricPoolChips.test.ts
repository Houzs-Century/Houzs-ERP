import { describe, expect, test } from 'vitest';
import { seriesTick, toggleSeries } from './fabricPoolChips';
import { fabricAllowedByPool } from '../../../vendor/shared/fabric-pool';

const CG = ['CG-001', 'CG-002', 'CG-003'];
const WEA = ['WEA-01', 'WEA-02'];

describe('seriesTick (2990-0082)', () => {
  test('a pool that names every colour of a series shows the series ticked', () => {
    expect(seriesTick(['WEA-01', 'WEA-02', 'CG-001'], 'WEA', WEA)).toEqual({ state: 'all', picked: 2 });
  });
  test('a pool that names the series itself shows it ticked', () => {
    expect(seriesTick(['CG'], 'CG', CG)).toEqual({ state: 'all', picked: 3 });
  });
  test('a pool that names some colours shows the series part ticked', () => {
    expect(seriesTick(['CG-001', 'CG-003'], 'CG', CG)).toEqual({ state: 'some', picked: 2 });
  });
  test('a pool that names none of a series shows it unticked', () => {
    expect(seriesTick(['WEA-01', 'WEA-02'], 'CG', CG)).toEqual({ state: 'none', picked: 0 });
  });
  test('an empty pool shows nothing ticked', () => {
    expect(seriesTick([], 'CG', CG)).toEqual({ state: 'none', picked: 0 });
  });
  test('a stray space in the pool still counts, as the save gate reads it', () => {
    expect(seriesTick(['CG '], 'CG', CG).state).toBe('all');
  });
});

describe('toggleSeries (2990-0082)', () => {
  test('ticking an unticked series lets every colour of it be picked', () => {
    const next = toggleSeries(['WEA-01', 'WEA-02'], 'CG', CG);
    expect(next).toEqual(['WEA-01', 'WEA-02', 'CG']);
    expect(fabricAllowedByPool(next, 'CG-002', 'CG')).toBe(true);
  });
  test('ticking a part-ticked series swaps its colours for the series', () => {
    expect(toggleSeries(['CG-001', 'WEA-01'], 'CG', CG)).toEqual(['WEA-01', 'CG']);
  });
  test('unticking a series held as colours removes every colour of it', () => {
    const next = toggleSeries(['WEA-01', 'WEA-02', 'CG-001'], 'WEA', WEA);
    expect(next).toEqual(['CG-001']);
    expect(fabricAllowedByPool(next, 'WEA-01', 'WEA')).toBe(false);
  });
  test('unticking a series held by name and by colour removes both', () => {
    expect(toggleSeries(['CG', 'CG-001', 'WEA-01'], 'CG', CG)).toEqual(['WEA-01']);
  });
  test('entries of other series, retired ones included, are kept', () => {
    expect(toggleSeries(['OLD-99', 'WEA-01'], 'CG', CG)).toEqual(['OLD-99', 'WEA-01', 'CG']);
  });
});
