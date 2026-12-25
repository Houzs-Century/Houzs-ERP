import type { Db } from "./db";
import { first, int, str } from "./db";
import {
  FAIL_WINDOW_MINUTES, LINK_HOURS, MAX_FAILS_PER_EMAIL, MAX_PASSWORD, MAX_RESET_MAILS_PER_EMAIL, RESET_LINK_HOURS,
  RESET_WINDOW_MINUTES, SESSION_HOURS,
  decoyHash, hashPassword, isEmail, newToken, normEmail, passwordProblem, sha256Hex, verifyPassword,
} from "./credentials";

export interface ThreeplUser {
  id: number;
  name: string;
  email: string;
  companyId: number;
  threeplId: string;
  threeplName: string;
}

export type Outcome<T> = ({ ok: true } & T) | { ok: false; status: 400 | 401 | 403 | 404 | 409 | 429; error: string };

const WRONG = "Email or password is incorrect.";
const LOCKED = `Too many attempts. Wait ${FAIL_WINDOW_MINUTES} minutes and try again.`;
const FRESH = "NOW() IS NOT NULL";

export interface EventInput {
  kind: string;
  companyId?: number | null;
  threeplId?: string | null;
  userId?: number | null;
  staffUserId?: string | null;
  subject?: string | null;
  ip?: string | null;
  detail?: Record<string, unknown>;
}

/** One line in the 3PL pages' own record. Never holds a password, a token or a link. */
export async function recordEvent(db: Db, e: EventInput): Promise<void> {
  await db.query(
    `INSERT INTO scm.threepl_events (kind, company_id, threepl_company_id, user_id, staff_user_id, subject, ip, detail)
     VALUES ($1, $2, $3::uuid, $4, $5, $6, $7, $8::text::jsonb)`,
    [e.kind, e.companyId ?? null, e.threeplId ?? null, e.userId ?? null, e.staffUserId ?? null, e.subject ?? null, e.ip ?? null,
      JSON.stringify(e.detail ?? {})],
  );
}

const USER_COLUMNS = `u.id, u.name, u.email, u.company_id, u.threepl_company_id::text AS threepl_id, t.name AS threepl_name`;
const LIVE_JOIN = `JOIN scm.threepl_companies t ON t.id = u.threepl_company_id AND t.company_id = u.company_id AND t.is_active`;

function toUser(r: Record<string, unknown>): ThreeplUser {
  return {
    id: int(r.id),
    name: str(r.name),
    email: str(r.email),
    companyId: int(r.company_id),
    threeplId: str(r.threepl_id),
    threeplName: str(r.threepl_name),
  };
}

async function openSession(
  db: Db, userId: number, checkedHash: string, ip: string | null, userAgent: string | null,
): Promise<{ token: string; expiresAt: string } | null> {
  const token = newToken();
  const rows = await db.query<{ expires_at: string }>(
    `INSERT INTO scm.threepl_sessions (token_hash, user_id, expires_at, ip, user_agent)
     SELECT $1, u.id, now() + make_interval(hours => $3), $4, $5
       FROM scm.threepl_users u ${LIVE_JOIN}
      WHERE u.id = $2 AND u.status = 'active' AND u.password_hash = $6
        FOR SHARE OF u
     RETURNING to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at`,
    [await sha256Hex(token), userId, SESSION_HOURS, ip, userAgent ? userAgent.slice(0, 300) : null, checkedHash],
  );
  const row = first(rows);
  return row ? { token, expiresAt: str(row.expires_at) } : null;
}

type TryDoor = "signin" | "password_change";

async function wrongTries(db: Db, email: string, door: TryDoor): Promise<{ all: number; atDoor: number }> {
  const rows = await db.query<{ all_tries: number; door_tries: number }>(
    `SELECT count(*)::int AS all_tries,
            (count(*) FILTER (WHERE f.detail->>'via' = $3))::int AS door_tries
       FROM scm.threepl_events f
      WHERE f.kind = 'signin_failed' AND f.subject = $1
        AND f.at > now() - make_interval(mins => $2)
        AND f.at > coalesce((SELECT max(g.at) FROM scm.threepl_events g
                              WHERE g.kind = 'password_set' AND g.subject = $1), '-infinity'::timestamptz)`,
    [email, FAIL_WINDOW_MINUTES, door],
  );
  const r = first(rows);
  return { all: int(r?.all_tries), atDoor: int(r?.door_tries) };
}

type Try = { ok: true; id: number } | { ok: false; atThisDoor: boolean };

