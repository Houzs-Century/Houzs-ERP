import { describe, test, expect } from 'vitest';
import { verifySessionToken } from './session-token';
import {
  issueSessionPass,
  authUserFromPass,
  sessionSigningSecret,
  tryPassAuth,
  SESSION_PASS_TTL_MS,
  type SessionPassClaims,
} from './session-pass';
import { sidFor, revokeUser } from './session-revocation';
import type { AuthUser } from './auth';
import type { Env } from '../types';

const SECRET = 'a-sufficiently-long-signing-secret';
const NOW = 1_700_000_000_000;

const USER: AuthUser = {
  id: 42,
  email: 'tan@houzs.com',
  name: 'Tan',
  email_alias: null,
  role_id: 3,
  role_name: 'Sales',
  position_id: 7,
  position_name: 'Sales Exec',
  status: 'active',
  permissions: ['sales.read', 'sales.write'],
  permissions_set: new Set(['sales.read', 'sales.write']),
  manager_id: 9,
  scope_to_pic: true,
  department_id: 5,
  department_name: 'Sales Department',
  brand_scope: ['AKEMI', 'ZANOTTI'],
  page_access: { 'scm.sales': 'write', 'projects': 'read' } as unknown as AuthUser['page_access'],
  scm_l2_configured: true,
  scm_finance_configured: true,
  authz_fingerprint: 'fp-abc-123',
  session_origin: null,
};

describe('session-pass — issue and rebuild the authorization envelope', () => {
  test('a pass carries the whole authz envelope and verifies', async () => {
    const pass = await issueSessionPass(USER, SECRET, NOW, 'sid-test-abc', [{ id: 1, code: 'HOUZS' }]);
    const r = await verifySessionToken(pass, SECRET, NOW);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const c = r.claims as SessionPassClaims;
      expect(c.uid).toBe(42);
      expect(c.permissions).toEqual(['sales.read', 'sales.write']);
      expect(c.page_access).toEqual({ 'scm.sales': 'write', projects: 'read' });
      expect(c.brand_scope).toEqual(['AKEMI', 'ZANOTTI']);
      expect(c.scope_to_pic).toBe(true);
      expect(c.fp).toBe('fp-abc-123');
      expect(c.exp).toBe(NOW + SESSION_PASS_TTL_MS);
    }
  });

  test('authUserFromPass rebuilds an equivalent AuthUser, permissions_set included', async () => {
    const pass = await issueSessionPass(USER, SECRET, NOW, 'sid-test-abc', [{ id: 1, code: 'HOUZS' }]);
    const r = await verifySessionToken(pass, SECRET, NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const rebuilt = authUserFromPass(r.claims as SessionPassClaims);
    expect(rebuilt.id).toBe(USER.id);
    expect(rebuilt.email).toBe(USER.email);
    expect(rebuilt.role_id).toBe(USER.role_id);
    expect(rebuilt.permissions).toEqual(USER.permissions);
    expect(rebuilt.permissions_set.has('sales.write')).toBe(true);
    expect(rebuilt.permissions_set.has('nope')).toBe(false);
    expect(rebuilt.brand_scope).toEqual(USER.brand_scope);
    expect(rebuilt.page_access).toEqual(USER.page_access);
    expect(rebuilt.scope_to_pic).toBe(USER.scope_to_pic);
    expect(rebuilt.scm_l2_configured).toBe(USER.scm_l2_configured);
    expect(rebuilt.scm_finance_configured).toBe(USER.scm_finance_configured);
    expect(rebuilt.authz_fingerprint).toBe(USER.authz_fingerprint);
    expect(rebuilt.department_name).toBe(USER.department_name);
  });

  test('the Can open projects tick survives the pass, and absent stays no', async () => {
    const rebuild = async (user: AuthUser) => {
      const r = await verifySessionToken(await issueSessionPass(user, SECRET, NOW, 'sid-test-abc', [{ id: 1, code: 'HOUZS' }]), SECRET, NOW);
      if (!r.ok) throw new Error('pass did not verify');
      return authUserFromPass(r.claims as SessionPassClaims);
    };
    expect((await rebuild({ ...USER, can_create_projects: true })).can_create_projects).toBe(true);
    expect((await rebuild({ ...USER, can_create_projects: false })).can_create_projects).toBe(false);
    expect((await rebuild(USER)).can_create_projects).toBe(false);
  });

  /* A field was dropped from the pass twice (#4339, #6458). Required<> fails typecheck here until a new AuthUser field is filled; toEqual fails until the pass carries it. Profile counters stay out on purpose (authUserFromPass JSDoc). */
  test('every AuthUser field but the profile counters survives the pass round trip', async () => {
    type ProfileCounters = 'session_expires_at' | 'joined_at' | 'last_login_at' | 'points_balance' | 'gifting_balance' | 'current_streak' | 'profile_pic_r2_key';
    const full: Required<Omit<AuthUser, ProfileCounters>> = {
      ...(USER as Omit<AuthUser, ProfileCounters>),
      email_alias: 'tan.alias@houzs.com',
      position_policy: { position_id: 7, cohort: 'sales', profile: 'rep', can_move_money: true, can_write_config: true, is_fleet: true, duty: 'finance' },
      position_capabilities: ['cap.one', 'cap.two'],
      session_origin: 'pos',
      can_create_projects: true,
      can_view_other_sales: true,
      authz_fingerprint: 'fp-abc-123',
      department_name: 'Sales Department',
      impersonator: { id: 9, email: 'boss@houzs.com', name: 'Boss' },
      acting_staff_name: 'Mei',
    };
    const token = 'round-trip-token';
    const pass = await issueSessionPass(full, SECRET, NOW, await sidFor(token), [{ id: 1, code: 'HOUZS' }]);
    expect(await tryPassAuth({ SESSION_SIGNING_KEY: SECRET, SESSION_CACHE: fakeKV() }, pass, token, NOW)).toEqual(full);
  });

  test('the signing secret gate: unset or too short reads as OFF', () => {
    expect(sessionSigningSecret({})).toBeNull();
    expect(sessionSigningSecret({ SESSION_SIGNING_KEY: '' })).toBeNull();
    expect(sessionSigningSecret({ SESSION_SIGNING_KEY: 'short' })).toBeNull();
    expect(sessionSigningSecret({ SESSION_SIGNING_KEY: 'x'.repeat(16) })).toBe('x'.repeat(16));
    expect(sessionSigningSecret(undefined)).toBeNull();
  });

  test('a pass signed for one book of claims cannot be reused past expiry', async () => {
    const pass = await issueSessionPass(USER, SECRET, NOW, 'sid-test-abc', [{ id: 1, code: 'HOUZS' }]);
    const past = await verifySessionToken(pass, SECRET, NOW + SESSION_PASS_TTL_MS + 1);
    expect(past.ok).toBe(false);
    if (!past.ok) expect(past.reason).toBe('expired');
  });
});


