// ---------------------------------------------------------------------------
// mcp-store.ts — storage for the AI Connector (MCP), routes/mcp.ts + routes/mcpAdmin.ts.
//
// Owner 2026-11-25 「把全部系统的mcp都complete掉」: staff connect Claude / ChatGPT
// to the ERP with THEIR OWN login, read-only, and the owner sees who connected
// and what was looked up. Tables: migration 20261125T2200_mcp_connector.sql.
// Tokens are stored as SHA-256 hashes only.
// ---------------------------------------------------------------------------
import type { StoredConfirmation } from "./mcp-outcome";
import { actionWeight } from "./mcp-bulk-store";
import type { Env } from "../types";
import type { FeedbackStore } from "./mcp-wrong-answer";

type Db = Env["DB"];

export const MCP_TOKEN_PREFIX = "hzmcp_";
export const MCP_REFRESH_PREFIX = "hzmcpr_";
export const ACCESS_TTL_MS = 24 * 60 * 60 * 1000;
export const REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 10 * 60 * 1000;

/** Who may manage the connector (approve, disconnect). The Owner's "*" covers it. */
export const MCP_ADMIN_PERMISSION = "ai_connector.manage";


export function randomToken(bytes = 32): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return btoa(String.fromCharCode(...a)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** PKCE S256: BASE64URL(SHA256(verifier)) === challenge. */
export async function pkceS256(verifier: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const str = (r: Record<string, unknown>, ...keys: string[]): string => {
  for (const k of keys) {
    const v = r[k];
    if (v !== undefined && v !== null) return String(v);
  }
  return "";
};


/** Admins (holders of MCP_ADMIN_PERMISSION, via "*" too) always may; others need approval. */
export async function hasMcpAccess(db: Db, userId: number, isAdmin: boolean): Promise<boolean> {
  if (isAdmin) return true;
  const row = await db.prepare("SELECT user_id FROM mcp_access WHERE user_id = ?").bind(userId).first();
  return !!row;
}


export type McpClient = { clientId: string; clientName: string; redirectUris: string[] };

export async function getClient(db: Db, clientId: string): Promise<McpClient | null> {
  const r = await db.prepare("SELECT client_id, client_name, redirect_uris FROM mcp_oauth_clients WHERE client_id = ?").bind(clientId).first<Record<string, unknown>>();
  if (!r) return null;
  let uris: string[] = [];
  try {
    uris = JSON.parse(str(r, "redirect_uris")) as string[];
  } catch {
    uris = [];
  }
  return { clientId: str(r, "client_id"), clientName: str(r, "client_name") || "AI app", redirectUris: uris };
}

/** The only hosts a connector may send the sign-in code back to (R&D 2026-11-27 #1: open registration let any site phish a token). */
export const REDIRECT_HOSTS: Readonly<Record<string, string>> = { "claude.ai": "Claude", "claude.com": "Claude", "chatgpt.com": "ChatGPT" };
const LOOPBACK = ["localhost", "127.0.0.1"];

/** The label of a loopback client: never its own client_name (owner decision 2026-12-14). */
export const LOCAL_APP_LABEL = "Local app on your computer (e.g. Claude Code), unverified";

/**
 * A redirect URI a client may register: https to an allowlisted AI host, or a loopback redirect (RFC 8252, owner
 * decision 2026-12-14): scheme http, host exactly localhost or 127.0.0.1, any port and path. No userinfo, no fragment.
 */
export function validRedirectUri(u: string): boolean {
  try {
    if (u.includes("#")) return false;
    const url = new URL(u);
    if (url.username || url.password || /^[a-z]+:\/\/[^/]*@/i.test(u)) return false;
    if (LOOPBACK.includes(url.hostname)) return url.protocol === "http:";
    return url.protocol === "https:" && Object.prototype.hasOwnProperty.call(REDIRECT_HOSTS, url.hostname);
  } catch {
    return false;
  }
}

/** Whether the consent page must warn that this app is not one of the known AI hosts. */
export function unverifiedRedirect(redirectUri: string): boolean {
  try {
    return !Object.prototype.hasOwnProperty.call(REDIRECT_HOSTS, new URL(redirectUri).hostname);
  } catch {
    return true;
  }
}

/** The app name the consent page headlines: from the redirect host, never from the name the client chose for itself. */
export function consentAppLabel(clientName: string, redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    if (Object.prototype.hasOwnProperty.call(REDIRECT_HOSTS, url.hostname)) return REDIRECT_HOSTS[url.hostname];
    if (LOOPBACK.includes(url.hostname)) return LOCAL_APP_LABEL;
  } catch {
    return "AI app";
  }
  return "AI app";
}

export async function registerClient(db: Db, name: string, redirectUris: string[]): Promise<McpClient> {
  const clientId = `mcpc_${randomToken(18)}`;
  const clientName = (name || "AI app").slice(0, 80);
  await db
    .prepare("INSERT INTO mcp_oauth_clients (client_id, client_name, redirect_uris, created_at) VALUES (?, ?, ?, ?)")
    .bind(clientId, clientName, JSON.stringify(redirectUris), new Date().toISOString())
    .run();
  return { clientId, clientName, redirectUris };
}

/** Registered apps unused for this long, with no token, are removed (owner security review 2026-12-14). */
export const UNUSED_CLIENT_DAYS = 30;

/** Remove self-registered apps (mcpc_) older than UNUSED_CLIENT_DAYS that never got a token. Runs on each new registration. */
export async function pruneUnusedClients(db: Db, now: number): Promise<void> {
  const cutoff = new Date(now - UNUSED_CLIENT_DAYS * 86_400_000).toISOString();
  await db
    .prepare("DELETE FROM mcp_oauth_clients WHERE client_id LIKE 'mcpc\\_%' ESCAPE '\\' AND created_at < ? AND NOT EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.client_id = mcp_oauth_clients.client_id)")
    .bind(cutoff)
    .run();
}

/** A friendly app name for the admin page, from the registered client name. */
export function appLabel(clientName: string): string {
  const n = clientName.toLowerCase();
  if (n.includes("claude")) return "Claude";
  if (n.includes("chatgpt") || n.includes("openai")) return "ChatGPT";
  if (n.includes("gemini") || n.includes("google")) return "Gemini";
  return clientName || "AI app";
}


export type AuthRequest = { id: string; clientId: string; redirectUri: string; state: string; codeChallenge: string };

/** Remove sign-in requests that expired without being used (security audit ERP-29). */
export async function pruneExpiredAuthRequests(db: Db, now: number): Promise<void> {
  await db.prepare("DELETE FROM mcp_auth_requests WHERE expires_at < ?").bind(new Date(now).toISOString()).run();
}

export async function createAuthRequest(db: Db, a: Omit<AuthRequest, "id">): Promise<string> {
  const id = `mcpa_${randomToken(18)}`;
  await db
    .prepare("INSERT INTO mcp_auth_requests (id, client_id, redirect_uri, state, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, a.clientId, a.redirectUri, a.state, a.codeChallenge, new Date(Date.now() + CODE_TTL_MS).toISOString())
    .run();
  return id;
}

export async function getAuthRequest(db: Db, id: string): Promise<AuthRequest | null> {
  const r = await db
    .prepare("SELECT id, client_id, redirect_uri, state, code_challenge FROM mcp_auth_requests WHERE id = ? AND expires_at > ?")
    .bind(id, new Date().toISOString())
    .first<Record<string, unknown>>();
  if (!r) return null;
  return { id: str(r, "id"), clientId: str(r, "client_id"), redirectUri: str(r, "redirect_uri"), state: str(r, "state"), codeChallenge: str(r, "code_challenge") };
}

/** Single use: whoever deletes the row owns the decision. */
export async function takeAuthRequest(db: Db, id: string): Promise<AuthRequest | null> {
  const r = await db
    .prepare("DELETE FROM mcp_auth_requests WHERE id = ? AND expires_at > ? RETURNING id, client_id, redirect_uri, state, code_challenge")
    .bind(id, new Date().toISOString())
    .first<Record<string, unknown>>();
  if (!r) return null;
  return { id: str(r, "id"), clientId: str(r, "client_id"), redirectUri: str(r, "redirect_uri"), state: str(r, "state"), codeChallenge: str(r, "code_challenge") };
}


export async function createCode(db: Db, a: { clientId: string; userId: number; redirectUri: string; codeChallenge: string }): Promise<string> {
  const code = randomToken(32);
  await db
    .prepare(
      `INSERT INTO mcp_oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at, used)
       VALUES (?, ?, ?, ?, ?, ?, 0)`,
    )
    .bind(await sha256Hex(code), a.clientId, a.userId, a.redirectUri, a.codeChallenge, new Date(Date.now() + CODE_TTL_MS).toISOString())
    .run();
  return code;
}

/** Single use: the UPDATE claims the code; a replay finds used = 1 and fails. */
export async function consumeCode(db: Db, code: string): Promise<{ clientId: string; userId: number; redirectUri: string; codeChallenge: string } | null> {
  const r = await db
    .prepare(
      `UPDATE mcp_oauth_codes SET used = 1
        WHERE code_hash = ? AND used = 0 AND expires_at > ?
        RETURNING client_id, user_id, redirect_uri, code_challenge`,
    )
    .bind(await sha256Hex(code), new Date().toISOString())
    .first<Record<string, unknown>>();
  if (!r) return null;
  return { clientId: str(r, "client_id"), userId: Number(str(r, "user_id")), redirectUri: str(r, "redirect_uri"), codeChallenge: str(r, "code_challenge") };
}


export type IssuedTokens = { accessToken: string; refreshToken: string; expiresIn: number; tokenId: string };

export async function issueTokens(db: Db, userId: number, clientId: string): Promise<IssuedTokens> {
  const accessToken = MCP_TOKEN_PREFIX + randomToken(32);
  const refreshToken = MCP_REFRESH_PREFIX + randomToken(32);
  const tokenId = `mcpt_${randomToken(12)}`;
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO mcp_tokens (id, user_id, client_id, access_hash, access_expires_at, refresh_hash, refresh_expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      tokenId,
      userId,
      clientId,
      await sha256Hex(accessToken),
      new Date(now + ACCESS_TTL_MS).toISOString(),
      await sha256Hex(refreshToken),
      new Date(now + REFRESH_TTL_MS).toISOString(),
      new Date(now).toISOString(),
    )
    .run();
  return { accessToken, refreshToken, expiresIn: Math.floor(ACCESS_TTL_MS / 1000), tokenId };
}

/** Rotate: the old refresh token stops working the moment a new pair is issued. */
export async function refreshTokens(db: Db, refreshToken: string, clientId: string): Promise<(IssuedTokens & { userId: number }) | null> {
  const h = await sha256Hex(refreshToken);
  const r = await db
    .prepare("SELECT id, user_id, client_id FROM mcp_tokens WHERE refresh_hash = ? AND revoked_at IS NULL AND refresh_expires_at > ?")
    .bind(h, new Date().toISOString())
    .first<Record<string, unknown>>();
  if (!r || str(r, "client_id") !== clientId) return null;
  const accessToken = MCP_TOKEN_PREFIX + randomToken(32);
  const newRefresh = MCP_REFRESH_PREFIX + randomToken(32);
  const now = Date.now();
  const upd = await db
    .prepare(
      `UPDATE mcp_tokens SET access_hash = ?, access_expires_at = ?, refresh_hash = ?, refresh_expires_at = ?
        WHERE id = ? AND refresh_hash = ? AND revoked_at IS NULL
        RETURNING id`,
    )
    .bind(await sha256Hex(accessToken), new Date(now + ACCESS_TTL_MS).toISOString(), await sha256Hex(newRefresh), new Date(now + REFRESH_TTL_MS).toISOString(), str(r, "id"), h)
    .first();
  if (!upd) return null;
  return { accessToken, refreshToken: newRefresh, expiresIn: Math.floor(ACCESS_TTL_MS / 1000), tokenId: str(r, "id"), userId: Number(str(r, "user_id")) };
}

export type McpTokenRow = { tokenId: string; userId: number; clientId: string };

/** The token row behind an access token (unknown / expired / revoked → null). Access is re-checked by the caller. */
export async function resolveAccessToken(db: Db, token: string): Promise<McpTokenRow | null> {
  if (!token.startsWith(MCP_TOKEN_PREFIX)) return null;
  const r = await db
    .prepare(
      `SELECT id, user_id, client_id, last_used_at FROM mcp_tokens
        WHERE access_hash = ? AND revoked_at IS NULL AND access_expires_at > ?
        LIMIT 1`,
    )
    .bind(await sha256Hex(token), new Date().toISOString())
    .first<Record<string, unknown>>();
  if (!r) return null;
  const row: McpTokenRow = { tokenId: str(r, "id"), userId: Number(str(r, "user_id")), clientId: str(r, "client_id") };
  const last = str(r, "last_used_at");
  if (!last || Date.now() - Date.parse(last) > 60_000) {
    try {
      await db.prepare("UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?").bind(new Date().toISOString(), row.tokenId).run();
    } catch {
    }
  }
  return row;
}

/** Is the AI connection that proposed an action still live (not revoked, refresh not expired) and this person's? */
export async function connectionLive(db: Db, tokenId: string, userId: number): Promise<boolean> {
  const r = await db
    .prepare("SELECT id FROM mcp_tokens WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND refresh_expires_at > ?")
    .bind(tokenId, userId, new Date().toISOString())
    .first<Record<string, unknown>>();
  return !!r;
}

/** Drop a token minted for one ERP Approve click, and any revoked ones such clicks left before (review 2026-12-15). */
export async function dropClickTokens(db: Db, tokenId: string, clientId: string): Promise<void> {
  await db.prepare("DELETE FROM mcp_tokens WHERE client_id = ? AND (id = ? OR revoked_at IS NOT NULL)").bind(clientId, tokenId).run();
}

export async function revokeToken(db: Db, tokenId: string, userId: number | null): Promise<number> {
  const r = await db
    .prepare(`UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL ${userId === null ? "" : "AND user_id = ?"} RETURNING id`)
    .bind(new Date().toISOString(), tokenId, ...(userId === null ? [] : [userId]))
    .all();
  return r.results.length;
}

export async function revokeUserTokens(db: Db, userId: number): Promise<number> {
  await db.prepare("UPDATE mcp_oauth_codes SET used = 1 WHERE user_id = ? AND used = 0").bind(userId).run();
  const r = await db
    .prepare("UPDATE mcp_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL RETURNING id")
    .bind(new Date().toISOString(), userId)
    .all();
  return r.results.length;
}


export async function logCall(
  db: Db,
  c: {
    tokenId: string; userId: number; clientId: string; tool: string; target: string; status: number; ok: boolean; note: string; ms: number;
    questionRedacted?: string | null; metricIds?: string[] | null; errorClass?: string | null; clientVersion?: string | null;
  },
): Promise<void> {
  try {
    const metrics = (c.metricIds ?? []).map((m) => m.replace(/,/g, "").slice(0, 80)).filter(Boolean).slice(0, 20);
    await db
      .prepare(
        `INSERT INTO mcp_calls (id, token_id, user_id, client_id, tool, target, status, ok, note, ms, created_at,
           question_redacted, metric_ids, error_class, client_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, string_to_array(?, ','), ?, ?)`,
      )
      .bind(
        `mcpl_${randomToken(12)}`, c.tokenId, c.userId, c.clientId, c.tool, c.target.slice(0, 500), c.status, c.ok ? 1 : 0, c.note.slice(0, 300), c.ms, new Date().toISOString(),
        c.questionRedacted ? c.questionRedacted.slice(0, 300) : null, metrics.length ? metrics.join(",") : null,
        c.errorClass ? c.errorClass.slice(0, 40) : null, c.clientVersion ? c.clientVersion.slice(0, 80) : null,
      )
      .run();
  } catch (e) {
    console.warn("[mcp] call log failed:", e instanceof Error ? e.message : String(e));
  }
}


/** The app_settings key of the main "Allow AI actions" switch. */
export const ACTIONS_KEY = "mcp_actions_enabled";

/** "Allow AI actions (meetings, email)" — OFF unless an admin turned it on. A failed read is OFF. */
export async function actionsEnabled(db: Db): Promise<boolean> {
  try {
    const r = await db.prepare("SELECT value FROM app_settings WHERE key = ?").bind(ACTIONS_KEY).first<Record<string, unknown>>();
    return str(r ?? {}, "value") === "true";
  } catch (e) {
    console.warn("[mcp] actions switch read failed, treating as off:", e instanceof Error ? e.message : String(e));
    return false;
  }
}

export async function setActionsEnabled(db: Db, on: boolean): Promise<void> {
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(ACTIONS_KEY, on ? "true" : "false", new Date().toISOString())
    .run();
}

/** The per-action switches (owner 2026-11-26, round 4b): each new write action has its own, OFF until an admin turns it on. */
export const ACTION_SWITCH_KEYS = { mail_reply: "mcp_action_mail_reply_enabled", note: "mcp_action_note_enabled" } as const;
export type SwitchedKind = keyof typeof ACTION_SWITCH_KEYS;
export type ActionSwitches = { master: boolean } & Record<SwitchedKind, boolean>;
export const ALL_OFF: ActionSwitches = { master: false, mail_reply: false, note: false };

/** The master switch and every per-action switch in one read. A failed read is all OFF. */
export async function actionSwitches(db: Db): Promise<ActionSwitches> {
  const keys = [ACTIONS_KEY, ...Object.values(ACTION_SWITCH_KEYS)];
  try {
    const r = await db.prepare(`SELECT key, value FROM app_settings WHERE key IN (${keys.map(() => "?").join(", ")})`).bind(...keys).all<Record<string, unknown>>();
    const on = new Set(r.results.filter((x) => str(x, "value") === "true").map((x) => str(x, "key")));
    return { master: on.has(ACTIONS_KEY), mail_reply: on.has(ACTION_SWITCH_KEYS.mail_reply), note: on.has(ACTION_SWITCH_KEYS.note) };
  } catch (e) {
    console.warn("[mcp] action switches read failed, treating as off:", e instanceof Error ? e.message : String(e));
    return ALL_OFF;
  }
}

/** Turn one per-action switch on or off (the master switch is setActionsEnabled). */
export async function setActionSwitch(db: Db, kind: SwitchedKind, on: boolean): Promise<void> {
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(ACTION_SWITCH_KEYS[kind], on ? "true" : "false", new Date().toISOString())
    .run();
}

/** One module's AI write switches (owner 2026-12-13): `on` for its normal writes, `high` for its high-risk writes too. All OFF by default. */
export type ModuleSwitch = { on: boolean; high: boolean };
export type ModuleSwitches = Record<string, ModuleSwitch>;

/** The app_settings key of a module's switch. */
export const moduleSwitchKey = (module: string, high: boolean): string => `mcp_module_${module}${high ? "_high" : ""}_enabled`;

/** Every module's two switches in one read. A failed read or a missing row is OFF. */
export async function moduleSwitches(db: Db, modules: readonly string[]): Promise<ModuleSwitches> {
  const out: ModuleSwitches = Object.fromEntries(modules.map((m) => [m, { on: false, high: false }]));
  const keys = modules.flatMap((m) => [moduleSwitchKey(m, false), moduleSwitchKey(m, true)]);
  if (keys.length === 0) return out;
  try {
    const r = await db.prepare(`SELECT key, value FROM app_settings WHERE key IN (${keys.map(() => "?").join(", ")})`).bind(...keys).all<Record<string, unknown>>();
    const on = new Set(r.results.filter((x) => str(x, "value") === "true").map((x) => str(x, "key")));
    for (const m of modules) out[m] = { on: on.has(moduleSwitchKey(m, false)), high: on.has(moduleSwitchKey(m, true)) };
  } catch (e) {
    console.warn("[mcp] module switches read failed, treating as off:", e instanceof Error ? e.message : String(e));
  }
  return out;
}

/** Turn one module switch (normal or high-risk) on or off. */
export async function setModuleSwitch(db: Db, module: string, high: boolean, on: boolean): Promise<void> {
  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(moduleSwitchKey(module, high), on ? "true" : "false", new Date().toISOString())
    .run();
}

export type PendingAction = { id: string; kind: string; payload: Record<string, unknown>; summary: string; tokenId?: string };

export async function createPendingAction(
  db: Db,
  a: { tokenId: string; userId: number; kind: string; payload: Record<string, unknown>; summary: string; ttlMs: number },
): Promise<string> {
  const id = `mcpx_${randomToken(18)}`;
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO mcp_pending_actions (id, token_id, user_id, kind, payload_json, summary, created_at, expires_at, weight)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, a.tokenId, a.userId, a.kind, JSON.stringify(a.payload), a.summary.slice(0, 500), new Date(now).toISOString(), new Date(now + a.ttlMs).toISOString(), actionWeight(a.payload))
    .run();
  return id;
}

/**
 * Single use: the UPDATE claims the action for this token + person while it is
 * unused and unexpired; a replay, another token or a late confirm gets null.
 * `outcome` = 'confirmed' or 'cancelled'.
 */
export async function claimPendingAction(db: Db, id: string, tokenId: string, userId: number, outcome: "confirmed" | "cancelled", allowAwaiting: boolean): Promise<PendingAction | null> {
  const nowIso = new Date().toISOString();
  const r = await db
    .prepare(
      `UPDATE mcp_pending_actions SET used_at = ?, outcome = ?
        WHERE id = ? AND token_id = ? AND user_id = ? AND used_at IS NULL AND expires_at > ? AND (outcome IS NULL${allowAwaiting ? ` OR outcome = '${AWAITING_APPROVAL}'` : ""})
        RETURNING id, kind, payload_json, summary`,
    )
    .bind(nowIso, outcome, id, tokenId, userId, nowIso)
    .first<Record<string, unknown>>();
  return r ? pendingFromRow(r) : null;
}

function pendingFromRow(r: Record<string, unknown>): PendingAction | null {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(str(r, "payload_json")) as Record<string, unknown>;
  } catch {
    return null;
  }
  const tokenId = str(r, "token_id");
  return { id: str(r, "id"), kind: str(r, "kind"), payload, summary: str(r, "summary"), ...(tokenId ? { tokenId } : {}) };
}

