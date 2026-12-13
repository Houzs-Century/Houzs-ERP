import { describe, expect, it } from 'vitest';
import { regionConfigFromRows, stateToRegionsFromConfig } from './delivery-board-regions';

/* Owner 2026-12-04: "Penang" and "Pulau Pinang" were two states. The board's
   state -> region fold must put every spelling in the bucket the mapping names. */
describe('delivery board region by state spelling', () => {
  const cfg = regionConfigFromRows(
    [{ id: 'r1', code: 'KL', name: 'KL/SEL', active: true }, { id: 'r2', code: 'NORTHERN', name: 'Northern', active: true }],
    [{ state_key: 'Pulau Pinang', region_id: 'r2' }, { state_key: 'N. Sembilan', region_id: 'r1' }],
  );

  it('an order saved as Penang lands in the Pulau Pinang mapping', () => {
    for (const s of ['Penang', 'PENANG', 'P.Pinang', 'Pulau Pinang', ' pulau  pinang ']) {
      expect(stateToRegionsFromConfig(cfg, s, null)).toEqual(['NORTHERN']);
    }
  });

  it('a mapping saved under a short spelling still catches the full name', () => {
    expect(stateToRegionsFromConfig(cfg, 'Negeri Sembilan', null)).toEqual(['KL']);
    expect(stateToRegionsFromConfig(cfg, 'NS', null)).toEqual(['KL']);
  });
});
