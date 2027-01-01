import type { Env } from "../types";

const HUB_STATE_URL = "https://support.houzscentury.com/api/system-upgrade/state";
export const FRESH_MS = 15_000;
/** A save is not let in on an "open" the hub said longer ago than this. */
export const SAVE_ASKS_AFTER_MS = 90_000;
const HUB_LIMIT_MS = 1_500;
const SAVED_LIMIT_MS = 1_000;
const WARNING_MS = 90_000;
const ANNOUNCED_MS = 15 * 60_000;
const CONFIRMED_WITHIN_MS = 5 * 60_000;
const SAVE_SOON_AGAIN_MS = 60_000;
const LONGEST_OVERRIDE_MS = 24 * 60 * 60_000;
const CODE = /^[A-Z0-9]{2,12}(-TEST)?$/;

export type UpgradePhase = "open" | "soon" | "closed";

export interface PlannedTimes {
  startsAt: string;
  expectedEndAt: string | null;
}

export interface UpgradeWindow {
  changedAt: number;
  on: boolean;
  windowId: string | null;
  startsAt: number | null;
  serverClosesAt: number | null;
  expectedEndAt: string | null;
  note: string;
  testerHash: string | null;
  cancelled: PlannedTimes | null;
}

export interface KnownUpgrade {
  window: UpgradeWindow;
  confirmedAt: number;
}

export interface UpgradeStatus {
  phase: UpgradePhase;
  window: UpgradeWindow | null;
  forcedOpenUntil: string | null;
}

interface Memory {
  known: KnownUpgrade | null;
  saved: KnownUpgrade | null;
  checkedAt: number;
  acceptedAskedAt: number;
  asking: { since: number; answer: Promise<void> } | null;
}

export type KeepAlive = (work: Promise<unknown>) => void;

const memories = new Map<string, Memory>();
const logged = new Set<string>();

function logOnce(key: string, message: string): void {
  if (logged.has(key)) return;
  logged.add(key);
  console.error(`[system-upgrade] ${message}`);
}

export function upgradeCode(env: Env): string | null {
  const code = (env.SYSTEM_UPGRADE_CODE ?? "").trim();
  if (CODE.test(code)) return code;
  logOnce("code", "SYSTEM_UPGRADE_CODE is not set: the maintenance gate is off");
  return null;
}

export const upgradeStore = (code: string, rest: string): string => `system-upgrade/${code}/${rest}`;

const instant = (value: unknown): number | null => {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(at) ? at : null;
};
const words = (value: unknown): string => (typeof value === "string" ? value.slice(0, 500) : "");
const instantText = (value: unknown): string | null => (instant(value) === null ? null : String(value));

function readCancelled(raw: unknown): PlannedTimes | null {
  const r = raw as Record<string, unknown> | null | undefined;
  const startsAt = instantText(r?.startsAt);
  return startsAt === null ? null : { startsAt, expectedEndAt: instantText(r?.expectedEndAt) };
}

export function readWindow(raw: unknown): UpgradeWindow | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.changedAt !== "number" || !Number.isFinite(r.changedAt) || typeof r.on !== "boolean") return null;
  const startsAt = instant(r.startsAt);
  if (r.on && startsAt === null) return null;
  const note = typeof r.note === "string" ? r.note : (r.note as Record<string, unknown> | null | undefined)?.en;
  return {
    changedAt: r.changedAt,
    on: r.on,
    windowId: typeof r.windowId === "string" ? r.windowId : null,
    startsAt,
    serverClosesAt: startsAt === null ? null : Math.max(instant(r.serverClosesAt) ?? 0, startsAt + WARNING_MS),
    expectedEndAt: instantText(r.expectedEndAt),
    note: words(note),
    testerHash: typeof r.testerHash === "string" && /^[0-9a-f]{64}$/i.test(r.testerHash) ? r.testerHash.toLowerCase() : null,
    cancelled: r.on ? null : readCancelled(r.cancelled),
  };
}

const NEVER_CLOSED: UpgradeWindow = {
  changedAt: 0, on: false, windowId: null, startsAt: null, serverClosesAt: null, expectedEndAt: null, note: "", testerHash: null, cancelled: null,
};

