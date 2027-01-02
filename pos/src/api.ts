/* The POS's two ways of talking to the ERP:
 *  - as an ADMIN during Device setup (ERP email + password → a staff session
 *    carried as a Bearer token, used only for /api/pos-admin/* and dropped
 *    when setup closes), and
 *  - as the DEVICE itself afterwards (X-POS-Device token minted at Prepare),
 *    for /api/pos-device/*.
 * Every call has a timeout so a captive-portal hotspot cannot hang the app. */
import { noteAnswer } from "./maintenance";

export class ApiError extends Error {
  constructor(public status: number, message: string, public body: unknown) {
    super(message);
  }
}

const TIMEOUT_MS = 15_000;

let writing = 0;
let wroteAt = 0;
/** A save or upload is on its way, or finished within `ms`: no reload now. */
export const apiWorking = (ms: number): boolean => writing > 0 || Date.now() - wroteAt < ms;

/** The words shown for a refused call: the server's sentence, never its short code (that stays on ApiError.body). */
export function refusalWords(body: unknown): string {
  const b = (body && typeof body === "object" ? body : {}) as { error?: unknown; message?: unknown; reason?: unknown; detail?: unknown };
  const sentence = (v: unknown): string => (typeof v === "string" && !/^([a-z][a-z0-9_]*|[A-Z][A-Z0-9]*(_[A-Z0-9]+)+)$/.test(v.trim()) ? v.trim() : "");
  const error = sentence(b.error);
  const reason = sentence(b.reason);
  if (error) return reason ? `${error}: ${reason}` : error;
  return sentence(b.message) || reason || sentence(b.detail) || "That did not work. Try again, and tell IT if it happens again.";
}

async function call<T>(path: string, init: RequestInit & { headers?: Record<string, string> }, timeoutMs = TIMEOUT_MS): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const saves = init.method !== "GET";
  if (saves) writing += 1;
  try {
    const res = await fetch(path, { ...init, signal: ctl.signal, headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}), ...init.headers } });
    noteAnswer(res);
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    if (!res.ok) {
      throw new ApiError(res.status, refusalWords(body), body);
    }
    return body as T;
  } finally {
    clearTimeout(timer);
    if (saves) { writing -= 1; wroteAt = Date.now(); }
  }
}

export const adminApi = {
  login: (email: string, password: string) =>
    call<{ token?: string; user_id?: number; totp_required?: boolean; challenge?: string; password_change_required?: boolean }>("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  totp: (challenge: string, code: string) =>
    call<{ token: string; password_change_required?: boolean }>("/api/auth/totp/login", { method: "POST", body: JSON.stringify({ challenge, code }) }),
  get: <T>(token: string, path: string) => call<T>(path, { method: "GET", headers: { Authorization: `Bearer ${token}` } }),
  post: <T>(token: string, path: string, body: unknown) => call<T>(path, { method: "POST", body: JSON.stringify(body), headers: { Authorization: `Bearer ${token}` } }),
  logout: (token: string) => call<unknown>("/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => null),
};

/** A displaced device asking for its terminal back, as a supervisor on another device sees it. */
export type ReconnectRequest = { terminal_id: number; code: string; asking_device: string | null; requested_at: string; holder_device: string | null; holder_last_seen_at: string | null; is_this_device: boolean };

export const deviceApi = {
  ping: () => call<{ ok: boolean; at: string }>("/api/pos-device/ping", { method: "GET" }, 5000),
  prepare: <T>(token: string) => call<{ bundle: T }>("/api/pos-device/prepare", { method: "GET", headers: { "X-POS-Device": token } }, 60_000),
  cashiers: <T>(token: string) => call<{ cashiers: T; cashiers_stamp: string }>("/api/pos-device/cashiers", { method: "GET", headers: { "X-POS-Device": token } }, 10_000),
  heartbeat: (token: string, body: unknown) => call<{ ok: boolean; at: string; catalog_version: number | null; cashiers_stamp?: string | null; reconnect_requests?: number }>("/api/pos-device/heartbeat", { method: "POST", body: JSON.stringify(body), headers: { "X-POS-Device": token } }, 10_000),
  salesBatch: (token: string, body: unknown) =>
    call<{ results: { uuid: string; status: "accepted" | "duplicate" | "updated" | "rejected"; reason?: string; stock_warning?: string | null }[]; at: string; accepted: number; duplicates: number; rejected: number }>(
      "/api/pos-device/sales/batch", { method: "POST", body: JSON.stringify(body), headers: { "X-POS-Device": token } }, 60_000),
  pair: <T>(code: string, device_name: string | null, platform: string) => call<T>("/api/pos-device/pair", { method: "POST", body: JSON.stringify({ code, device_name, platform }) }, 60_000),
  /* Reconnect by approval: the first two carry the DEAD token of a displaced device, the last two a live one. */
  reconnectRequest: (token: string, device_name: string) => call<{ status: "waiting" | "approved"; terminal: string }>("/api/pos-device/reconnect/request", { method: "POST", body: JSON.stringify({ device_name }), headers: { "X-POS-Device": token } }),
  reconnectClaim: <T>(token: string) => call<{ status: "none" | "waiting" | "approved"; token?: string; bundle?: T }>("/api/pos-device/reconnect/claim", { method: "POST", body: "{}", headers: { "X-POS-Device": token } }, 60_000),
  reconnectRequests: (token: string) => call<{ data: ReconnectRequest[] }>("/api/pos-device/reconnect/requests", { method: "GET", headers: { "X-POS-Device": token } }),
  reconnectApprove: (token: string, terminal_id: number, pin: string) => call<{ ok: boolean; terminal: string }>("/api/pos-device/reconnect/approve", { method: "POST", body: JSON.stringify({ terminal_id, pin }), headers: { "X-POS-Device": token } }),
  sales: <T>(token: string, from: string, to: string) => call<{ sales: T[] }>(`/api/pos-device/sales?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { method: "GET", headers: { "X-POS-Device": token } }, 60_000),
  report: <T>(token: string, from: string, to: string) => call<{ sales: T[] }>(`/api/pos-device/report?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`, { method: "GET", headers: { "X-POS-Device": token } }, 60_000),
};

/** Online for real: `navigator.onLine` says the radio is up, the ping says
 *  the ERP answers (a hotel WiFi login page answers HTML, not our JSON). */
export async function erpReachable(): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
  try {
    const r = await deviceApi.ping();
    return r.ok === true;
  } catch {
    return false;
  }
}
