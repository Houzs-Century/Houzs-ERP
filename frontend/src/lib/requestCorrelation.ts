
import { absorbSessionPass } from "./authToken";
import { endIfRefused } from "./sessionHold";
import { countForTheScreen, isSideRequest } from "./sideRequests";

const SAFE_REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,63}$/;

const responseClientIds = new WeakMap<Response, string>();
const errorRequestIds = new WeakMap<object, string>();

export function normalizeRequestId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim();
  return SAFE_REQUEST_ID.test(normalized) ? normalized : undefined;
}

export function createRequestId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
}

export function requestIdFromError(error: unknown): string | undefined {
  if ((typeof error !== "object" && typeof error !== "function") || error === null) return undefined;
  let attached: unknown;
  try {
    attached = (error as { requestId?: unknown }).requestId;
  } catch {
  }
  return errorRequestIds.get(error) ?? normalizeRequestId(attached);
}

function isErrorLike(value: unknown): value is Error {
  if (value instanceof Error) return true;
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { name?: unknown; message?: unknown };
  return typeof candidate.name === "string" && typeof candidate.message === "string";
}

export function correlateError(error: unknown, requestId: unknown): Error {
  const correlated = isErrorLike(error) ? error : new Error(String(error));
  const id = normalizeRequestId(requestId) ?? requestIdFromError(correlated);
  if (!id) return correlated;

  errorRequestIds.set(correlated, id);
  try {
    (correlated as Error & { requestId?: string }).requestId = id;
  } catch {
  }
  return correlated;
}

const TMS_CALL = /\/api\/tms\//;
const OWN_REPORT = /\/api\/(client-errors|page-speed)$/;
type End = () => void;
let requestStarted: (() => End) | null = null;
const beforeTheMeter = new Set<{ end?: End }>();

/** The page-speed meter's way to learn when a request starts and ends. It loads after the app: what is out by then is handed to it. */
export function onRequestStarted(listener: () => End): void {
  requestStarted = listener;
  for (const request of beforeTheMeter) request.end = listener();
  beforeTheMeter.clear();
}

/** Counts something a screen waits for: a request, or the download of its code. Call the answer when it is over. */
export function countAsRequest(): End {
  if (isSideRequest()) return () => {};
  const answered = countForTheScreen();
  if (requestStarted) {
    const measured = requestStarted();
    return () => { answered(); measured(); };
  }
  const request: { end?: End } = {};
  beforeTheMeter.add(request);
  return () => { answered(); beforeTheMeter.delete(request); request.end?.(); };
}

/** Fetch one physical attempt. Call it again for a retry to mint a fresh id. A 401 from the TMS ends no session: `tmsClient` renews the pass first. */
export async function correlatedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const clientRequestId = createRequestId();
  const headers = new Headers(init.headers);
  headers.set("X-Request-Id", clientRequestId);
  const url = String(input instanceof Request ? input.url : input);
  const ended = OWN_REPORT.test(url) ? undefined : countAsRequest();
  try {
    const response = await fetch(input, { ...init, headers });
    responseClientIds.set(response, clientRequestId);
    absorbSessionPass(response);
    if (response.status === 401 && !TMS_CALL.test(url)) await endIfRefused(response, headers.get("Authorization"));
    return response;
  } catch (error) {
    throw correlateError(error, clientRequestId);
  } finally {
    ended?.();
  }
}

export function requestIdFromResponse(response: Response): string | undefined {
  return normalizeRequestId(response.headers.get("X-Request-Id"))
    ?? responseClientIds.get(response);
}

export function correlateResponseError(error: unknown, response: Response): Error {
  return correlateError(error, requestIdFromResponse(response));
}

/** Preserve response correlation for JSON/blob/text/decode failures after 2xx. */
export async function consumeCorrelated<T>(response: Response, consume: () => T | Promise<T>): Promise<T> {
  try {
    return await consume();
  } catch (error) {
    throw correlateResponseError(error, response);
  }
}
