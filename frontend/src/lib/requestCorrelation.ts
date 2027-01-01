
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

const OWN_REPORT = /\/api\/(client-errors|page-speed)$/;
const NOBODY_WAITS_FOR = /\/api\/(client-errors|page-speed|presence\/heartbeat|scm\/trips\/[^/]+\/location)$/;
/** True for a request the page sends by itself, such as the sign that someone is online. */
export const sentByThePage = (input: RequestInfo | URL): boolean =>
  NOBODY_WAITS_FOR.test(new URL(input instanceof Request ? input.url : input, window.location.href).pathname);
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

const RELEASE_WAITS_MS = [400, 1500];

const canSendAgain = (input: RequestInfo | URL, init: RequestInit): boolean =>
  !(input instanceof Request) && !(init.body instanceof ReadableStream);

async function neverReachedOurServer(response: Response): Promise<boolean> {
  if (response.status !== 404 || !/text\/html/i.test(response.headers.get("content-type") ?? "")) return false;
  return /Deployment Not Found/i.test(await response.clone().text().catch(() => ""));
}

/** For about a minute after a release Cloudflare answers some requests "Deployment Not Found" (Hookka 292aa8cd4). No program saw them, so a save is safe to send again too. */
export async function fetchPastRelease(ask: () => Promise<Response>, mayRepeat = true): Promise<Response> {
  for (const wait of mayRepeat ? RELEASE_WAITS_MS : []) {
    const response = await ask();
    if (!(await neverReachedOurServer(response))) return response;
    // eslint-disable-next-line houzs/no-imperative-timers -- one short wait inside a request, no component to clean up
    await new Promise((go) => setTimeout(go, wait));
  }
  return ask();
}

const ASKED_BY_THE_NEXT_PAGE_MS = 1_000;
const AFTER_A_SAVE_MS = 10_000;
const onTheWay = new Set<{ since: number; isSave: boolean }>();
let lastSaveEndedAt = -Infinity;

/** When the last save answered, in performance.now() time. */
export function lastSaveAt(): number {
  return lastSaveEndedAt;
}

/** True while a save has not answered yet. */
export function saveOnTheWay(): boolean {
  return [...onTheWay].some(({ isSave }) => isSave);
}

/** True while a save is on its way or just answered, or an answer is still awaited that the page just left asked for. */
export function stillTalkingToServer(now: number): boolean {
  if (now - lastSaveEndedAt < AFTER_A_SAVE_MS) return true;
  return [...onTheWay].some(({ since, isSave }) => isSave || now - since > ASKED_BY_THE_NEXT_PAGE_MS);
}

function sendOff(input: RequestInfo | URL, init: RequestInit): () => void {
  const method = init.method ?? (input instanceof Request ? input.method : "GET");
  const request = { since: performance.now(), isSave: !/^(GET|HEAD)$/i.test(method) };
  onTheWay.add(request);
  return () => {
    onTheWay.delete(request);
    if (request.isSave) lastSaveEndedAt = performance.now();
  };
}

export const UPGRADE_HEADER = "X-System-Upgrade";
type Refused = (refused: Response, input: RequestInfo | URL, init: RequestInit) => Promise<Response>;
let onRefused: Refused | null = null;

/** The maintenance screen loads after the app and takes over what the server refused while it is closed. */
export function whenRefused(handler: Refused | null): void {
  onRefused = handler;
}

/** Refused by the maintenance gate, or asked again after it: neither a fault nor a slow answer. */
export const aroundUpgrade = (response: Response): boolean => response.headers.has(UPGRADE_HEADER);

/** Fetch one physical attempt. Call it again for a retry to mint a fresh id. */
export async function correlatedFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const response = await fetchOnce(input, init);
  return onRefused && aroundUpgrade(response) ? onRefused(response, input, init) : response;
}

function testerCodeForOtherHost(address: string): string | null {
  const kept = /(?:^|;\s*)hz_tester=([^;]+)/.exec(document.cookie)?.[1];
  return kept && new URL(address, window.location.href).origin !== window.location.origin ? decodeURIComponent(kept) : null;
}

async function fetchOnce(input: RequestInfo | URL, init: RequestInit): Promise<Response> {
  const clientRequestId = createRequestId();
  const headers = new Headers(init.headers);
  headers.set("X-Request-Id", clientRequestId);
  const address = String(input instanceof Request ? input.url : input);
  const tester = testerCodeForOtherHost(address);
  if (tester) headers.set("X-Tester-Pass", tester);
  const ended = OWN_REPORT.test(address) ? undefined : countAsRequest();
  const arrived = NOBODY_WAITS_FOR.test(address) ? undefined : sendOff(input, init);
  try {
    const response = await fetchPastRelease(() => fetch(input, { ...init, headers }), canSendAgain(input, init));
    responseClientIds.set(response, clientRequestId);
    absorbSessionPass(response);
    if (response.status === 401) await endIfRefused(response, headers.get("Authorization"));
    return response;
  } catch (error) {
    throw correlateError(error, clientRequestId);
  } finally {
    ended?.();
    arrived?.();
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
