import { afterEach, describe, test, expect, vi } from 'vitest';
import type { Env } from '../types';
import { stepTimingEntries, withStepTiming, type StepMark } from '../lib/step-timing';
import { sidFor, revokeUser, revokeSession, passIsRevoked, passIsStopped, DATABASE_ANSWER_MS } from './session-revocation';

const NOW = 1_700_000_000_000;

function fakeEnv(): Env {
  const m = new Map<string, string>();
  return {
    SESSION_CACHE: {
      get: async (k: string) => m.get(k) ?? null,
      put: async (k: string, v: string) => { m.set(k, v); },
    },
  } as unknown as Env;
}

describe('session-revocation — the cancelled-passes board', () => {
  test('sidFor is stable, differs per token, and does not leak the token', async () => {
    const a = await sidFor('token-abc');
    const b = await sidFor('token-abc');
    const c = await sidFor('token-xyz');
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toContain('token');
    expect(a).toMatch(/^[0-9a-f]{24}$/);
  });

  test('revokeUser voids passes issued BEFORE it, honours those issued after', async () => {
    const env = fakeEnv();
    await revokeUser(env, 42, NOW);
    expect(await passIsRevoked(env, 42, null, NOW - 1000)).toBe(true);
    expect(await passIsRevoked(env, 42, null, NOW + 1000)).toBe(false);
    expect(await passIsRevoked(env, 99, null, NOW - 1000)).toBe(false);
  });

  test('revokeSession voids ONE device, keyed by sid', async () => {
    const env = fakeEnv();
    const deviceA = await sidFor('device-A-token');
    const deviceB = await sidFor('device-B-token');
    await revokeSession(env, deviceA, NOW);
    expect(await passIsRevoked(env, 42, deviceA, NOW - 1000)).toBe(true);
    expect(await passIsRevoked(env, 42, deviceB, NOW - 1000)).toBe(false);
  });

  test('no KV bound → fails OPEN (pass honoured, DB fallback is the net)', async () => {
    expect(await passIsRevoked({} as Env, 42, null, NOW)).toBe(false);
  });
});

describe('a board that cannot be read', () => {
  test('sets the pass aside, so the database decides', async () => {
    const env = { SESSION_CACHE: { get: async () => { throw new Error('KV down'); } } } as unknown as Env;
    expect(await passIsRevoked(env, 42, null, 0)).toBe(true);
  });
});

const HOLDER = { uid: 42, sid: 'sid-1', iatMs: NOW, role_id: 3, position_id: 7, department_id: 5, manager_id: null };
const LIVE_ROW = {
  expires_at: new Date(NOW + 3_600_000).toISOString(), user_id: 42, status: 'active',
  role_id: 3, position_id: 7, department_id: 5, manager_id: null, revoked_at_ms: null,
};

function envWith(first: () => Promise<unknown>, kvGet: (k: string) => Promise<string | null>) {
  const counts = { db: 0, kv: 0 };
  const statement = { bind: () => statement, first: () => { counts.db += 1; return first(); } };
  const env = {
    DB: { prepare: () => statement },
    SESSION_CACHE: { get: (k: string) => { counts.kv += 1; return kvGet(k); } },
  } as unknown as Env;
  return { env, counts };
}
const never = () => new Promise<never>(() => undefined);

describe('passIsStopped asks the database, and KV only when it has no answer', () => {
  afterEach(() => { vi.useRealTimers(); });

  test('a live session costs one database read and never waits for KV', async () => {
    const { env, counts } = envWith(async () => LIVE_ROW, never);
    expect(await passIsStopped(env, 'tok', HOLDER, NOW + 1000)).toBe(false);
    expect(counts).toEqual({ db: 1, kv: 0 });
  });

  test.each([
    ['signed out', null],
    ['switched off', { ...LIVE_ROW, status: 'disabled' }],
    ['session over', { ...LIVE_ROW, expires_at: new Date(NOW).toISOString() }],
    ['session with no readable end', { ...LIVE_ROW, expires_at: 'x' }],
    ['rights marked as changed', { ...LIVE_ROW, revoked_at_ms: String(NOW + 1) }],
    ['another role', { ...LIVE_ROW, role_id: 4 }],
    ['another Title', { ...LIVE_ROW, position_id: null }],
    ['another department', { ...LIVE_ROW, department_id: 6 }],
    ['another manager', { ...LIVE_ROW, manager_id: 9 }],
    ['another member', { ...LIVE_ROW, user_id: 43 }],
  ])('%s stops the pass while KV still says nothing', async (_why, row) => {
    const { env } = envWith(async () => row, async () => null);
    expect(await passIsStopped(env, 'tok', HOLDER, NOW + 1000)).toBe(true);
  });

  test('a pass issued after the mark is honoured', async () => {
    const { env } = envWith(async () => ({ ...LIVE_ROW, revoked_at_ms: NOW - 1 }), never);
    expect(await passIsStopped(env, 'tok', HOLDER, NOW + 1000)).toBe(false);
  });

  test('database down: KV decides, as before', async () => {
    const down = async () => { throw new Error('db down'); };
    expect(await passIsStopped(envWith(down, async () => null).env, 'tok', HOLDER, NOW)).toBe(false);
    expect(await passIsStopped(envWith(down, async () => String(NOW + 1)).env, 'tok', HOLDER, NOW)).toBe(true);
  });

  test('database hanging: KV is asked after the bound, not after the database gives up', async () => {
    vi.useFakeTimers();
    const { env, counts } = envWith(never, async () => null);
    const answer = passIsStopped(env, 'tok', HOLDER, NOW);
    await vi.advanceTimersByTimeAsync(DATABASE_ANSWER_MS - 1);
    expect(counts.kv).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toBe(false);
    expect(counts.kv).toBe(2);
  });

  test('the step is named in Server-Timing', async () => {
    const marks: StepMark[] = [];
    const { env } = envWith(async () => LIVE_ROW, never);
    await withStepTiming(marks, () => passIsStopped(env, 'tok', HOLDER, NOW));
    expect(stepTimingEntries(marks).join()).toContain('s-auth-pass-db;dur=');
  });
});
