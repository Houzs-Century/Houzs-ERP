import { describe, expect, it } from 'vitest';
import { doOutsOf, shippedButOpenUnits, withoutShippedUnits, type OpenLot } from './shipped-open-lots';

const KL = 'wh-kl';
const PG = 'wh-pg';

const jagerLot: OpenLot = { id: 'b77f2376', warehouse_id: KL, item_code: 'JAGER-(Q)', batch_no: 'HC-PO-2610-142', qty_remaining: 1, received_at: '2026-10-20' };

describe('shippedButOpenUnits', () => {
  it('HC-DO-2611-122: an OUT that consumed no lot takes the unit off the lot its shipped_from names', () => {
    const outs = doOutsOf([{ id: '8b8a7ae3', source_doc_id: 'do-122', warehouse_id: KL, item_code: 'JAGER-(Q)', qty: 1 }], []);
    const gone = shippedButOpenUnits([jagerLot], outs, [{ doId: 'do-122', itemCode: 'JAGER-(Q)', pos: ['HC-PO-2610-142'] }]);
    expect(gone.get('b77f2376')).toBe(1);
    expect(withoutShippedUnits([jagerLot], gone)).toEqual([]);
  });

  it('an OUT its consumptions cover leaves every lot alone', () => {
    const outs = doOutsOf([{ id: 'm1', source_doc_id: 'do-1', warehouse_id: KL, item_code: 'JAGER-(Q)', qty: 1 }],
      [{ movement_id: 'm1', source_doc_id: 'do-1', item_code: 'JAGER-(Q)', qty_consumed: 1 }]);
    expect(shippedButOpenUnits([jagerLot], outs, [{ doId: 'do-1', itemCode: 'JAGER-(Q)', pos: ['HC-PO-2610-142'] }]).size).toBe(0);
  });

  it('a consumption with no movement id still covers its DO line', () => {
    const outs = doOutsOf([{ id: 'm1', source_doc_id: 'do-1', warehouse_id: KL, item_code: 'JAGER-(Q)', qty: 1 }],
      [{ movement_id: null, source_doc_id: 'do-1', item_code: 'JAGER-(Q)', qty_consumed: 1 }]);
    expect(outs[0]?.consumed).toBe(1);
  });

  it('only a lot of the named PO, same item, same warehouse', () => {
    const otherPo = { ...jagerLot, id: 'x1', batch_no: 'HC-PO-2610-125' };
    const otherWh = { ...jagerLot, id: 'x2', warehouse_id: PG };
    const outs = doOutsOf([{ id: 'm1', source_doc_id: 'do-1', warehouse_id: KL, item_code: 'JAGER-(Q)', qty: 1 }], []);
    const gone = shippedButOpenUnits([otherPo, otherWh], outs, [{ doId: 'do-1', itemCode: 'JAGER-(Q)', pos: ['HC-PO-2610-142'] }]);
    expect(gone.size).toBe(0);
  });

  it('an unstamped OUT takes nothing', () => {
    const outs = doOutsOf([{ id: 'm1', source_doc_id: 'do-1', warehouse_id: KL, item_code: 'JAGER-(Q)', qty: 1 }], []);
    expect(shippedButOpenUnits([jagerLot], outs, []).size).toBe(0);
  });
});