/** An unused, unexpired action of this connection and person, without claiming it. */
export async function peekPendingAction(db: Db, id: string, tokenId: string, userId: number): Promise<PendingAction | null> {
  const r = await db
    .prepare("SELECT id, kind, payload_json, summary FROM mcp_pending_actions WHERE id = ? AND token_id = ? AND user_id = ? AND used_at IS NULL AND expires_at > ?")
    .bind(id, tokenId, userId, new Date().toISOString())
    .first<Record<string, unknown>>();
  return r ? pendingFromRow(r) : null;
}

const stamp = (v: unknown): string => (v instanceof Date ? v.toISOString() : v === null || v === undefined ? "" : String(v));

/** This person's own confirmation on this connection, whatever became of it. Anyone else's reads as null, exactly like one that never existed. */
export async function storedConfirmation(db: Db, id: string, tokenId: string, userId: number): Promise<StoredConfirmation | null> {
  const r = await db
    .prepare("SELECT outcome, outcome_note, used_at, expires_at FROM mcp_pending_actions WHERE id = ? AND token_id = ? AND user_id = ?")
    .bind(id, tokenId, userId)
    .first<Record<string, unknown>>();
  return r ? { outcome: str(r, "outcome"), note: str(r, "outcome_note"), usedAt: stamp(r.used_at), expiresAt: stamp(r.expires_at) } : null;
}

