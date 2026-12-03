import { describe, expect, it } from 'vitest';

import { DO_LIST_HEADER } from './delivery-orders-mfg';

describe('DO list and export rows leave out the signature image (Supabase egress)', () => {
  const cols = DO_LIST_HEADER.split(',').map((c) => c.trim());

  it('drops signature_data, the base64 PNG only GET /:id shows', () => {
    expect(cols).not.toContain('signature_data');
  });

  it('keeps the POD fields the list reads', () => {
    expect(cols).toEqual(expect.arrayContaining(['id', 'do_number', 'status', 'pod_r2_key', 'pod_photo_keys', 'pod_lat', 'pod_lng', 'delivered_at']));
  });
});
