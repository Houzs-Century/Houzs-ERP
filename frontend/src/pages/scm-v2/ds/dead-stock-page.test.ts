import { describe, expect, it } from 'vitest';
import { assignGroups, exportMatrix } from './DeadExtraStock';
import { stickerFields } from '../../../vendor/scm/lib/ds-sticker-pdf';
import { isDsBatch, pieceNumberLabel, type DeadPiece, type DsTag } from '../../../vendor/scm/lib/dead-stock-queries';

const piece = (over: Partial<DeadPiece>): DeadPiece => ({
  key: 'k', warehouseId: 'W1', warehouseCode: 'BALAKONG', itemCode: 'CODY-(Q)', variantKey: '', productName: 'Cody', category: 'BEDFRAME',
  batchNo: 'HC-PO-1', qty: 1, unitCostSen: 45000, receivedAt: null, idleDays: 120, racks: ['L8.2'], consignment: false, acOpening: false,
  why: [], firstSeen: null, wanted: [], ...over,
});

describe('Dead & Extra Stock', () => {
  it('numbers ticked pieces with one same-warehouse transfer per warehouse', () => {
    const g = assignGroups([piece({ key: 'a' }), piece({ key: 'b', warehouseId: 'W2' }), piece({ key: 'c', qty: 2 })], (k) => (k === 'a' ? 'rack-1' : null));
    expect(g.map((x) => x.warehouseId)).toEqual(['W1', 'W2']);
    expect(g[0]!.items).toHaveLength(2);
    expect(g[0]!.items[0]).toMatchObject({ giveDs: true, batchNo: 'HC-PO-1', rackId: 'rack-1', qty: 1 });
  });

  it('exports the rows on screen with values in ringgit', () => {
    const tag = {
      dsNo: 'HC-DS001', sourceBatchNo: 'HC-PO-1', itemCode: 'CODY-(Q)', productName: 'Cody', category: 'BEDFRAME', variantKey: '', warehouseCode: 'BALAKONG',
      rackLabel: 'L8.2', onHand: 1, unitCostSen: 45000, status: 'FREE', condition: 'MINOR_DEFECT', soDocNo: null, doNo: null,
    } as unknown as DsTag;
    const m = exportMatrix([{ kind: 'piece', p: piece({ qty: 2 }) }, { kind: 'ds', t: tag }], () => 'Unknown');
    expect(m.header).toHaveLength(m.formats.length);
    expect(m.body[0]![9]).toBe(900);
    expect(m.body[1]![0]).toBe('HC-DS001');
    expect(m.body[1]![11]).toBe('Minor defect');
  });

  it('prints the variant axes on the sticker in a fixed order', () => {
    expect(stickerFields('fabriccode=pc151-02|seatheight=24|legheight=4')).toEqual([['Colour', 'PC151-02'], ['Seat height', '24"'], ['Leg height', '4"']]);
    expect(stickerFields('')).toEqual([]);
  });

  it('knows a DS batch from a PO batch', () => {
    expect(isDsBatch('2990-DS014')).toBe(true);
    expect(isDsBatch('2990-PO-2610-050')).toBe(false);
  });
  it('labels a piece with no batch from AutoCount opening stock as AC opening', () => {
    expect(pieceNumberLabel({ batchNo: null, acOpening: true })).toBe('AC opening');
    expect(pieceNumberLabel({ batchNo: null, acOpening: false })).toBe('No batch');
    expect(pieceNumberLabel({ batchNo: 'HC-PO-1', acOpening: true })).toBe('HC-PO-1');
  });
});