/** How far back a new record is compared with the ones the person already sent through the AI. */
export const TWIN_WINDOW_MS = 60 * 60 * 1000;

const withKeysInOneOrder = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(withKeysInOneOrder) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, withKeysInOneOrder(x)])) : v;

export type TwinRead = { state: "none" } | { state: "sent"; at: string } | { state: "unread" };

/** Whether this person sent the very same change (method, path, company and values) through the AI within the last hour. Refused ones do not count; one whose result is not known does. Only the fields compared are read, never a stored file. */
export async function recentTwin(db: Db, userId: number, payload: Record<string, unknown>, now: number): Promise<TwinRead> {
  try {
    const r = await db
      .prepare(
        `SELECT payload_json::jsonb ->> 'body' AS body, payload_json::jsonb ->> 'company' AS company, used_at FROM mcp_pending_actions
          WHERE user_id = ? AND kind = 'route' AND used_at > ? AND (outcome IN ('done', 'confirmed', 'approved') OR (outcome = 'failed' AND outcome_note LIKE 'HTTP 5%'))
            AND payload_json::jsonb ->> 'method' = ? AND payload_json::jsonb ->> 'path' = ?
          ORDER BY used_at DESC LIMIT 100`,
      )
      .bind(userId, new Date(now - TWIN_WINDOW_MS).toISOString(), String(payload.method), String(payload.path))
      .all<Record<string, unknown>>();
    const key = (company: string, body: unknown): string => JSON.stringify([company, withKeysInOneOrder(body ?? null)]);
    const want = key(String(payload.company ?? ""), payload.body);
    const hit = r.results.find((x) => key(str(x, "company"), JSON.parse(str(x, "body") || "null")) === want);
    return hit ? { state: "sent", at: stamp(hit.used_at) } : { state: "none" };
  } catch (e) {
    console.warn("[mcp] same-record check failed:", e instanceof Error ? e.message : String(e));
    return { state: "unread" };
  }
}

