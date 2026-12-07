import { useState } from 'react';
import { describe, expect, test } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { bucketKey, NO_BUCKET_PICKED, poolDocBatches, type AdjustBucket } from './stock-adjustment-buckets';

/* The DECREASE picker used to identify the chosen bucket by "variant_key ||
 * batch_no". The no-variant, no-batch bucket has both empty, so picking it was
 * indistinguishable from picking nothing — the <select> reverted to its
 * placeholder and the save gate kept blocking, leaving that lot un-decreasable
 * (owner report 2026-09-17: AMN-SOFA PILLOW no-batch stock at KL warehouse). */
describe('bucketKey — the DECREASE picker identity', () => {
  test('the no-variant, no-batch bucket has a non-empty key, distinct from "nothing picked"', () => {
    const key = bucketKey({ variant_key: '', batch_no: null });
    expect(key).not.toBe(NO_BUCKET_PICKED);
    expect(key.length).toBeGreaterThan(0);
  });

  test('a no-batch bucket and a batched bucket of the same SKU get different keys', () => {
    const plain = bucketKey({ variant_key: '', batch_no: null });
    const batched = bucketKey({ variant_key: '', batch_no: 'HC-PO-009981' });
    expect(plain).not.toBe(batched);
  });

  test('a variant-only bucket and a batch-only bucket do not collide', () => {
    expect(bucketKey({ variant_key: 'A', batch_no: null }))
      .not.toBe(bucketKey({ variant_key: '', batch_no: 'A' }));
  });

  test('round-trips: every bucket is found again by its own key', () => {
    const buckets: AdjustBucket[] = [
      { variant_key: '', batch_no: null },
      { variant_key: '', batch_no: 'HC-PO-009981' },
      { variant_key: 'FABRIC-BLUE', batch_no: null },
    ];
    for (const b of buckets) {
      const found = buckets.find((x) => bucketKey(x) === bucketKey(b));
      expect(found).toBe(b);
    }
    expect(buckets.map(bucketKey)).not.toContain(NO_BUCKET_PICKED);
  });
});

function TakeFromPicker({ buckets, onPicked }: { buckets: AdjustBucket[]; onPicked: (k: string) => void }) {
  const [pickedKey, setPickedKey] = useState<string>(NO_BUCKET_PICKED);
  return (
    <select
      aria-label="take-from"
      value={pickedKey}
      onChange={(e) => { setPickedKey(e.target.value); onPicked(e.target.value); }}
    >
      <option value={NO_BUCKET_PICKED}>— Pick which batch / variant —</option>
      {buckets.map((b) => (
        <option key={bucketKey(b)} value={bucketKey(b)}>
          {(b.batch_no || 'No batch')} · {(b.variant_key || 'plain')}
        </option>
      ))}
    </select>
  );
}

describe('the "Take from" select round-trips the no-batch bucket', () => {
  test('picking the no-batch lot reports its key and the select keeps it selected', () => {
    const picks: string[] = [];
    const buckets: AdjustBucket[] = [
      { variant_key: '', batch_no: null },
      { variant_key: '', batch_no: 'HC-PO-009981' },
    ];
    render(<TakeFromPicker buckets={buckets} onPicked={(k) => picks.push(k)} />);
    const select = screen.getByLabelText('take-from') as HTMLSelectElement;

    fireEvent.change(select, { target: { value: bucketKey(buckets[0]) } });

    expect(picks.at(-1)).toBe(bucketKey(buckets[0]));
    expect(picks.at(-1)).not.toBe(NO_BUCKET_PICKED);
    expect(select.value).toBe(bucketKey(buckets[0]));
  });
});

describe('poolDocBatches — company 1 writes off SA / STK stock as one pool', () => {
  const b = (batch_no: string | null, qty: number, variant_key = '') => ({ variant_key, batch_no, qty });

  test('+2 from one SA and +3 from another show as one No-batch bucket of 5; a PO batch stays apart', () => {
    const out = poolDocBatches([b('HC-SA-2612-001', 2), b('HC-SA-2612-005', 3), b('HC-PO-2611-004', 10)], true);
    expect(out).toEqual([b(null, 5), b('HC-PO-2611-004', 10)]);
  });

  test('un-batched and stock-take stock join the same pool, per variant', () => {
    const out = poolDocBatches([b(null, 1, 'A'), b('HC-STK-2612-001', 4, 'A'), b('HC-STK-2612-001', 2, 'B')], true);
    expect(out).toEqual([b(null, 5, 'A'), b(null, 2, 'B')]);
  });

  test('another company keeps every batch as its own bucket', () => {
    const input = [b('2990-SA-2612-001', 2), b('2990-SA-2612-005', 3)];
    expect(poolDocBatches(input, false)).toEqual(input);
  });
});
