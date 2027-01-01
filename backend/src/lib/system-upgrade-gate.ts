import type { Env } from "../types";
import { timingSafeEqualStr } from "../services/auth";
import { sessionSigningSecret } from "../services/session-pass";
import { sidFor } from "../services/session-revocation";
import { verifySessionToken } from "../services/session-token";
import { storedTokenKey } from "../services/storedToken";
import { visitorIp } from "../middleware/rateLimit";
import { doorFor, newProvisional, provisionalCase, readBody, type KeptCall } from "./kept-calls";
import { anyHeld, canKeepAnswers, heldCounts, holdAnswer, holdCall, holdFile, MAX_HELD_BYTES, newItem, noteRefusedClockIn } from "./system-upgrade-held";
import { FRESH_MS, noticeOf, SAVE_ASKS_AFTER_MS, upgradeCode, upgradeStatus, type KeepAlive, type UpgradeStatus } from "./system-upgrade";

export const UPGRADE_HEADER = "X-System-Upgrade";
export const UPGRADE_MESSAGE =
  "The system is under maintenance. This press was not accepted. If you already pressed Save before this message, check the list first.";

const STATUS_PATH = "/api/system-upgrade";
const ANSWER_PATH = "/api/chat-callback";
const PUNCH_PATH = "/api/attendance/punch";
const OPEN_PATHS = new Set(["/", "/health", "/health/db"]);
const HUB_PAGES = "/api/public/meetings/";
const RELEASE_CHECK_PATHS = new Set(["/api/scm/suppliers", "/api/scm/mrp-lead-times"]);

type OriginAllowed = (origin: string | null) => string | undefined;

const bearer = (request: Request): string => /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? "";
const isRead = (request: Request): boolean => request.method === "GET" || request.method === "HEAD";

function alwaysOpen(request: Request, path: string, env: Env): boolean {
  if (request.method === "OPTIONS" || OPEN_PATHS.has(path) || path.startsWith(HUB_PAGES)) return true;
  if (!isRead(request)) return false;
  if (path === "/api/auth/status") return true;
  return RELEASE_CHECK_PATHS.has(path) && !!env.DASHBOARD_API_KEY && timingSafeEqualStr(bearer(request), env.DASHBOARD_API_KEY);
}

function testerPass(request: Request): string {
  const header = request.headers.get("X-Tester-Pass");
  if (header) return header.trim();
  const cookie = /(?:^|;\s*)hz_tester=([^;]+)/.exec(request.headers.get("Cookie") ?? "")?.[1] ?? "";
  try {
    return decodeURIComponent(cookie).trim();
  } catch {
    return "";
  }
}

async function isTester(request: Request, status: UpgradeStatus): Promise<boolean> {
  const pass = testerPass(request);
  const hash = status.window?.testerHash;
  if (!pass || !hash || pass.length > 200) return false;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pass)));
  return timingSafeEqualStr([...digest].map((b) => b.toString(16).padStart(2, "0")).join(""), hash);
}

function answer(request: Request, allowed: OriginAllowed, status: number, body: unknown, extra: Record<string, string>): Response {
  const origin = allowed(request.headers.get("Origin"));
  return new Response(request.method === "HEAD" ? null : JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Expose-Headers": `X-Request-Id, ${UPGRADE_HEADER}`,
      Vary: "Origin",
      ...(origin ? { "Access-Control-Allow-Origin": origin } : {}),
      ...extra,
    },
  });
}

const iso = (at: number | null | undefined): string | null => (at == null ? null : new Date(at).toISOString());

function notReady(env: Env, code: string | null): string[] {
  return [
    ...(code ? [] : ["The server does not know which system it is (SYSTEM_UPGRADE_CODE)."]),
    ...(canKeepAnswers(env) ? [] : ["The key that protects customer answers is not set (SYSTEM_UPGRADE_HOLD_KEYS)."]),
  ];
}

