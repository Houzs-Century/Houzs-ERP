import { describe, expect, it, vi } from 'vitest';
import { authUserFromPass, issueSessionPass, tryPassAuth, type SessionPassClaims } from './session-pass';
import { sidFor } from './session-revocation';
import { signSessionToken, verifySessionToken } from './session-token';
import { companiesFor, companiesOfUser } from './userCompanies';
import { mintSessionPassFor, type AuthUser } from './auth';
import { FRESH_READ } from '../scm/lib/pgrest-sql';
import type { Env } from '../types';

const SECRET = 'a-sufficiently-long-signing-secret';
const NOW = 1_800_000_000_000;
const TOKEN = 'opaque-session-token-1';
const HOUZS = { id: 1, code: 'HOUZS' };
const C2990 = { id: 2, code: '2990' };

const USER = {
  id: 42, email: 'tan@test.local', name: 'Tan', email_alias: null, role_id: 3, role_name: 'Purchasing',
  position_id: 9, position_name: 'Clerk', status: 'active', permissions: ['scm.access'],
  permissions_set: new Set(['scm.access']), manager_id: null, scope_to_pic: false, department_id: null,
  department_name: null, brand_scope: null, page_access: {}, scm_l2_configured: false, scm_finance_configured: false,
  position_policy: null, position_capabilities: [], authz_fingerprint: 'fp-1', session_origin: null,
} as AuthUser;

type Read = () => Promise<{ results: { id: number | string; code: string; granted_id: number | string | null }[] }>;

const envWith = (all: Read) =>
  ({ SESSION_SIGNING_KEY: SECRET, DB: { prepare: () => ({ bind: () => ({ all }) }) } }) as unknown as Env;

async function claimsOf(pass: string): Promise<SessionPassClaims> {
  const checked = await verifySessionToken(pass, SECRET, NOW);
  if (!checked.ok) throw new Error('the pass did not verify');
  return checked.claims as SessionPassClaims;
}

describe('the companies a person may act in', () => {
  it('are the granted ones when several are active', () => {
    expect(companiesFor([HOUZS, C2990], [2])).toEqual([C2990]);
  });

  it('are none without a grant when several are active', () => {
    expect(companiesFor([HOUZS, C2990], [])).toEqual([]);
  });

  it('are the only active one, which needs no grant', () => {
    expect(companiesFor([HOUZS], [])).toEqual([HOUZS]);
  });

  it('leave out a granted company that is not active', () => {
    expect(companiesFor([HOUZS, C2990], [2, 3])).toEqual([C2990]);
  });

  it('have numeric ids, also when Postgres gives a bigint as text', async () => {
    const env = envWith(async () => ({ results: [{ ...HOUZS, id: '1', granted_id: '1' }, { ...C2990, id: '2', granted_id: null }] }));
    expect(await companiesOfUser(env, 42)).toEqual([HOUZS]);
  });

  it('are never read from the Hyperdrive cache, which keeps a plain SELECT for a minute after a save', async () => {
    const statements: string[] = [];
    const all: Read = async () => ({ results: [] });
    const prepare = (sql: string) => { statements.push(sql); return { bind: () => ({ all }) }; };
    await companiesOfUser({ DB: { prepare } } as unknown as Env, 42);
    expect(statements).toEqual([expect.stringContaining(FRESH_READ)]);
  });
});

describe('the session pass for the TMS', () => {
  const granted: Read = async () => ({ results: [{ ...HOUZS, granted_id: 1 }, { ...C2990, granted_id: 2 }] });

  it('is version 6 and names the companies and the settings right', async () => {
    const pass = await mintSessionPassFor(envWith(granted), USER, TOKEN, NOW);
    expect(await claimsOf(pass ?? '')).toMatchObject({ v: 7, companies: [HOUZS, C2990], scm_config_writer: false });
  });

  it('gives the settings right to whoever the ERP gives it', async () => {
    const pass = await issueSessionPass({ ...USER, permissions: ['scm.config.write'], permissions_set: new Set(['scm.config.write']) }, SECRET, NOW, 'sid-1', [HOUZS]);
    expect((await claimsOf(pass)).scm_config_writer).toBe(true);
  });

  it('does not change who the ERP takes the person for', async () => {
    const claims = await claimsOf(await issueSessionPass(USER, SECRET, NOW, 'sid-1', [HOUZS]));
    expect(authUserFromPass(claims)).toMatchObject({ id: 42, permissions: ['scm.access'] });
  });

  it('is not issued when the companies cannot be read, and nothing throws', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const broken = envWith(() => Promise.reject(new Error('connection lost')));
    expect(await mintSessionPassFor(broken, USER, TOKEN, NOW)).toBeNull();
    expect(warned).toHaveBeenCalledOnce();
    warned.mockRestore();
  });

  it('replaces a version 5 pass: the fast path refuses it, so the next request gets a new one', async () => {
    const { companies: _companies, scm_config_writer: _writer, iat: _iat, ...claims } = await claimsOf(await issueSessionPass(USER, SECRET, NOW, await sidFor(TOKEN), [HOUZS]));
    const version5 = await signSessionToken({ ...claims, v: 5 }, SECRET, NOW);
    expect(await tryPassAuth(envWith(granted), version5, TOKEN, NOW)).toBeNull();
  });
});
