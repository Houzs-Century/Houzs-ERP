import { describe, expect, it } from 'vitest';
import { pcReturnNumbersByReceive } from './purchase-consignment-receives';

describe('pcReturnNumbersByReceive — PC Receive list "PC Return No." column', () => {
  it('lists every Return number under the Receive it came from, in the order given', () => {
    const map = pcReturnNumbersByReceive([
      { pc_receive_id: 'r1', return_number: 'PCT-2612-001' },
      { pc_receive_id: 'r1', return_number: 'PCT-2612-002' },
      { pc_receive_id: 'r2', return_number: 'PCT-2612-003' },
    ]);
    expect(map.get('r1')).toEqual(['PCT-2612-001', 'PCT-2612-002']);
    expect(map.get('r2')).toEqual(['PCT-2612-003']);
  });

  it('gives no entry for a Receive with no Return, so the column shows a dash', () => {
    const map = pcReturnNumbersByReceive([{ pc_receive_id: 'r1', return_number: 'PCT-2612-001' }]);
    expect(map.get('r9')).toBeUndefined();
  });

  it('skips a Return whose number is still null instead of listing "null"', () => {
    const map = pcReturnNumbersByReceive([{ pc_receive_id: 'r1', return_number: null }]);
    expect(map.get('r1')).toBeUndefined();
  });
});