async function detail(env: Env, code: string | null): Promise<Record<string, unknown>> {
  const missing = notReady(env, code);
  const counts = code
    ? await heldCounts(env, code).catch((e: unknown) => {
        console.error("[system-upgrade] the kept answers could not be counted", e instanceof Error ? e.message : e);
        return { held: null, failed: null };
      })
    : { held: null, failed: null };
  return { ready: missing.length === 0, missing, ...counts };
}

async function ownStatus(request: Request, url: URL, env: Env, keepAlive: KeepAlive | null, allowed: OriginAllowed): Promise<Response> {
  const code = upgradeCode(env);
  const full = url.searchParams.get("detail") === "1";
  const status: UpgradeStatus = code ? await upgradeStatus(env, code, keepAlive, full ? 0 : FRESH_MS) : { phase: "open", window: null, forcedOpenUntil: null };
  const { phase } = status;
  const shown = phase === "open" ? null : status.window;
  return answer(request, allowed, 200, {
    state: phase,
    covered: code !== null,
    forcedOpen: status.forcedOpenUntil !== null,
    forcedOpenUntil: status.forcedOpenUntil,
    changedAt: status.window?.changedAt ?? null,
    windowId: shown?.windowId ?? null,
    now: new Date().toISOString(),
    startsAt: iso(shown?.startsAt),
    serverClosesAt: iso(shown?.serverClosesAt),
    expectedEndAt: shown?.expectedEndAt ?? null,
    note: shown ? { en: shown.note, zh: "" } : null,
    ...noticeOf(status.window, Date.now()),
    tester: await isTester(request, status),
    ...(full ? await detail(env, code) : {}),
  }, {});
}

const refusal = (request: Request, allowed: OriginAllowed, status: UpgradeStatus): Response =>
  answer(request, allowed, 503, {
    error: UPGRADE_MESSAGE, message: UPGRADE_MESSAGE, code: "SYSTEM_UPGRADE", expectedEndAt: status.window?.expectedEndAt ?? null,
  }, { "Retry-After": "60", [UPGRADE_HEADER]: "closed" });

const isCustomerAnswer = (request: Request, path: string, env: Env): boolean =>
  request.method === "POST" && path.replace(/\/$/, "") === ANSWER_PATH &&
  !!env.CHAT_CALLBACK_KEY && timingSafeEqualStr(request.headers.get("X-Chat-Key") ?? "", env.CHAT_CALLBACK_KEY);

async function keepAnswer(request: Request, env: Env, code: string, allowed: OriginAllowed): Promise<Response | null> {
  try {
    const text = await request.clone().text();
    if (text.length > MAX_HELD_BYTES) return null;
    const body: unknown = JSON.parse(text);
    if (typeof body !== "object" || body === null) return null;
    await holdAnswer(env, code, text);
    return answer(request, allowed, 200, { ok: true, held: true }, {});
  } catch (e) {
    console.error("[system-upgrade] a customer answer could not be kept", e instanceof Error ? e.message : e);
    return null;
  }
}

const MOST_WORDS = 1024 * 1024;
const PUBLIC_MOST = 40;
const PUBLIC_WINDOW_MS = 15 * 60_000;
const PUBLIC_BOX_FULL = 4_000;
let publicCalls = new Map<string, number>();
let publicSince = 0;

function tooMany(address: string): boolean {
  if (Date.now() - publicSince > PUBLIC_WINDOW_MS) {
    publicCalls = new Map();
    publicSince = Date.now();
  }
  const n = (publicCalls.get(address) ?? 0) + 1;
  publicCalls.set(address, n);
  return n > PUBLIC_MOST;
}

const TOO_MANY = { error: "Too many attempts. Please wait a few minutes and try again." };

interface KeepOffer {
  provisional: boolean;
  inOrder: boolean;
  keep: () => Promise<Response | null>;
}

