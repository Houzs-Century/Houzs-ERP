import type { Env } from '../types';
import { timed } from '../lib/step-timing';
import { storedTokenPair } from './storedToken';

const REVOKE_TTL_SECONDS = 9 * 60 * 60;

const sidKey = (sid: string) => `sess:revoked-sid:${sid}`;
const uidKey = (uid: number) => `sess:revoked-uid:${uid}`;

/** A stable, non-reversible id for a session, derived from its opaque token, so
 *  the raw token is never a KV key. SHA-256, first 24 hex chars — collision-safe
 *  at this scale and cheap. */
export async function sidFor(token: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const bytes = new Uint8Array(buf);
  let hex = '';
  for (let i = 0; i < 12; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

/** Void one session's passes from now (logout). */
export async function revokeSession(env: Env, sid: string, nowMs: number): Promise<void> {
  if (!env.SESSION_CACHE) return;
  try {
    await env.SESSION_CACHE.put(sidKey(sid), String(nowMs), { expirationTtl: REVOKE_TTL_SECONDS });
  } catch { }
}

async function markUserInDatabase(env: Env, uid: number, nowMs: number): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO session_revocations (user_id, revoked_at_ms) VALUES (?, ?)
       ON CONFLICT (user_id) DO UPDATE SET revoked_at_ms = excluded.revoked_at_ms`,
    )
      .bind(uid, nowMs)
      .run();
  } catch (e) {
    console.error('[auth] sign-out mark not saved in the database', e);
  }
}

async function markUserInKv(env: Env, uid: number, nowMs: number): Promise<void> {
  if (!env.SESSION_CACHE) return;
  try {
    await env.SESSION_CACHE.put(uidKey(uid), String(nowMs), { expirationTtl: REVOKE_TTL_SECONDS });
  } catch { }
}

/** Void all of a user's passes from now (role change, disable). Written to both
 *  places: passIsStopped reads the database, and KV only when that has no answer. */
export async function revokeUser(env: Env, uid: number, nowMs: number): Promise<void> {
  await Promise.all([markUserInDatabase(env, uid, nowMs), markUserInKv(env, uid, nowMs)]);
}

/**
 * The KV copy of the board, for a request whose database check gave no answer.
 * Is a pass issued at `iatMs` for this user/session revoked? Reads both levels.
 * A KV error answers true: the pass is set aside and the request is checked
 * against the database instead. Nobody is signed out by it.
 */
export async function passIsRevoked(
  env: Env,
  uid: number,
  sid: string | null,
  iatMs: number,
): Promise<boolean> {
  if (!env.SESSION_CACHE) return false;
  try {
    const [u, s] = await Promise.all([
      env.SESSION_CACHE.get(uidKey(uid)),
      sid ? env.SESSION_CACHE.get(sidKey(sid)) : Promise.resolve(null),
    ]);
    const uAt = u ? Number(u) : 0;
    const sAt = s ? Number(s) : 0;
    return (uAt > 0 && iatMs < uAt) || (sAt > 0 && iatMs < sAt);
  } catch {
    return true;
  }
}

/** What a pass says about its holder, checked against the live rows. */
export interface PassHolder {
  uid: number;
  sid: string | null;
  iatMs: number;
  role_id: number;
  position_id: number | null;
  department_id: number | null;
  manager_id: number | null;
}

interface HolderRow {
  expires_at: string | null;
  user_id: number;
  status: string;
  role_id: number;
  position_id: number | null;
  department_id: number | null;
  manager_id: number | null;
  revoked_at_ms: number | string | null;
}

/** How long the database check may take before the KV copy is asked instead. */
export const DATABASE_ANSWER_MS = 300;

const sameId = (a: number | null, b: number | null): boolean =>
  a === null || b === null ? a === b : Number(a) === Number(b);

async function databaseSaysStopped(env: Env, token: string, holder: PassHolder, nowMs: number): Promise<boolean> {
  const row = await env.DB.prepare(
    `SELECT s.expires_at, u.id AS user_id, u.status, u.role_id, u.position_id, u.department_id, u.manager_id,
            sr.revoked_at_ms
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     LEFT JOIN session_revocations sr ON sr.user_id = s.user_id
     WHERE s.token IN (?, ?)`,
  )
    .bind(...(await storedTokenPair(token)))
    .first<HolderRow>();
  if (!row) return true;
  const expiresAtMs = Date.parse(row.expires_at ?? '');
  return Number(row.user_id) !== holder.uid
    || row.status !== 'active'
    || !(expiresAtMs > nowMs)
    || holder.iatMs < Number(row.revoked_at_ms ?? 0)
    || !sameId(row.role_id, holder.role_id)
    || !sameId(row.position_id, holder.position_id)
    || !sameId(row.department_id, holder.department_id)
    || !sameId(row.manager_id, holder.manager_id);
}

function noDatabaseAnswer(e: unknown): null {
  console.warn('[auth] pass check: the database gave no answer, asking KV', e);
  return null;
}

/**
 * Must this pass be set aside? One indexed read on the connection the request
 * already uses. No answer in DATABASE_ANSWER_MS, or an error, asks the KV copy,
 * so a database outage never signs anyone out by itself.
 */
export async function passIsStopped(env: Env, token: string, holder: PassHolder, nowMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const noAnswer = new Promise<null>((resolve) => {
    // eslint-disable-next-line houzs/no-imperative-timers -- a bound on one read, cleared below
    timer = setTimeout(() => resolve(null), DATABASE_ANSWER_MS);
  });
  const answer = await timed('auth-pass-db', () =>
    Promise.race([databaseSaysStopped(env, token, holder, nowMs).catch(noDatabaseAnswer), noAnswer]));
  if (timer !== undefined) clearTimeout(timer);
  return answer ?? timed('auth-pass-kv', () => passIsRevoked(env, holder.uid, holder.sid, holder.iatMs));
}
