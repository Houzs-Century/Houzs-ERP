import { api, humanHttpMessage } from "../api/client";
import { abortReason, combineAbortSignals } from "./abort";
import { companyHeader } from "./activeCompany";
import { readAuthPass, readAuthToken, SESSION_PASS_HEADER } from "./authToken";
import { reportAccessDenied, reportServerFailure, reportSlowRequest, reportTimedOutRequest } from "./errorReporter";
import { correlateError, correlatedFetch, requestIdFromError, requestIdFromResponse } from "./requestCorrelation";
import { NOTHING_SAVED, signedInAgain, writesPaused } from "./sessionHold";

const TMS_ROOT = "/api/tms";
const ORDINARY_ERP_CALL = "/api/companies?for=tms";
const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 45_000;
const QUESTION_TIMEOUT_MS = 120_000;
const SLOW_MS = 800;

const CODES_WHERE_A_WRITE_MAY_HAVE_GONE_THROUGH: ReadonlySet<string> = new Set(["erp_unavailable", "server_error"]);

const SESSION_EXPIRED = "Your session has expired. Please sign in again.";
const NOT_RENEWED = "We could not renew your sign-in, so nothing was sent. Please check your connection and try again.";
const READ_LOST = "Network error. Please check your connection and try again.";
const WRITE_LOST = "We could not confirm whether it saved. Please refresh and check before trying again.";
const KEYED_WRITE_LOST = "We could not confirm whether it saved. Press the same button again: it will not be done twice.";

interface TmsErrorDetails {
  status: number | null;
  code: string | null;
  transient: boolean;
}

/**
 * A `/api/tms/*` call that did not succeed. `message` is plain words for staff, so `writeFailed` can show it.
 * `status` is null when no answer arrived. `code` is the TMS's own `error` code, null when the answer was not the TMS's.
 * `answer` is the whole body of the TMS's refusal, for a screen that reads more than the message.
 * `transient` means nobody knows whether a write went through; `failedWriteTail` reads it.
 */
export class TmsError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  readonly transient: boolean;
  answer: unknown = null;

  constructor(message: string, { status, code, transient }: TmsErrorDetails) {
    super(message);
    this.name = "TmsError";
    this.status = status;
    this.code = code;
    this.transient = transient;
  }
}

interface TmsRequest {
  method: "GET" | "POST" | "PUT";
  savesNothing: boolean;
  timeoutMs: number;
  path: string;
  body: string | null;
  idempotencyKey: string | null;
  signal: AbortSignal | null;
}

interface Caller {
  token: string;
  company: Record<string, string>;
}

function currentCaller(): Caller {
  return { token: readAuthToken(), company: companyHeader() };
}

function deadline(ms: number): AbortSignal | null {
  try {
    return AbortSignal.timeout(ms);
  } catch {
    return null;
  }
}

function throwIfCancelled(signal: AbortSignal | null): void {
  if (signal?.aborted) throw abortReason(signal);
}

function lostAnswer(request: TmsRequest, status: number | null): TmsError {
  const written = request.idempotencyKey === null ? WRITE_LOST : KEYED_WRITE_LOST;
  return new TmsError(request.savesNothing ? READ_LOST : written, { status, code: null, transient: true });
}

async function send(request: TmsRequest, caller: Caller): Promise<Response> {
  const { method, path, body, idempotencyKey, signal, timeoutMs } = request;
  const pass = readAuthPass();
  const startedAt = performance.now();
  try {
    const response = await correlatedFetch(`${api.baseUrl}${TMS_ROOT}${path}`, {
      method,
      body,
      signal: combineAbortSignals(signal, deadline(timeoutMs)),
      headers: {
        Authorization: `Bearer ${caller.token}`,
        ...(pass === "" ? {} : { [SESSION_PASS_HEADER]: pass }),
        ...caller.company,
        ...(body === null ? {} : { "Content-Type": "application/json" }),
        ...(idempotencyKey === null ? {} : { "Idempotency-Key": idempotencyKey }),
      },
    });
    const ms = Math.round(performance.now() - startedAt);
    if (ms >= SLOW_MS) reportSlowRequest(method, `${TMS_ROOT}${path}`, ms);
    return response;
  } catch (error) {
    throwIfCancelled(signal);
    if (error instanceof DOMException) reportTimedOutRequest(method, `${TMS_ROOT}${path}`);
    throw correlateError(lostAnswer(request, null), requestIdFromError(error));
  }
}

let renewal: Promise<void> | null = null;