function outsideCall(request: Request, url: URL, env: Env, code: string, allowed: OriginAllowed): KeepOffer | null {
  const path = url.pathname.replace(/\/$/, "");
  const door = doorFor(request.method, path);
  const sender = door?.sender(request, path, env);
  if (!door || !sender) return null;
  const say = (said: { status: number; body: unknown }): Response => answer(request, allowed, said.status, said.body, {});
  const keep = async (): Promise<Response | null> => {
    try {
      if (!canKeepAnswers(env)) return null;
      if (door.isPublic) {
        if (tooMany(visitorIp({ req: { header: (name) => request.headers.get(name) ?? undefined } }))) return say({ status: 429, body: TOO_MANY });
        if ((await heldCounts(env, code)).held >= PUBLIC_BOX_FULL) return null;
      }
      const most = door.fileFor(request.method, path);
      const body = most === null ? await request.clone().text() : null;
      if (body !== null && (body.length > (door.isPublic ? MAX_HELD_BYTES : MOST_WORDS) || !readBody(body || null))) return null;
      const provisional = newProvisional();
      const reply = door.reply(body || null, provisional);
      if (reply.status >= 400) return say(reply);
      const item = newItem();
      let file: KeptCall["file"] = null;
      if (most !== null) {
        if (!request.body) return say({ status: 400, body: { error: "empty body" } });
        file = await holdFile(env, code, item.id, request.body, most);
        if (!file) return say({ status: 413, body: { error: `File exceeds ${most / 1024 / 1024}MB limit` } });
      }
      await holdCall(env, code, item, {
        door: door.name, method: request.method, path: path + url.search, type: request.headers.get("Content-Type") ?? "application/json",
        body: body || null, file, provisional, ...sender,
      });
      return say(reply);
    } catch (e) {
      console.error(`[system-upgrade] a call to ${door.name} could not be kept`, e instanceof Error ? e.message : e);
      return null;
    }
  };
  return { provisional: provisionalCase(url.pathname + url.search) !== null, inOrder: door.inOrder, keep };
}

async function signInReference(request: Request, env: Env, token: string): Promise<string> {
  const secret = sessionSigningSecret(env);
  const pass = request.headers.get("X-Session-Pass");
  if (secret && pass) {
    const read = await verifySessionToken(pass, secret, Date.now());
    if (read.ok && typeof read.claims.uid === "number" && read.claims.sid === (await sidFor(token))) return `user:${read.claims.uid}`;
  }
  return storedTokenKey(token);
}

async function listForHr(request: Request, env: Env, code: string): Promise<void> {
  const token = bearer(request);
  if (!token) return;
  try {
    await noteRefusedClockIn(env, code, await signInReference(request, env, token));
  } catch (e) {
    console.error("[system-upgrade] a refused clock-in was not listed", e instanceof Error ? e.message : e);
  }
}

/** The outermost door. Answers the request itself (status address, refusal, kept answer), or null to let it through. */
export async function systemUpgradeGate(request: Request, env: Env, keepAlive: KeepAlive | null, allowed: OriginAllowed): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === STATUS_PATH && isRead(request)) return ownStatus(request, url, env, keepAlive, allowed);
  if (alwaysOpen(request, path, env)) return null;
  const code = upgradeCode(env);
  if (!code) return null;
  const status = await upgradeStatus(env, code, keepAlive, isRead(request) ? null : SAVE_ASKS_AFTER_MS);
  const customerAnswer = isCustomerAnswer(request, path, env);
  const outside = outsideCall(request, url, env, code, allowed);
  if (status.phase !== "closed") {
    if (outside && (outside.provisional || (outside.inOrder && (await anyHeld(env, code).catch(() => false))))) {
      return (await outside.keep()) ?? refusal(request, allowed, status);
    }
    if (!customerAnswer || !(await anyHeld(env, code).catch(() => false))) return null;
    return keepAnswer(request, env, code, allowed);
  }
  if (await isTester(request, status)) return null;
  if (customerAnswer) return (await keepAnswer(request, env, code, allowed)) ?? refusal(request, allowed, status);
  if (outside) return (await outside.keep()) ?? refusal(request, allowed, status);
  if (request.method === "POST" && path === PUNCH_PATH) await listForHr(request, env, code);
  return refusal(request, allowed, status);
}