const isAnnounced = ({ on, startsAt }: UpgradeWindow, now: number): boolean => on && startsAt !== null && now >= startsAt - ANNOUNCED_MS;

/** What signed-in staff are told days ahead. It never changes what the server accepts. */
export function noticeOf(window: UpgradeWindow | null, now: number): { planned: PlannedTimes | null; cancelled: PlannedTimes | null } {
  const planned = window?.on && window.startsAt !== null && !isAnnounced(window, now)
    ? { startsAt: new Date(window.startsAt).toISOString(), expectedEndAt: window.expectedEndAt }
    : null;
  const cancelled = window?.cancelled && Date.parse(window.cancelled.startsAt) > now ? window.cancelled : null;
  return { planned, cancelled };
}

export function phaseOf(known: KnownUpgrade, now: number): UpgradePhase {
  const { serverClosesAt } = known.window;
  if (serverClosesAt === null || !isAnnounced(known.window, now)) return "open";
  if (now < serverClosesAt) return "soon";
  if (serverClosesAt - known.confirmedAt > CONFIRMED_WITHIN_MS) {
    logOnce(`unconfirmed:${known.window.changedAt}`, "a planned closing was not confirmed by the hub in time: staying open");
    return "open";
  }
  return "closed";
}

async function askHub(code: string): Promise<UpgradeWindow | null> {
  try {
    const res = await fetch(HUB_STATE_URL, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(HUB_LIMIT_MS) });
    if (!res.ok) return null;
    const body = (await res.json()) as { v?: unknown; systems?: Record<string, unknown> } | null;
    if (body?.v !== 1 || typeof body.systems !== "object") return null;
    return code in body.systems ? readWindow(body.systems[code]) : NEVER_CLOSED;
  } catch {
    return null;
  }
}

const stateKey = (code: string): string => upgradeStore(code, "state.json");

function readKnown(raw: unknown): KnownUpgrade | null {
  const r = raw as { window?: Record<string, unknown>; confirmedAt?: unknown } | null;
  if (!r?.window || typeof r.confirmedAt !== "number") return null;
  const window = readWindow({
    ...r.window,
    startsAt: typeof r.window.startsAt === "number" ? new Date(r.window.startsAt).toISOString() : null,
    serverClosesAt: typeof r.window.serverClosesAt === "number" ? new Date(r.window.serverClosesAt).toISOString() : null,
  });
  return window && { window, confirmedAt: r.confirmedAt };
}

const isNewer = (a: KnownUpgrade, b: KnownUpgrade | null): boolean =>
  b === null || a.window.changedAt > b.window.changedAt || (a.window.changedAt === b.window.changedAt && a.confirmedAt > b.confirmedAt);

async function readSaved(env: Env, code: string): Promise<KnownUpgrade | null> {
  const object = await env.POD_BUCKET.get(stateKey(code));
  return object && readKnown(await object.json());
}

async function save(env: Env, code: string, known: KnownUpgrade): Promise<KnownUpgrade> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const object = await env.POD_BUCKET.get(stateKey(code));
    const stored = object && readKnown(await object.json());
    if (stored && !isNewer(known, stored)) return stored;
    const wrote: R2Object | null = await env.POD_BUCKET.put(stateKey(code), JSON.stringify(known), {
      onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: "*" },
    });
    if (wrote) return known;
  }
  throw new Error("another server kept changing the saved copy");
}

function worthSaving(known: KnownUpgrade, saved: KnownUpgrade | null): boolean {
  if (known.window.changedAt === 0) return false;
  if (!saved || known.window.changedAt !== saved.window.changedAt) return true;
  const closesAt = known.window.serverClosesAt;
  if (closesAt === null || !isAnnounced(known.window, known.confirmedAt) || saved.confirmedAt >= closesAt) return false;
  return known.confirmedAt >= closesAt || known.confirmedAt - saved.confirmedAt >= SAVE_SOON_AGAIN_MS;
}