/** Outcome of a high-tier action waiting on the person's own click in the ERP. */
export const AWAITING_APPROVAL = "awaiting_approval";

/**
 * How long a high-tier item stays on the approval list once the person said yes in the chat (owner 2026-12-17,
 * as Hookka: a day, so the person, or a stand-in, has time to Approve). An unconfirmed proposal keeps PENDING_TTL_MS.
 */
export const AWAITING_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * confirm_action on a high-tier action: put it on the person's approval list in the ERP (runs nothing) and give it
 * AWAITING_APPROVAL_TTL_MS from now (the column and the payload's expiresAt). Only the first filing sets the clock; asking again never extends it. True when it is on the list.
 */
export async function markAwaitingApproval(db: Db, id: string, tokenId: string, userId: number, now: number = Date.now()): Promise<boolean> {
  const r = await db
    .prepare(
      `UPDATE mcp_pending_actions
          SET expires_at = CASE WHEN outcome IS NULL THEN ? ELSE expires_at END,
              payload_json = CASE WHEN outcome IS NULL THEN jsonb_set(payload_json::jsonb, '{expiresAt}', to_jsonb(?::bigint))::text ELSE payload_json END,
              outcome = '${AWAITING_APPROVAL}'
        WHERE id = ? AND token_id = ? AND user_id = ? AND used_at IS NULL AND expires_at > ? AND (outcome IS NULL OR outcome = '${AWAITING_APPROVAL}')
        RETURNING id`,
    )
    .bind(new Date(now + AWAITING_APPROVAL_TTL_MS).toISOString(), now + AWAITING_APPROVAL_TTL_MS, id, tokenId, userId, new Date(now).toISOString())
    .first<Record<string, unknown>>();
  return !!r;
}

export type AwaitingItem = { id: string; summary: string; expiresAt: string; createdAt: string; attach?: { kind: string; id: string } };

/** The person's own approval list: unused, unexpired, waiting. An expired item is void and never listed. */
export async function listAwaitingApproval(db: Db, userId: number): Promise<AwaitingItem[]> {
  const r = await db
    .prepare(
      `SELECT id, summary, payload_json, expires_at, created_at FROM mcp_pending_actions
        WHERE user_id = ? AND used_at IS NULL AND expires_at > ? AND outcome = '${AWAITING_APPROVAL}' ORDER BY created_at`,
    )
    .bind(userId, new Date().toISOString())
    .all<Record<string, unknown>>();
  const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v ?? ""));
  return r.results.map((row) => {
    const p = pendingFromRow(row);
    const full = p && typeof p.payload.summary === "string" ? p.payload.summary : str(row, "summary");
    const a = p?.payload.attach as { kind?: unknown; id?: unknown } | undefined;
    const attach = a && typeof a.kind === "string" && typeof a.id === "string" ? { kind: a.kind, id: a.id } : undefined;
    return { id: str(row, "id"), summary: full, expiresAt: iso(row.expires_at), createdAt: iso(row.created_at), ...(attach ? { attach } : {}) };
  });
}

