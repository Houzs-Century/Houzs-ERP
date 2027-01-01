import { correlatedFetch, lastSaveAt, saveOnTheWay, sentByThePage, UPGRADE_HEADER, whenRefused } from "../../lib/requestCorrelation";

const baseUrl = (import.meta.env.VITE_API_URL as string) || (import.meta.env.PROD ? "" : "https://autocount-sync-api.houzs-erp.workers.dev");
const ASK_LIMIT_MS = 10_000;
const ASK_EVERY_MS = 30_000;
const ASK_SOONER_MS = 10_000;
const SERVERS_AGREE_AFTER_MS = 20_000;
const SAVE_CHAIN_MS = 3_000;
const REOPENED_SHOWN_MS = 30_000;

export type PlannedTimes = { startsAt: number; endsAt: number | null };

export type UpgradeAnswer = {
  state: "open" | "soon" | "closed";
  changedAt: number | null;
  startsAt: number | null;
  serverClosesAt: number | null;
  expectedEndAt: number | null;
  note: string;
  planned: PlannedTimes | null;
  cancelled: PlannedTimes | null;
  tester: boolean;
  askedAt: number;
  clockAhead: number;
};

export type UpgradeScreen = "none" | "soon" | "covered" | "testing" | "reopened";

const at = (value: unknown): number | null => {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isNaN(ms) ? null : ms;
};

const times = (value: unknown): PlannedTimes | null => {
  const said = (value ?? {}) as { startsAt?: unknown; expectedEndAt?: unknown };
  const startsAt = at(said.startsAt);
  return startsAt === null ? null : { startsAt, endsAt: at(said.expectedEndAt) };
};

/** Reads the server's own status address; anything it does not understand is an error, so the last answer stays. */
export async function askUpgrade(): Promise<UpgradeAnswer> {
  const askedAt = Date.now();
  const response = await correlatedFetch(`${baseUrl}/api/system-upgrade`, { cache: "no-store", signal: AbortSignal.timeout(ASK_LIMIT_MS) });
  const raw = (await response.json()) as Record<string, unknown>;
  const { state, changedAt, note } = raw;
  if (!response.ok || (state !== "open" && state !== "soon" && state !== "closed")) throw new Error("No maintenance status");
  const said = (note ?? {}) as { en?: unknown };
  const serverNow = at(raw.now);
  return {
    state,
    changedAt: typeof changedAt === "number" ? changedAt : null,
    startsAt: at(raw.startsAt),
    serverClosesAt: at(raw.serverClosesAt),
    expectedEndAt: at(raw.expectedEndAt),
    note: typeof said.en === "string" ? said.en : "",
    planned: times(raw.planned),
    cancelled: times(raw.cancelled),
    tester: raw.tester === true,
    askedAt,
    clockAhead: serverNow === null ? 0 : serverNow - askedAt,
  };
}

let refusedAt: number | null = null;
let closedAs: number | null = null;
let covered = false;
let saveRefused = false;
let reopenedAt: number | null = null;
let askNow: () => void = () => {};
let opening: { promise: Promise<void>; open: () => void } | null = null;

function newerThanRefusal(answer: UpgradeAnswer): boolean {
  if (refusedAt === null || answer.state === "closed") return true;
  if (closedAs !== null && answer.changedAt !== null && answer.changedAt > closedAs) return true;
  return answer.askedAt - refusedAt >= SERVERS_AGREE_AFTER_MS;
}

const stillSaving = () => saveOnTheWay() || performance.now() - lastSaveAt() < SAVE_CHAIN_MS;

function blocked(answer: UpgradeAnswer | undefined, now: number): boolean {
  if (!answer) return refusedAt !== null;
  if (answer.tester) return false;
  if (!newerThanRefusal(answer)) return true;
  if (answer.state !== "soon") return answer.state === "closed";
  const serverNow = now + answer.clockAhead;
  if (answer.startsAt === null || serverNow < answer.startsAt) return false;
  return covered || !stillSaving() || serverNow >= (answer.serverClosesAt ?? answer.startsAt);
}

/** What the person sees now. Once covered it stays covered until an answer says open. */
export function upgradeScreen(answer: UpgradeAnswer | undefined, now: number): UpgradeScreen {
  if (answer?.state === "closed") closedAs = answer.changedAt;
  if (blocked(answer, now)) {
    covered = true;
    return "covered";
  }
  if (covered) {
    covered = false;
    saveRefused = false;
    reopenedAt = answer?.tester ? null : now;
  }
  refusedAt = null;
  opening?.open();
  opening = null;
  if (answer?.tester && answer.state !== "open") return "testing";
  if (answer?.state === "soon") return "soon";
  return reopenedAt !== null && now - reopenedAt < REOPENED_SHOWN_MS ? "reopened" : "none";
}

/** A press of this person was refused by this closing. */
export const pressRefused = (): boolean => saveRefused;

export const nextAskIn = (answer: UpgradeAnswer | undefined): number =>
  refusedAt !== null && answer?.state !== "closed" ? ASK_SOONER_MS : ASK_EVERY_MS;

/** The screen only needs a clock while something is announced, covered or just reopened. */
export const needsClock = (screen: UpgradeScreen): boolean => screen !== "none";

function whenOpen(): Promise<void> {
  if (!opening) {
    let open = () => {};
    const promise = new Promise<void>((go) => { open = go; });
    opening = { promise, open };
  }
  return opening.promise;
}

function pressedJustNow(): boolean {
  const { userActivation } = navigator as { userActivation?: UserActivation };
  return userActivation?.isActive ?? true;
}

async function afterRefusal(refused: Response, input: RequestInfo | URL, init: RequestInit): Promise<Response> {
  refusedAt = Date.now();
  askNow();
  const method = init.method ?? (input instanceof Request ? input.method : "GET");
  if (!/^(GET|HEAD)$/i.test(method)) {
    if (!sentByThePage(input) && pressedJustNow()) saveRefused = true;
    return refused;
  }
  await whenOpen();
  const response = await correlatedFetch(input, { ...init, signal: null });
  const headers = new Headers(response.headers);
  headers.set(UPGRADE_HEADER, "reopened");
  const { status, statusText } = response;
  return new Response(status === 204 || status === 304 ? null : response.body, { status, statusText, headers });
}

export function startUpgradeState(ask: () => void): void {
  askNow = ask;
  whenRefused(afterRefusal);
}

/** For tests: forget everything. */
export function resetUpgradeState(): void {
  refusedAt = closedAs = reopenedAt = null;
  covered = saveRefused = false;
  opening = null;
}

const setCookie = (value: string, rest: string) => {
  const secure = window.location.protocol === "https:" ? "; Secure" : "";
  // eslint-disable-next-line unicorn/no-document-cookie -- a session cookie the server reads; cookieStore is missing in Safari
  document.cookie = `hz_tester=${encodeURIComponent(value)}; path=/; SameSite=Lax${secure}${rest}`;
};
export const keepTesterCode = (code: string): void => { setCookie(code, ""); };
export const dropTesterCode = (): void => { setCookie("", "; Max-Age=0"); };
