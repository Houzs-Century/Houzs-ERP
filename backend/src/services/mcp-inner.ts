import { UPLOAD_KIND, uploadTargetOf } from "./mcp-upload-targets";
import { isDeleteAction, routeWritable } from "./mcp-route-catalog";

export const MCP_INNER_HEADER = "x-houzs-mcp-inner";

let secret: string | null = null;
export function mcpInnerSecret(): string {
  if (!secret) {
    const a = new Uint8Array(32);
    crypto.getRandomValues(a);
    secret = Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  return secret;
}

export function isMcpInner(value: string | undefined): boolean {
  if (!value || !secret || value.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < value.length; i++) diff |= value.charCodeAt(i) ^ secret.charCodeAt(i);
  return diff === 0;
}

export const VERIFIED_TTL_MS = 15_000;
const verified = new Map<string, { id: unknown; exp: number }>();

export function rememberVerified(token: string, id: unknown, now: number): void {
  if (verified.size > 500) {
    for (const [k, v] of verified) if (v.exp <= now) verified.delete(k);
  }
  verified.set(token, { id, exp: now + VERIFIED_TTL_MS });
}

export function recallVerified<T>(token: string, now: number): T | null {
  const e = verified.get(token);
  if (!e) return null;
  if (e.exp <= now) {
    verified.delete(token);
    return null;
  }
  return e.id as T;
}

export const MCP_ACTION_HEADER = "x-houzs-mcp-action";

/**
 * The only routes a confirmed AI action may call, one per action kind. `path` is
 * the route as written in the ERP; `pattern` is what the concrete path must match
 * (an id in place of :id). Owner 2026-11-26: meetings, email, Mail Center replies
 * and service-case notes; never orders, money, stock, approvals or deletes.
 */
export const ACTION_ALLOWLIST: readonly { kind: string; method: string; path: string; pattern: RegExp }[] = [
  { kind: "meeting", method: "POST", path: "/api/meetings/meetings", pattern: /^\/api\/meetings\/meetings$/ },
  { kind: "email", method: "POST", path: "/api/mail-center/compose", pattern: /^\/api\/mail-center\/compose$/ },
  { kind: "mail_reply", method: "POST", path: "/api/mail-center/threads/:id/reply", pattern: /^\/api\/mail-center\/threads\/[A-Za-z0-9_-]{1,100}\/reply$/ },
  { kind: "note", method: "POST", path: "/api/assr/:id/notes", pattern: /^\/api\/assr\/\d{1,12}\/notes$/ },
];

import { SO_EDIT_LEASE_HEADER } from "../scm/lib/so-edit-lease";

export const ARMED_TTL_MS = 30_000;
/** The armed kind of a catalogued write route (services/mcp-route-catalog.ts); allowed when the route is catalogued and not `never`. */
export const ROUTE_KIND = "route";
const armed = new Map<string, { kind: string; tokenId: string; method: string; path: string; exp: number }>();

/** confirm_action, after claiming the row: open the door for exactly one call, with exactly this method, to exactly this path. */
export function armAction(actionId: string, kind: string, tokenId: string, method: string, path: string, now: number): void {
  for (const [k, v] of armed) if (v.exp <= now) armed.delete(k);
  armed.set(actionId, { kind, tokenId, method: method.toUpperCase(), path: path.replace(/\/+$/, ""), exp: now + ARMED_TTL_MS });
}

/** Drop an armed action that was never used (the inner call failed before auth). */
export function disarmAction(actionId: string): void {
  armed.delete(actionId);
}

/** middleware/auth.ts: may this non-GET MCP request through? Single use: a match is consumed. */
export function admitMcpWrite(a: { method: string; path: string; actionId: string | undefined; tokenId: string; now: number }): boolean {
  if (!a.actionId) return false;
  const e = armed.get(a.actionId);
  if (!e) return false;
  armed.delete(a.actionId);
  if (e.exp <= a.now || e.tokenId !== a.tokenId) return false;
  const p = a.path.replace(/\/+$/, "");
  if (p !== e.path || a.method.toUpperCase() !== e.method) return false;
  if (e.kind === ROUTE_KIND) return routeWritable(a.method, p);
  if (isDeleteAction(a.method, p)) return false;
  if (e.kind === UPLOAD_KIND) return uploadTargetOf(a.method, p) !== null;
  return ACTION_ALLOWLIST.some((r) => r.kind === e.kind && r.method === a.method.toUpperCase() && r.pattern.test(p));
}

/** The allowlisted call for an action kind: the method and the concrete path (`id` fills :id). Null when the kind or id does not fit. */
export function actionRoute(kind: string, id: string | null): { method: string; path: string } | null {
  const r = ACTION_ALLOWLIST.find((x) => x.kind === kind);
  if (!r) return null;
  const path = r.path.includes(":id") ? (id === null ? "" : r.path.replace(":id", id)) : r.path;
  return path && r.pattern.test(path) ? { method: r.method, path } : null;
}

/**
 * The headers one armed write carries beyond the caller's own: which approval it is, and, where the route demands
 * it, the sales order's edit lock under the exact name requireSoLineWriteLease reads (owner 2026-12-24). The lock
 * lives here rather than at the call site so a test can see whether a write would really hold it: a fake `write`
 * is handed the token directly and would say yes to a request that never sent it.
 */
export function innerWriteHeaders(a: { actionId: string; lease: string | null; contentType: string | null }): Record<string, string> {
  return {
    [MCP_ACTION_HEADER]: a.actionId,
    ...(a.lease ? { [SO_EDIT_LEASE_HEADER]: a.lease } : {}),
    ...(a.contentType ? { "content-type": a.contentType } : {}),
  };
}