function fakeKV() {
  const m = new Map<string, string>();
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } };
}

describe('tryPassAuth — verify + bind-to-token + revocation on the request path', () => {
  test('a valid pass bound to its token yields the AuthUser, no DB read', async () => {
    const token = 'the-opaque-token';
    const pass = await issueSessionPass(USER, SECRET, NOW, await sidFor(token), [{ id: 1, code: 'HOUZS' }]);
    const env = { SESSION_SIGNING_KEY: SECRET, SESSION_CACHE: fakeKV() };
    const u = await tryPassAuth(env, pass, token, NOW);
    expect(u?.id).toBe(42);
    expect(u?.permissions_set.has('sales.write')).toBe(true);
  });

  test('a pass presented with a DIFFERENT token is refused (binding)', async () => {
    const pass = await issueSessionPass(USER, SECRET, NOW, await sidFor('token-A'), [{ id: 1, code: 'HOUZS' }]);
    const env = { SESSION_SIGNING_KEY: SECRET, SESSION_CACHE: fakeKV() };
    expect(await tryPassAuth(env, pass, 'token-B', NOW)).toBeNull();
  });

  test('a revoked pass is refused so the caller falls back to the DB', async () => {
    const token = 'tok';
    const pass = await issueSessionPass(USER, SECRET, NOW, await sidFor(token), [{ id: 1, code: 'HOUZS' }]);
    const env = { SESSION_SIGNING_KEY: SECRET, SESSION_CACHE: fakeKV() };
    await revokeUser(env as unknown as Env, USER.id, NOW + 100);
    expect(await tryPassAuth(env, pass, token, NOW + 200)).toBeNull();
  });

  test('no signing secret set -> null (feature off)', async () => {
    const token = 't';
    const pass = await issueSessionPass(USER, SECRET, NOW, await sidFor(token), [{ id: 1, code: 'HOUZS' }]);
    expect(await tryPassAuth({ SESSION_CACHE: fakeKV() }, pass, token, NOW)).toBeNull();
  });

  test('an expired pass -> null', async () => {
    const token = 't';
    const pass = await issueSessionPass(USER, SECRET, NOW, await sidFor(token), [{ id: 1, code: 'HOUZS' }]);
    const env = { SESSION_SIGNING_KEY: SECRET, SESSION_CACHE: fakeKV() };
    expect(await tryPassAuth(env, pass, token, NOW + SESSION_PASS_TTL_MS + 1)).toBeNull();
  });
});

describe('a pass never outlasts its session', () => {
  const expOf = async (session_expires_at: string | null) => {
    const pass = await issueSessionPass({ ...USER, session_expires_at }, SECRET, NOW, 'sid', []);
    const r = await verifySessionToken(pass, SECRET, NOW);
    return r.ok ? r.claims.exp : null;
  };

  test('ends with a session that has less than eight hours left', async () => {
    expect(await expOf(new Date(NOW + 60_000).toISOString())).toBe(NOW + 60_000);
  });

  test('keeps the eight hours when the session lasts longer, or says nothing', async () => {
    expect(await expOf(new Date(NOW + 30 * 86_400_000).toISOString())).toBe(NOW + SESSION_PASS_TTL_MS);
    expect(await expOf(null)).toBe(NOW + SESSION_PASS_TTL_MS);
  });
});