/** The person's Approve or Reject click: takes the waiting item once (single use, own item, unexpired). */
export async function takeAwaitingApproval(db: Db, id: string, userId: number, outcome: "approved" | "rejected"): Promise<PendingAction | null> {
  const nowIso = new Date().toISOString();
  const r = await db
    .prepare(
      `UPDATE mcp_pending_actions SET used_at = ?, outcome = ?
        WHERE id = ? AND user_id = ? AND used_at IS NULL AND expires_at > ? AND outcome = '${AWAITING_APPROVAL}'
        RETURNING id, kind, payload_json, summary, token_id`,
    )
    .bind(nowIso, outcome, id, userId, nowIso)
    .first<Record<string, unknown>>();
  return r ? pendingFromRow(r) : null;
}

/**
 * The file bytes of one of this person's own cards, for showing them the photo before they approve it. Their own
 * row only, and no decision is taken: this is a read (owner 2026-12-24).
 */
export async function pendingFileRow(db: Db, id: string, userId: number): Promise<{ fileName: string; mime: string; b64: string } | null> {
  const r = await db
    .prepare("SELECT payload_json FROM mcp_pending_actions WHERE id = ? AND user_id = ? AND kind = 'route'")
    .bind(id, userId)
    .first<Record<string, unknown>>();
  if (!r) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(String(r.payload_json ?? "{}"));
  } catch {
    return null;
  }
  const p = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const u = p.upload && typeof p.upload === "object" ? (p.upload as Record<string, unknown>) : {};
  const b64 = typeof u.b64 === "string" ? u.b64 : "";
  return b64 ? { fileName: typeof u.fileName === "string" ? u.fileName : "file", mime: typeof u.mime === "string" ? u.mime : "", b64 } : null;
}

