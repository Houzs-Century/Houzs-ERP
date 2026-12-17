import { describe, expect, test, vi } from 'vitest';
import { networkOf, MISS_MAX_PER_NETWORK } from '../src/scm/lib/do-scan-miss-guard';

const empty = () => {
  const q: Record<string, unknown> = {};
  for (const m of ['select', 'eq', 'is', 'in', 'neq', 'order', 'limit']) q[m] = () => q;
  q.maybeSingle = async () => ({ data: null, error: null });
  q.then = (r: (v: unknown) => unknown) => r({ data: [], error: null });
  return q;
};

vi.mock('../src/db/supabase', () => ({ getSupabaseService: () => ({ from: () => empty() }) }));

const { publicDoScan } = await import('../src/routes/publicDoScan');

function fakeKv() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => { store.set(k, v); },
    delete: async (k: string) => { store.delete(k); },
  };
}

const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const guess = (i: number) => Array.from({ length: 10 }, (_, k) => ALPHABET[Math.floor(i / 32 ** k) % 32]).join('');

function lookup(env: unknown, ip: string, tokens: string[]) {
  return publicDoScan.request('/batch/lookup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'CF-Connecting-IP': ip },
    body: JSON.stringify({ tokens }),
  }, env as never);
}

describe('security audit ERP-20: DO-scan batch guessing', () => {
  test('networkOf cuts IPv6 to its /64 and keeps IPv4 whole', () => {
    expect(networkOf('2001:db8:1:2:aaaa::1')).toBe('2001:db8:1:2::/64');
    expect(networkOf('2001:0db8:0001:0002:ffff:ffff:ffff:ffff')).toBe('2001:db8:1:2::/64');
    expect(networkOf('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(networkOf('203.0.113.9')).toBe('203.0.113.9');
  });

  test('each unknown token in a batch counts, and rotating addresses inside one /64 does not reset it', async () => {
    const kv = fakeKv();
    const env = { SESSION_CACHE: kv };
    const first = await lookup(env, '2001:db8:1:2::1', Array.from({ length: MISS_MAX_PER_NETWORK }, (_, i) => guess(i)));
    expect(first.status).toBe(200);
    const second = await lookup(env, '2001:db8:1:2::ffff', [guess(1000)]);
    expect(second.status).toBe(429);
    expect(await second.text()).not.toContain(guess(1000));
    const elsewhere = await lookup(env, '2001:db8:9:9::1', [guess(2000)]);
    expect(elsewhere.status).toBe(200);
  });

  test('a global breaker stops guessing spread over many networks', async () => {
    const kv = fakeKv();
    const env = { SESSION_CACHE: kv };
    let refused = 0;
    for (let n = 0; n < 12; n++) {
      const res = await lookup(env, `2001:db8:${n}:1::1`, Array.from({ length: 29 }, (_, i) => guess(n * 100 + i)));
      if (res.status === 429) refused++;
    }
    for (let n = 12; n < 40; n++) {
      const res = await lookup(env, `2001:db8:${n}:1::1`, Array.from({ length: 29 }, (_, i) => guess(n * 100 + i)));
      if (res.status === 429) refused++;
    }
    expect(refused).toBeGreaterThan(0);
  });
});
