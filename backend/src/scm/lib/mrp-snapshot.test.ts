import { describe, expect, it } from 'vitest';
import { readMrpSnapshot } from './mrp-snapshot';

/* What this pins: GET /api/scm/mrp serves the DEFAULT view from the stored
   snapshot, and the snapshot BODY is the whole MRP plan. Reading that body out
   of Supabase on every page open is what Cloudflare's rest-bytes counter
   measured at 0.506 GB over 24h to 16 Dec 2026 across 3,560 calls (~142 KB a
   call). The list snapshot already answers from R2 (no egress fee); these tests
   say the page snapshot does too, and that a Supabase hit happens only when R2
   cannot answer. */

type Select = string;

function fakeSb(row: { result: unknown; computed_at: string } | null) {
  const selects: Select[] = [];
  /* The same measure rest-egress.ts logs: the UTF-8 size of what Supabase sent
     back. These are the bytes the 0.506 GB was made of. */
  let bytes = 0;
  const sb = {
    from: () => ({
      select: (cols: string) => {
        selects.push(cols);
        return {
          eq: () => ({
            maybeSingle: async () => {
              const data = row === null ? null : pick(row, cols);
              bytes += new TextEncoder().encode(JSON.stringify(data)).length;
              return { data, error: null };
            },
          }),
        };
      },
    }),
  };
  return { sb, selects, bytesRead: () => bytes };
}

function pick(row: { result: unknown; computed_at: string }, cols: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const col of cols.split(',').map((x) => x.trim())) {
    if (col === 'result') out.result = row.result;
    if (col === 'computed_at') out.computed_at = row.computed_at;
  }
  return out;
}

function fakeBucket(seed?: { key: string; body: unknown; computedAt: string }) {
  const store = new Map<string, { body: string; computedAt: string }>();
  if (seed) store.set(seed.key, { body: JSON.stringify(seed.body), computedAt: seed.computedAt });
  const puts: Array<{ key: string; computedAt: string }> = [];
  const bucket = {
    get: async (key: string) => {
      const held = store.get(key);
      if (!held) return null;
      return {
        customMetadata: { computedAt: held.computedAt },
        json: async () => JSON.parse(held.body) as unknown,
        arrayBuffer: async () => new TextEncoder().encode(held.body).buffer,
      };
    },
    put: async (key: string, body: string | ArrayBuffer, opts?: { customMetadata?: { computedAt?: string } }) => {
      const text = typeof body === 'string' ? body : new TextDecoder().decode(body);
      const computedAt = opts?.customMetadata?.computedAt ?? '';
      store.set(key, { body: text, computedAt });
      puts.push({ key, computedAt });
    },
  };
  return { bucket, puts, store };
}

/* Stand-in for the real plan, which prod measured at ~142 KB. Only its size
   relative to one computed_at matters here. */
const PLAN = {
  rows: Array.from({ length: 200 }, (_, i) => ({ itemCode: `SOFA-${i}`, shortfall: i, eta: '2027-01-10', po: `PO-${i}` })),
  warehouses: ['BALAKONG', 'JB', 'PENANG'],
};
const AT = '2026-12-16T02:00:00.000Z';
const KEY = 'mrp-snapshot/1.json';

describe('the MRP page snapshot body', () => {
  it('answers from R2 and never asks Supabase for the result column', async () => {
    const { sb, selects, bytesRead } = fakeSb({ result: PLAN, computed_at: AT });
    const { bucket } = fakeBucket({ key: KEY, body: PLAN, computedAt: AT });

    const snap = await readMrpSnapshot(sb, bucket as unknown as R2Bucket, 1);

    expect(snap).toEqual({ result: PLAN, computedAt: AT });
    expect(selects).toEqual(['computed_at']);
    expect(selects.join(' ')).not.toContain('result');
    /* The whole point: one timestamp off Supabase instead of the plan. */
    expect(bytesRead()).toBeLessThan(100);
  });

  it('falls back to Supabase when R2 holds nothing, and fills R2 so the next read is free', async () => {
    const { sb, selects, bytesRead } = fakeSb({ result: PLAN, computed_at: AT });
    const { bucket, puts } = fakeBucket();

    const snap = await readMrpSnapshot(sb, bucket as unknown as R2Bucket, 1);

    expect(snap).toEqual({ result: PLAN, computedAt: AT });
    expect(selects).toContain('result, computed_at');
    expect(puts).toEqual([{ key: KEY, computedAt: AT }]);
    const missBytes = bytesRead();
    expect(missBytes).toBeGreaterThan(5_000);

    const second = fakeSb({ result: PLAN, computed_at: AT });
    const again = await readMrpSnapshot(second.sb, bucket as unknown as R2Bucket, 1);
    expect(again).toEqual({ result: PLAN, computedAt: AT });
    expect(second.selects).toEqual(['computed_at']);
    /* A served read costs under a hundredth of what it cost before. */
    expect(second.bytesRead() * 100).toBeLessThan(missBytes);
  });

  it('ignores an R2 body left over from an older run and re-reads the row', async () => {
    const stale = { rows: [{ itemCode: 'SOFA-1', shortfall: 99 }], warehouses: [] };
    const { sb, selects } = fakeSb({ result: PLAN, computed_at: AT });
    const { bucket } = fakeBucket({ key: KEY, body: stale, computedAt: '2026-12-15T02:00:00.000Z' });

    const snap = await readMrpSnapshot(sb, bucket as unknown as R2Bucket, 1);

    expect(snap).toEqual({ result: PLAN, computedAt: AT });
    expect(selects).toContain('result, computed_at');
  });

  it('still serves the row when there is no bucket at all', async () => {
    const { sb } = fakeSb({ result: PLAN, computed_at: AT });
    expect(await readMrpSnapshot(sb, null, 1)).toEqual({ result: PLAN, computedAt: AT });
  });

  it('is null when the company has no snapshot row', async () => {
    const { sb } = fakeSb(null);
    const { bucket } = fakeBucket();
    expect(await readMrpSnapshot(sb, bucket as unknown as R2Bucket, 1)).toBeNull();
  });

  it('is null without a company', async () => {
    const { sb, selects } = fakeSb({ result: PLAN, computed_at: AT });
    expect(await readMrpSnapshot(sb, null, null)).toBeNull();
    expect(selects).toEqual([]);
  });
});