/** How a confirmed action ended ('done' / 'failed'), for the admin page. */
export async function finishPendingAction(db: Db, id: string, outcome: "done" | "failed" | "escalated", note: string): Promise<void> {
  await db.prepare("UPDATE mcp_pending_actions SET outcome = ?, outcome_note = ? WHERE id = ?").bind(outcome, note.slice(0, 300), id).run();
}

/** The person's own approved bulk change that has not ended, to run its next part; null when it ended, is not theirs, or was approved before `sinceMs`. */
export async function openBulkChange(db: Db, id: string, userId: number, sinceMs: number): Promise<PendingAction | null> {
  const r = await db
    .prepare("SELECT id, kind, payload_json, summary, token_id FROM mcp_pending_actions WHERE id = ? AND user_id = ? AND outcome = 'approved' AND used_at > ?")
    .bind(id, userId, new Date(sinceMs).toISOString())
    .first<Record<string, unknown>>();
  const row = r ? pendingFromRow(r) : null;
  return row?.payload.bulk === true ? row : null;
}


/** Clears question_redacted on calls older than `days` (owner default 180). The call row stays. Bounded; never throws. */
export async function purgeOldQuestions(db: Db, days: number, nowMs: number, limit = 5000): Promise<number> {
  try {
    const r = await db
      .prepare(
        `UPDATE mcp_calls SET question_redacted = NULL
         WHERE id IN (SELECT id FROM mcp_calls WHERE question_redacted IS NOT NULL AND created_at < ? LIMIT ?) RETURNING id`,
      )
      .bind(new Date(nowMs - days * 86_400_000).toISOString(), limit)
      .all();
    const f = await db
      .prepare(
        `UPDATE mcp_feedback SET question_redacted = NULL, mcp_value = NULL, staff_value = NULL
         WHERE id IN (SELECT id FROM mcp_feedback WHERE (question_redacted IS NOT NULL OR mcp_value IS NOT NULL OR staff_value IS NOT NULL) AND created_at < ? LIMIT ?) RETURNING id`,
      )
      .bind(new Date(nowMs - days * 86_400_000).toISOString(), limit)
      .all();
    return r.results.length + f.results.length;
  } catch (e) {
    console.warn("[mcp] question purge failed:", e instanceof Error ? e.message : String(e));
    return 0;
  }
}