async function takeTry(
  db: Db, t: { email: string; door: TryDoor; ip: string | null; companyId: number | null; threeplId: string | null; userId: number | null },
): Promise<Try> {
  const before = await wrongTries(db, t.email, t.door);
  if (before.all >= MAX_FAILS_PER_EMAIL) return { ok: false, atThisDoor: before.atDoor >= MAX_FAILS_PER_EMAIL };
  const made = await db.query<{ id: number }>(
    `INSERT INTO scm.threepl_events (kind, company_id, threepl_company_id, user_id, subject, ip, detail)
     VALUES ('signin_failed', $1, $2::uuid, $3, $4, $5, $6::text::jsonb)
     RETURNING id`,
    [t.companyId, t.threeplId, t.userId, t.email, t.ip, JSON.stringify({ via: t.door })],
  );
  const after = await wrongTries(db, t.email, t.door);
  if (after.all > MAX_FAILS_PER_EMAIL) return { ok: false, atThisDoor: after.atDoor > MAX_FAILS_PER_EMAIL };
  return { ok: true, id: int(first(made)?.id) };
}

/** Sign in with email and password. The same statements run whether or not the email exists. */
export async function signIn(
  db: Db, input: { email: unknown; password: unknown; ip: string | null; userAgent: string | null },
): Promise<Outcome<{ token: string; expiresAt: string; user: ThreeplUser }>> {
  const email = normEmail(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  if (!isEmail(email) || !password || password.length > MAX_PASSWORD) return { ok: false, status: 401, error: WRONG };
  const found = await db.query(
    `SELECT ${USER_COLUMNS}, u.password_hash, u.status
       FROM scm.threepl_users u ${LIVE_JOIN}
      WHERE u.email = $1 AND ${FRESH}`,
    [email],
  );
  const row = first(found);
  const tried = await takeTry(db, {
    email, door: "signin", ip: input.ip,
    companyId: row ? int(row.company_id) : null, threeplId: row ? str(row.threepl_id) : null, userId: row ? int(row.id) : null,
  });
  if (!tried.ok) return { ok: false, status: 429, error: LOCKED };
  const stored = row && typeof row.password_hash === "string" && row.password_hash ? row.password_hash : await decoyHash();
  const matches = await verifyPassword(password, stored);
  const allowed = !!row && !!row.password_hash && matches && row.status === "active";
  if (!allowed) return { ok: false, status: 401, error: WRONG };
  const user = toUser(row);
  await db.query(`DELETE FROM scm.threepl_sessions WHERE user_id = $1 AND expires_at <= now()`, [user.id]);
  const session = await openSession(db, user.id, stored, input.ip, input.userAgent);
  if (!session) return { ok: false, status: 401, error: WRONG };
  await db.query(`UPDATE scm.threepl_events SET kind = 'signin' WHERE id = $1`, [tried.id]);
  await db.query(`UPDATE scm.threepl_users SET last_login_at = now() WHERE id = $1`, [user.id]);
  return { ok: true, ...session, user };
}

/** The person behind a bearer token, or null. Read on every request, so a disabled person or company is out at once. */
export async function resolveSession(db: Db, token: string): Promise<ThreeplUser | null> {
  if (!token || token.length > 200) return null;
  const hash = await sha256Hex(token);
  const rows = await db.query(
    `SELECT ${USER_COLUMNS}, (ses.last_seen_at < now() - interval '5 minutes') AS stale
       FROM scm.threepl_sessions ses
       JOIN scm.threepl_users u ON u.id = ses.user_id AND u.status = 'active'
       ${LIVE_JOIN}
      WHERE ses.token_hash = $1 AND ses.expires_at > now()`,
    [hash],
  );
  const row = first(rows);
  if (!row) return null;
  if (row.stale === true) await db.query(`UPDATE scm.threepl_sessions SET last_seen_at = now() WHERE token_hash = $1`, [hash]);
  return toUser(row);
}

export async function signOut(db: Db, token: string): Promise<void> {
  if (!token) return;
  await db.query(`DELETE FROM scm.threepl_sessions WHERE token_hash = $1`, [await sha256Hex(token)]);
}

/** Whether a set-password link can still be used, and for whom. */
export async function readLink(db: Db, token: string): Promise<{ name: string; email: string; purpose: string } | null> {
  if (!token || token.length > 200) return null;
  const rows = await db.query(
    `SELECT u.name, u.email, l.purpose
       FROM scm.threepl_links l
       JOIN scm.threepl_users u ON u.id = l.user_id AND u.status = 'active'
      WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.expires_at > now()`,
    [await sha256Hex(token)],
  );
  const r = first(rows);
  return r ? { name: str(r.name), email: str(r.email), purpose: str(r.purpose) } : null;
}

export interface LinkUsed { email: string; session: { token: string; expiresAt: string; user: ThreeplUser } | null }

/** Choose a password through a link: the link works once, every older session ends, and the person is signed in. */
export async function useLink(
  db: Db, input: { token: string; password: unknown; ip: string | null; userAgent: string | null },
): Promise<Outcome<LinkUsed>> {
  const hash = input.token && input.token.length <= 200 ? await sha256Hex(input.token) : "";
  return db.tx(async (tx): Promise<Outcome<LinkUsed>> => {
    const rows = await tx.query(
      `SELECT ${USER_COLUMNS}
         FROM scm.threepl_links l
         JOIN scm.threepl_users u ON u.id = l.user_id AND u.status = 'active'
         JOIN scm.threepl_companies t ON t.id = u.threepl_company_id
        WHERE l.token_hash = $1 AND l.used_at IS NULL AND l.expires_at > now()
        FOR UPDATE OF l`,
      [hash],
    );
    const link = first(rows);
    if (!link) return { ok: false, status: 404, error: "This link is no longer valid. Ask for a new one." };
    const user = toUser(link);
    const problem = passwordProblem(input.password, user.email);
    if (problem) return { ok: false, status: 400, error: problem };
    const nextHash = await hashPassword(input.password as string);
    await tx.query(`UPDATE scm.threepl_users SET password_hash = $2, updated_at = now() WHERE id = $1`, [user.id, nextHash]);
    await tx.query(`UPDATE scm.threepl_links SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [user.id]);
    await tx.query(`DELETE FROM scm.threepl_sessions WHERE user_id = $1`, [user.id]);
    await recordEvent(tx, { kind: "password_set", subject: user.email, ip: input.ip, companyId: user.companyId, threeplId: user.threeplId, userId: user.id });
    const session = await openSession(tx, user.id, nextHash, input.ip, input.userAgent);
    if (!session) return { ok: true, email: user.email, session: null };
    await tx.query(`UPDATE scm.threepl_users SET last_login_at = now() WHERE id = $1`, [user.id]);
    await recordEvent(tx, {
      kind: "signin", subject: user.email, ip: input.ip, companyId: user.companyId, threeplId: user.threeplId, userId: user.id, detail: { via: "link" },
    });
    return { ok: true, email: user.email, session: { ...session, user } };
  });
}

/** Change one's own password; every session ends and a new one is opened for this browser. */
export async function changePassword(
  db: Db, user: ThreeplUser, input: { current: unknown; next: unknown; ip: string | null; userAgent: string | null },
): Promise<Outcome<{ token: string; expiresAt: string }>> {
  const current = typeof input.current === "string" ? input.current : "";
  const rows = await db.query(`SELECT password_hash FROM scm.threepl_users WHERE id = $1 AND ${FRESH}`, [user.id]);
  const hash = first(rows)?.password_hash;
  const stored = typeof hash === "string" ? hash : "";
  const tried = await takeTry(db, {
    email: user.email, door: "password_change", ip: input.ip, companyId: user.companyId, threeplId: user.threeplId, userId: user.id,
  });
  if (!tried.ok) {
    if (!tried.atThisDoor) return { ok: false, status: 429, error: LOCKED };
    await db.query(`DELETE FROM scm.threepl_sessions WHERE user_id = $1`, [user.id]);
    return { ok: false, status: 401, error: LOCKED };
  }
  if (!current || current.length > MAX_PASSWORD || !stored || !(await verifyPassword(current, stored))) {
    return { ok: false, status: 400, error: "Your current password is incorrect." };
  }
  await db.query(`DELETE FROM scm.threepl_events WHERE id = $1 AND kind = 'signin_failed'`, [tried.id]);
  const problem = passwordProblem(input.next, user.email);
  if (problem) return { ok: false, status: 400, error: problem };
  if (input.next === current) return { ok: false, status: 400, error: "Choose a password you have not used here." };
  const nextHash = await hashPassword(input.next as string);
  return db.tx(async (tx): Promise<Outcome<{ token: string; expiresAt: string }>> => {
    const changed = await tx.query(
      `UPDATE scm.threepl_users SET password_hash = $2, updated_at = now() WHERE id = $1 AND password_hash = $3 RETURNING id`,
      [user.id, nextHash, stored],
    );
    if (!first(changed)) return { ok: false, status: 400, error: "Your current password is incorrect." };
    await tx.query(`DELETE FROM scm.threepl_sessions WHERE user_id = $1`, [user.id]);
    const session = await openSession(tx, user.id, nextHash, input.ip, input.userAgent);
    if (!session) return { ok: false, status: 401, error: "Your session has ended. Please sign in again." };
    await recordEvent(tx, { kind: "password_changed", subject: user.email, ip: input.ip, companyId: user.companyId, threeplId: user.threeplId, userId: user.id });
    return { ok: true, ...session };
  });
}

/** A new one-time set-password link; older unused links stop working. The token is returned once, never stored. */
export async function issueLink(
  db: Db, input: { userId: number; staffUserId: string | null; forgot: boolean },
): Promise<{ token: string; purpose: "setup" | "reset"; expiresAt: string } | null> {
  return db.tx(async (tx) => {
    const rows = await tx.query(
      `SELECT id, email, company_id, threepl_company_id::text AS threepl_id, (password_hash IS NOT NULL) AS has_password, status
         FROM scm.threepl_users WHERE id = $1 FOR UPDATE`,
      [input.userId],
    );
    const u = first(rows);
    if (!u || u.status !== "active") return null;
    const purpose: "setup" | "reset" = u.has_password === true ? "reset" : "setup";
    await tx.query(`UPDATE scm.threepl_links SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, [input.userId]);
    const token = newToken();
    const made = await tx.query<{ expires_at: string }>(
      `INSERT INTO scm.threepl_links (token_hash, user_id, purpose, created_by, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(hours => $5))
       RETURNING to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS expires_at`,
      [await sha256Hex(token), input.userId, purpose, input.staffUserId, input.forgot ? RESET_LINK_HOURS : LINK_HOURS],
    );
    await recordEvent(tx, {
      kind: "link_issued", subject: str(u.email), companyId: int(u.company_id), threeplId: str(u.threepl_id), userId: input.userId,
      staffUserId: input.staffUserId, detail: input.forgot ? { purpose, via: "forgot" } : { purpose },
    });
    return { token, purpose, expiresAt: str(first(made)?.expires_at) };
  });
}

export interface ResetToSend {
  askId: number;
  userId: number;
  companyId: number;
  name: string;
  email: string;
  token: string;
  purpose: "setup" | "reset";
}

async function resetAsks(db: Db, email: string): Promise<number> {
  const rows = await db.query<{ asks: number }>(
    `SELECT count(*)::int AS asks FROM scm.threepl_events e
      WHERE e.kind IN ('reset_requested', 'reset_mailed', 'reset_not_mailed') AND e.subject = $1
        AND e.at > now() - make_interval(mins => $2)`,
    [email, RESET_WINDOW_MINUTES],
  );
  return int(first(rows)?.asks);
}

/** How a Forgot password ask ended: the email left, or a fixed reason why not. */
export async function settleReset(db: Db, askId: number, sent: boolean, reason: string | null): Promise<void> {
  await db.query(
    `UPDATE scm.threepl_events SET kind = $2, detail = $3::text::jsonb WHERE id = $1 AND kind = 'reset_requested'`,
    [askId, sent ? "reset_mailed" : "reset_not_mailed", JSON.stringify(sent || !reason ? {} : { reason })],
  );
}

/** Forgot password: what to email, or null when there is nothing to send. Nothing here reaches the caller. */
export async function requestReset(db: Db, input: { email: unknown; ip: string | null }): Promise<ResetToSend | null> {
  const email = normEmail(input.email);
  if (!isEmail(email)) return null;
  const rows = await db.query(
    `SELECT u.id, u.name, u.email, u.company_id, u.threepl_company_id::text AS threepl_id
       FROM scm.threepl_users u ${LIVE_JOIN}
      WHERE u.email = $1 AND u.status = 'active' AND ${FRESH}`,
    [email],
  );
  const u = first(rows);
  if (!u) return null;
  const userId = int(u.id);
  if ((await resetAsks(db, email)) >= MAX_RESET_MAILS_PER_EMAIL) return null;
  const asked = await db.query<{ id: number }>(
    `INSERT INTO scm.threepl_events (kind, company_id, threepl_company_id, user_id, subject, ip, detail)
     VALUES ('reset_requested', $1, $2::uuid, $3, $4, $5, '{}'::jsonb) RETURNING id`,
    [int(u.company_id), str(u.threepl_id), userId, email, input.ip],
  );
  const askId = int(first(asked)?.id);
  if ((await resetAsks(db, email)) > MAX_RESET_MAILS_PER_EMAIL) {
    await settleReset(db, askId, false, "Too many links were asked for. The limit starts again after an hour.");
    return null;
  }
  const link = await issueLink(db, { userId, staffUserId: null, forgot: true });
  if (!link) {
    await settleReset(db, askId, false, "The person was disabled before the link was made.");
    return null;
  }
  return { askId, userId, companyId: int(u.company_id), name: str(u.name), email, token: link.token, purpose: link.purpose };
}