async function learn(env: Env, code: string, memory: Memory, keepAlive: KeepAlive | null): Promise<void> {
  const askedAt = Date.now();
  const live = await askHub(code);
  if (live) {
    memory.checkedAt = Date.now();
    if (askedAt < memory.acceptedAskedAt) return;
    memory.acceptedAskedAt = askedAt;
    const known = { window: live, confirmedAt: askedAt };
    memory.known = known;
    if (!worthSaving(known, memory.saved)) return;
    const saving = save(env, code, known)
      .then((stored) => { memory.saved = stored; })
      .catch((e: unknown) => { console.error("[system-upgrade] the saved copy was not written", e instanceof Error ? e.message : e); });
    if (phaseOf(known, Date.now()) === "closed" || !keepAlive) await saving;
    else keepAlive(saving);
    return;
  }
  try {
    const saved = await readSaved(env, code);
    if (saved && isNewer(saved, memory.known)) memory.known = saved;
    if (!memory.known) logOnce("unknown", "the hub and the saved copy gave no state: open");
  } catch (e) {
    console.error("[system-upgrade] the hub and the saved copy could not be read", e instanceof Error ? e.message : e);
  }
  memory.checkedAt = Date.now();
}

function ask(env: Env, code: string, memory: Memory, keepAlive: KeepAlive | null): Promise<void> {
  const limit = HUB_LIMIT_MS + SAVED_LIMIT_MS;
  if (memory.asking && Date.now() - memory.asking.since < limit) return memory.asking.answer;
  const asking = { since: Date.now(), answer: Promise.resolve() };
  asking.answer = learn(env, code, memory, keepAlive).finally(() => {
    if (memory.asking === asking) memory.asking = null;
  });
  memory.asking = asking;
  keepAlive?.(asking.answer);
  return asking.answer;
}

const atMost = (work: Promise<void>, ms: number): Promise<void> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<void>((resolve) => {
    // eslint-disable-next-line houzs/no-imperative-timers -- the longest a request waits for the hub, cleared as soon as it answers
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([work, limit]).finally(() => { clearTimeout(timer ?? null); });
};

export function forcedOpenUntil(env: Env, now: number): string | null {
  const raw = (env.SYSTEM_UPGRADE_FORCE_OPEN_UNTIL ?? "").trim();
  if (!raw) return null;
  const until = instant(raw);
  if (until === null || until - now > LONGEST_OVERRIDE_MS) {
    logOnce(`override:${raw}`, "SYSTEM_UPGRADE_FORCE_OPEN_UNTIL is not a time within the next 24 hours: ignored");
    return null;
  }
  return until > now ? new Date(until).toISOString() : null;
}

/** The state of this system. An "open" the hub said longer than `openGoodForMs` ago is asked again before it is used; null uses it whatever its age. */
export async function upgradeStatus(env: Env, code: string, keepAlive: KeepAlive | null, openGoodForMs: number | null): Promise<UpgradeStatus> {
  const until = forcedOpenUntil(env, Date.now());
  if (until !== null) return { phase: "open", window: null, forcedOpenUntil: until };
  let memory = memories.get(code);
  if (!memory) {
    memory = { known: null, saved: null, checkedAt: 0, acceptedAskedAt: 0, asking: null };
    memories.set(code, memory);
  }
  if (Date.now() - memory.checkedAt >= FRESH_MS) {
    const asking = ask(env, code, memory, keepAlive);
    const { known } = memory;
    const openNow = known !== null && !isAnnounced(known.window, Date.now())
      && (openGoodForMs === null || Date.now() - known.confirmedAt < openGoodForMs);
    if (!openNow || !keepAlive) await atMost(asking, HUB_LIMIT_MS + SAVED_LIMIT_MS);
  }
  const { known } = memory;
  return { phase: known ? phaseOf(known, Date.now()) : "open", window: known?.window ?? null, forcedOpenUntil: null };
}

/** True from the announced start, 90 seconds before the server refuses, so a job does not begin work that would run into the closing. */
export async function timersPaused(env: Env, keepAlive: KeepAlive | null): Promise<boolean> {
  const code = upgradeCode(env);
  if (!code) return false;
  const { phase, window } = await upgradeStatus(env, code, keepAlive, 0);
  return phase === "closed" || (phase === "soon" && window?.startsAt != null && Date.now() >= window.startsAt);
}