/** mcp_feedback for services/mcp-wrong-answer.ts: count, an earlier filed report, insert. */
export function feedbackStore(db: Db, companyCode: string | null): FeedbackStore {
  return {
    async countRecent(staffId) {
      const r = await db
        .prepare("SELECT COUNT(*) AS n FROM mcp_feedback WHERE staff_id = ? AND created_at > ?")
        .bind(Number(staffId), new Date(Date.now() - 86_400_000).toISOString())
        .first<Record<string, unknown>>();
      return Number(r?.n ?? 0);
    },
    async findFiled(key) {
      const r = await db
        .prepare("SELECT hub_ticket_code FROM mcp_feedback WHERE idempotency_key = ? AND hub_ticket_code IS NOT NULL ORDER BY created_at DESC LIMIT 1")
        .bind(key)
        .first<Record<string, unknown>>();
      return r ? { hubTicketCode: str(r, "hub_ticket_code") } : null;
    },
    async insert(f) {
      await db
        .prepare(
          `INSERT INTO mcp_feedback (id, call_id, kind, metric_id, mcp_value, staff_value, staff_id, company_code, idempotency_key, hub_ticket_code, status, question_redacted, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(f.id, f.callId, f.kind, f.metricId, f.mcpValue, f.staffValue, Number(f.staffId), companyCode, f.idempotencyKey, f.hubTicketCode, f.status, f.questionRedacted || null, new Date().toISOString())
        .run();
    },
  };
}

export type WrongAnswerRow = { id: string; at: string; staffId: string; name: string; kind: string; metricId: string; question: string; mcpValue: string; staffValue: string; status: string; ticket: string };

/** Activity > Wrong answers: report_wrong_answer rows, newest first; staffId null = everyone's. */
export async function listWrongAnswers(db: Db, staffId: number | null, limit = 100, companyCodes: string[] | null = null): Promise<WrongAnswerRow[]> {
  if (companyCodes?.length === 0) return [];
  const conds: string[] = [];
  const args: unknown[] = [];
  if (staffId !== null) {
    conds.push("f.staff_id = ?");
    args.push(staffId);
  }
  if (companyCodes) {
    conds.push(`f.company_code IN (${companyCodes.map(() => "?").join(", ")})`);
    args.push(...companyCodes);
  }
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const stmt = db.prepare(
    `SELECT f.id, f.created_at, f.staff_id, f.kind, f.metric_id, f.question_redacted, f.mcp_value, f.staff_value, f.status, f.hub_ticket_code, u.name AS user_name, u.email AS user_email
       FROM mcp_feedback f LEFT JOIN users u ON u.id = f.staff_id
       ${where}
      ORDER BY f.created_at DESC LIMIT ${Math.max(1, Math.min(200, Math.floor(limit)))}`,
  );
  const res = await (args.length ? stmt.bind(...args) : stmt).all<Record<string, unknown>>();
  const t = (r: Record<string, unknown>, ...k: string[]) => {
    for (const key of k) {
      const v = r[key];
      if (v !== undefined && v !== null && v !== "") return v instanceof Date ? v.toISOString() : String(v);
    }
    return "";
  };
  return res.results.map((r) => ({
    id: t(r, "id"),
    at: t(r, "created_at"),
    staffId: t(r, "staff_id"),
    name: t(r, "user_name", "user_email"),
    kind: t(r, "kind"),
    metricId: t(r, "metric_id"),
    question: t(r, "question_redacted"),
    mcpValue: t(r, "mcp_value"),
    staffValue: t(r, "staff_value"),
    status: t(r, "status"),
    ticket: t(r, "hub_ticket_code"),
  }));
}
