import { describe, expect, test, vi } from 'vitest';
import {
  auditActorLabel,
  auditSessionFor,
  auditSessionOf,
  auditUserFor,
  bindAuditSession,
  bindAuditUser,
  inheritAuditSession,
  scmAuditSessionColumns,
} from './audit-session';
import { writeAudit, audit } from './audit';
import { applySessionAuditFacts, type AuthUser } from './auth';
import { issueSessionPass, authUserFromPass, type SessionPassClaims } from './session-pass';
import { verifySessionToken } from './session-token';
import type { Env } from '../types';

const OWNER = { id: 1, email: 'owner@houzs.com', name: 'Owner Lim' };

function fakeDb() {
  const calls: Array<{ sql: string; binds: unknown[] }> = [];
  const DB = {
    prepare(sql: string) {
      const stmt = {
        bind: (...binds: unknown[]) => {
          calls.push({ sql, binds });
          return stmt;
        },
        run: async () => ({}),
      };
      return stmt;
    },
  };
  return { env: { DB } as unknown as Env, calls };
}

describe('audit-session: who really acted', () => {
  test('an ordinary login carries nothing, so every audit row stays as it was', () => {
    expect(auditSessionOf({ impersonator: null, acting_staff_name: null })).toBeNull();
    expect(auditActorLabel('Tan', null)).toBe('Tan');
    expect(scmAuditSessionColumns(null)).toEqual({});
  });

  test('a login-as session names BOTH the account and the real operator', () => {
    const s = auditSessionOf({ impersonator: OWNER, acting_staff_name: null });
    expect(s).toEqual({ impersonatorId: 1, impersonatorEmail: 'owner@houzs.com', impersonatorName: 'Owner Lim', actingStaffName: null, via: null });
    expect(auditActorLabel('Tan', s)).toBe('Tan [login-as by Owner Lim]');
    expect(scmAuditSessionColumns(s)).toEqual({ impersonator_name: 'Owner Lim' });
  });

  test('a shared account names the person at the keyboard', () => {
    const s = auditSessionOf({ impersonator: null, acting_staff_name: '  Mei Ling ' });
    expect(auditActorLabel('FINANCE', s)).toBe('FINANCE [acting: Mei Ling]');
    expect(scmAuditSessionColumns(s)).toEqual({ acting_staff_name: 'Mei Ling' });
  });

  test('the facts ride the request SCM client and its transaction client', () => {
    const sb = {};
    const tx = {};
    const s = auditSessionOf({ impersonator: OWNER });
    bindAuditSession(sb, s);
    inheritAuditSession(sb, tx);
    expect(auditSessionFor(sb)).toBe(s);
    expect(auditSessionFor(tx)).toBe(s);
    expect(auditSessionFor({})).toBeNull();
  });

  test('the login id behind the request rides along, and a login-as session gives the real operator', () => {
    const [sb, tx, as, none] = [{}, {}, {}, {}];
    bindAuditUser(sb, { id: 7 });
    inheritAuditSession(sb, tx);
    bindAuditUser(as, { id: 7, impersonator: OWNER });
    bindAuditUser(none, { id: 0 });
    expect([sb, tx, as, none].map(auditUserFor)).toEqual([7, 7, 1, null]);
  });
});

describe('audit_events: the real operator is written beside the account', () => {
  test('an ordinary row does not name the new columns', async () => {
    const { env, calls } = fakeDb();
    await writeAudit(env, { action: 'user.update', actorId: 7, actorEmail: 'tan@houzs.com' });
    expect(calls[0].sql).not.toMatch(/impersonator/);
    expect(calls[0].binds).toHaveLength(9);
  });

  test('audit(c) during a login-as session records the impersonated account AND the owner', async () => {
    const { env, calls } = fakeDb();
    const user = { id: 7, email: 'tan@houzs.com', impersonator: OWNER, acting_staff_name: null };
    const c = {
      env,
      get: (k: string) => (k === 'user' ? user : k === 'requestId' ? 'req-1' : undefined),
      req: { header: () => undefined },
    };
    await audit(c as unknown as Parameters<typeof audit>[0], { action: 'role.update', entityType: 'role', entityId: 3 });
    expect(calls[0].sql).toMatch(/impersonator_id, impersonator_email\)/);
    expect(calls[0].binds.slice(0, 3)).toEqual([7, 'tan@houzs.com', 'role.update']);
    expect(calls[0].binds.slice(-2)).toEqual([1, 'owner@houzs.com']);
  });

  test('a failed insert never throws', async () => {
    const env = { DB: { prepare: () => { throw new Error('down'); } } } as unknown as Env;
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(writeAudit(env, { action: 'x' })).resolves.toBeUndefined();
    err.mockRestore();
  });
});

describe('the session carries the real operator to the signed-in user', () => {
  const base = {
    id: 7, email: 'tan@houzs.com', name: 'Tan', email_alias: null, role_id: 2, role_name: 'Sales', position_id: null,
    position_name: null, status: 'active', permissions: [], permissions_set: new Set<string>(), manager_id: null,
    scope_to_pic: false, department_id: null, brand_scope: null, page_access: {}, scm_l2_configured: false,
  } as unknown as AuthUser;

  test('applySessionAuditFacts reads the session row', () => {
    const u = { ...base };
    applySessionAuditFacts(u, { impersonator_user_id: 1, impersonator_email: OWNER.email, impersonator_name: OWNER.name, acting_staff_name: null });
    expect(u.impersonator).toEqual(OWNER);
    applySessionAuditFacts(u, { impersonator_user_id: null, acting_staff_name: 'Mei Ling' });
    expect(u.impersonator).toBeNull();
    expect(u.acting_staff_name).toBe('Mei Ling');
  });

  test('the signed pass keeps both facts, so the no-DB path still knows who really acted', async () => {
    const secret = 'a-sufficiently-long-signing-secret';
    const now = 1_700_000_000_000;
    const pass = await issueSessionPass({ ...base, impersonator: OWNER, acting_staff_name: 'Mei Ling' }, secret, now, 'sid-1', [{ id: 1, code: 'HOUZS' }]);
    const r = await verifySessionToken(pass, secret, now);
    if (!r.ok) throw new Error(`pass did not verify: ${r.reason}`);
    const back = authUserFromPass(r.claims as SessionPassClaims);
    expect(back.impersonator).toEqual(OWNER);
    expect(back.acting_staff_name).toBe('Mei Ling');
  });
});
