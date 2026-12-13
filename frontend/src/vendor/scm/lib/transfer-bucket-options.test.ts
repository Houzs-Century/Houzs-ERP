import { describe, expect, test } from 'vitest';

import { transferBucketOptions } from './transfer-bucket-options';

const KEY = 'fabriccode=brownie-01|seatheight=28|legheight=default';

describe('transferBucketOptions', () => {
  test('lots of one key pool into one option, most stock first', () => {
    expect(transferBucketOptions([
      { variant_key: 'a', qty: 1 }, { variant_key: KEY, qty: 2 }, { variant_key: KEY, qty: 3 },
    ], null, undefined)).toEqual([{ variantKey: KEY, qty: 5 }, { variantKey: 'a', qty: 1 }]);
  });

  test('a posted line whose whole bucket left the source still has its bucket, with its own qty back', () => {
    expect(transferBucketOptions([], { variantKey: KEY, qty: 2 }, KEY)).toEqual([{ variantKey: KEY, qty: 2 }]);
    expect(transferBucketOptions([{ variant_key: KEY, qty: 1 }], { variantKey: KEY, qty: 2 }, KEY))
      .toEqual([{ variantKey: KEY, qty: 3 }]);
  });

  test('a pick the source no longer holds stays an option at 0 so the select is not blank', () => {
    expect(transferBucketOptions([{ variant_key: 'b', qty: 4 }], null, KEY))
      .toEqual([{ variantKey: 'b', qty: 4 }, { variantKey: KEY, qty: 0 }]);
  });

  test('the unclassified bucket is the empty key', () => {
    expect(transferBucketOptions([{ variant_key: null, qty: 2 }], null, '')).toEqual([{ variantKey: '', qty: 2 }]);
  });
});
