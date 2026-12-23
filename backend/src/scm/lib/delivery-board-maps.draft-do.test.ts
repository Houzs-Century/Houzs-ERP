import { describe, expect, it } from 'vitest';
import { foldDos } from './delivery-board-maps';
import { BOARD_DATA_SQL } from './delivery-board-sql';
import type { DeliveryOrderExecRow } from '../routes/delivery-planning-fields';

const row = (id: string, status: string): DeliveryOrderExecRow =>
  ({ id, do_number: `DO-${id}`, so_doc_no: 'SO-1', status, driver_id: null } as unknown as DeliveryOrderExecRow);

describe('a DRAFT DO is on the Delivery Planning board like any DO (owner 2026-12-08)', () => {
  it('keeps the draft DO on its order, so the crew cells can write to it', () => {
    const { doByDoc, doIds } = foldDos([row('a', 'DRAFT')]);
    expect(doByDoc.get('SO-1')).toEqual([{ id: 'a', doNumber: 'DO-a', status: 'DRAFT', ownDate: null }]);
    expect(doIds).toEqual(['a']);
  });

  it('still drops a cancelled DO', () => {
    const { doByDoc } = foldDos([row('a', 'CANCELLED'), row('b', 'DRAFT')]);
    expect(doByDoc.get('SO-1')?.map((d) => d.id)).toEqual(['b']);
  });

  it('reads the crew and stops of draft DOs too', () => {
    expect(BOARD_DATA_SQL).toContain("<> 'CANCELLED'");
    expect(BOARD_DATA_SQL).not.toContain("NOT IN ('DRAFT', 'CANCELLED')");
  });
});
