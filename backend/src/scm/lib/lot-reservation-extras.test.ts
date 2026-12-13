import { describe, expect, it } from 'vitest';
import { draftDosBySo } from './lot-reservation-extras';

describe('draftDosBySo', () => {
  it('names the draft DOs of an SO that carry the item, and only those', () => {
    const out = draftDosBySo(
      [{ id: 'd1', do_number: 'DO-2', so_doc_no: 'SO-1' }, { id: 'd2', do_number: 'DO-1', so_doc_no: 'SO-1' }, { id: 'd3', do_number: 'DO-3', so_doc_no: 'SO-2' }],
      [{ delivery_order_id: 'd1' }, { delivery_order_id: 'd2' }],
    );
    expect(out.get('SO-1')).toEqual(['DO-1', 'DO-2']);
    expect(out.has('SO-2')).toBe(false);
  });
});