async function callErpOnce(): Promise<void> {
  const token = readAuthToken();
  try {
    await api.get(ORDINARY_ERP_CALL, { signal: deadline(READ_TIMEOUT_MS) ?? new AbortController().signal });
  } catch (error) {
    if (readAuthToken() !== token) return;
    const status = (error as { status?: unknown } | null)?.status;
    const answered = typeof status === "number" && error instanceof Error;
    throw new TmsError(answered ? error.message : NOT_RENEWED, { status: answered ? status : null, code: null, transient: false });
  }
}

function renewPass(): Promise<void> {
  renewal ??= callErpOnce().finally(() => {
    renewal = null;
  });
  return renewal;
}

async function sendWithFreshPass(request: TmsRequest, caller: Caller): Promise<Response> {
  const first = await send(request, caller);
  if (first.status !== 401) return first;
  await renewPass();
  throwIfCancelled(request.signal);
  const now = currentCaller();
  if (now.token === caller.token) return send(request, caller);
  return request.savesNothing && now.token !== "" ? send(request, now) : first;
}

function refusalIn(body: string): { code: string; message: string; answer: unknown } | null {
  try {
    const answer = JSON.parse(body) as { error?: unknown; message?: unknown };
    const { error, message } = answer;
    return typeof error === "string" && typeof message === "string" && message.trim() !== "" ? { code: error, message, answer } : null;
  } catch {
    return null;
  }
}

async function failure(request: TmsRequest, response: Response): Promise<TmsError> {
  const { status } = response;
  const path = `${TMS_ROOT}${request.path}`;
  if (status >= 500) reportServerFailure(request.method, path, status);
  if (status === 403) reportAccessDenied(request.method, path);
  const body = await response.text().catch(() => "");
  throwIfCancelled(request.signal);
  const refusal = refusalIn(body);
  if (refusal) {
    const transient = !request.savesNothing && CODES_WHERE_A_WRITE_MAY_HAVE_GONE_THROUGH.has(refusal.code);
    const refused = new TmsError(refusal.message, { status, code: refusal.code, transient });
    refused.answer = refusal.answer;
    return refused;
  }
  if (status >= 500 && !request.savesNothing) return lostAnswer(request, status);
  return new TmsError(humanHttpMessage(status, body), { status, code: null, transient: false });
}

async function call<T>(request: TmsRequest): Promise<T> {
  if (request.savesNothing) await signedInAgain();
  else if (writesPaused()) throw new TmsError(NOTHING_SAVED, { status: 401, code: null, transient: false });
  const caller = currentCaller();
  if (caller.token === "") throw new TmsError(SESSION_EXPIRED, { status: 401, code: null, transient: false });
  const response = await sendWithFreshPass(request, caller);
  if (!response.ok) throw correlateError(await failure(request, response), requestIdFromResponse(response));
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch {
    throwIfCancelled(request.signal);
    throw correlateError(lostAnswer(request, response.status), requestIdFromResponse(response));
  }
}

/**
 * The one way ERP screens, desktop and phone, call the TMS. Paths start after `/api/tms`, for example `/parcels?page=2`.
 * Every failure is a `TmsError`, except a call its own `signal` cancelled. A 401 renews the session pass through the ERP
 * and sends the call once more: the TMS checks the pass before it does anything, so a write cannot run twice this way.
 * Nothing else is sent again, and no TMS answer signs anyone out. When the ERP says the session has ended, a read waits for
 * the sign-in and is then sent, and so does an `ask`; a write is never sent by itself afterwards.
 * `post` needs the `Idempotency-Key` for `/parcels`, one per form from `useIdempotencyKey`; pass null where the TMS takes none.
 * `ask` is a POST that saves nothing, such as a fee estimate: it may take long, and a lost answer reads as a failed load.
 */
export const tms = {
  get: <T>(path: string, options: { signal: AbortSignal | null }): Promise<T> =>
    call<T>({ method: "GET", savesNothing: true, timeoutMs: READ_TIMEOUT_MS, path, body: null, idempotencyKey: null, signal: options.signal }),
  ask: <T>(path: string, body: unknown): Promise<T> =>
    call<T>({ method: "POST", savesNothing: true, timeoutMs: QUESTION_TIMEOUT_MS, path, body: JSON.stringify(body), idempotencyKey: null, signal: null }),
  post: <T>(path: string, body: unknown, options: { idempotencyKey: string | null }): Promise<T> =>
    call<T>({ method: "POST", savesNothing: false, timeoutMs: WRITE_TIMEOUT_MS, path, body: JSON.stringify(body), idempotencyKey: options.idempotencyKey, signal: null }),
  put: <T>(path: string, body: unknown): Promise<T> =>
    call<T>({ method: "PUT", savesNothing: false, timeoutMs: WRITE_TIMEOUT_MS, path, body: JSON.stringify(body), idempotencyKey: null, signal: null }),
};
