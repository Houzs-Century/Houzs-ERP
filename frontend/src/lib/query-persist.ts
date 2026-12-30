
import type { QueryClient } from "@tanstack/react-query";
import { authSessionFingerprint, subscribeAuthTokenChange } from "./authToken";
import { pageKeepsRows, requestsHeld } from "./sessionHold";
import {
  getActiveCompanyId,
  hasStoredCompanySelection,
  subscribeActiveCompany,
} from "./activeCompany";
import { BUILD_ID } from "./buildId";
import { todayMyt } from "../vendor/scm/lib/dates";

const NS_PREFIX = "houzs-rq-snapshot:";
const MAX_AGE_MS = 3 * 24 * 60 * 60_000;
const SAVED_COPY_AT = 1;
type Stamp = { build: string; at: number };
type Snapshot = Record<string, Stamp & { data: unknown }>;
let painted: { qc: QueryClient; stamps: Map<string, Stamp> } | undefined;
const MAX_BYTES = 1_500_000;
const DEBOUNCE_MS = 1200;
const IDLE_TIMEOUT_MS = 5000;

function activeCompany(): string {
  return String(getActiveCompanyId() ?? 0);
}

function companyBucketIsTrustworthy(): boolean {
  if (getActiveCompanyId() !== null) return true;
  return !hasStoredCompanySelection();
}
function sessionFp(): string {
  return authSessionFingerprint();
}

function sessionPrefix(): string {
  return `${NS_PREFIX}v2:${sessionFp()}:`;
}

function snapKey(): string {
  return `${sessionPrefix()}${activeCompany()}`;
}

/** Drop every snapshot this module owns, across all sessions/companies. */
export function clearQuerySnapshots(): void {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(NS_PREFIX)) localStorage.removeItem(k);
    }
  } catch {
  }
}

const LIST_ENTITIES = new Set([
  "mfg-sales-orders",
  "mfg-purchase-orders",
  "mfg-delivery-orders",
  "sales-invoices",
  "grns",
]);
/* The V2 list screens read through these, keyed [entity, page, pageSize, …]
   with a numeric page, so the LIST_ENTITIES test below never matched them and
   no list was painted from a snapshot (HC-0002, 2026-10-22). Only the first
   page is kept: it is what a cold open shows, and a snapshot that grew past
   MAX_BYTES would be skipped whole. */
const PAGED_LIST_ENTITIES = new Set([
  "mfg-sales-orders-paged",
  "mfg-purchase-orders-paged",
  "mfg-delivery-orders-paged",
  "sales-invoices-paged",
  "grns-paged",
]);
const SUBRESOURCE = new Set([
  "debtors",
  "deliverable-so-lines",
  "outstanding-po-items",
  "outstanding-so-items",
  "payments",
  "detail",
]);

const CALENDAR_ENTITY = "mobile-calendar";
const PHONE_ORDERS_ENTITY = "mobile-so-list-paged";
const isPhoneOrders = (key: readonly unknown[]) => key[0] === PHONE_ORDERS_ENTITY;
type Pages = { pages: unknown[]; pageParams: unknown[] };
const firstPage = ({ pages, pageParams }: Pages): Pages => ({ pages: pages.slice(0, 1), pageParams: pageParams.slice(0, 1) });

/** True while a list on screen is still the copy of the last visit. */
export function isSavedCopy(updatedAt: number): boolean {
  return updatedAt === SAVED_COPY_AT;
}
function isOpeningMonth(key: readonly unknown[]): boolean {
  return key.length === 3 && key[1] === `${todayMyt().slice(0, 7)}-01`;
}

function isListKey(key: readonly unknown[]): boolean {
  if (key.length < 2) return false;
  const entity = key[0];
  const second = key[1];
  if (entity === CALENDAR_ENTITY) return isOpeningMonth(key);
  if (isPhoneOrders(key)) return key[2] === "all" && key[3] === "";
  if (typeof entity === "string" && PAGED_LIST_ENTITIES.has(entity)) {
    return second === 0 && !key.some((seg) => typeof seg === "string" && SUBRESOURCE.has(seg));
  }
  if (typeof entity !== "string" || !LIST_ENTITIES.has(entity)) return false;
  if (typeof second !== "string") return false;
  if (key.some((seg) => typeof seg === "string" && SUBRESOURCE.has(seg))) return false;
  return true;
}

function save(qc: QueryClient, company: string, session: string): void {
  if (requestsHeld() || !session || sessionFp() !== session || activeCompany() !== company) return;
  try {
    const out: Snapshot = {};
    const fresh: Stamp = { build: BUILD_ID, at: Date.now() };
    let calendar: string | undefined;
    let phoneOrders: { name: string; at: number } | undefined;
    for (const q of qc.getQueryCache().getAll()) {
      if (q.state.status !== "success" || q.state.data == null) continue;
      if (!isListKey(q.queryKey as readonly unknown[])) continue;
      const name = JSON.stringify(q.queryKey);
      const at = q.state.dataUpdatedAt;
      const stamp = (isSavedCopy(at) && painted?.qc === qc && painted.stamps.get(name)) || fresh;
      let data = q.state.data;
      if (isPhoneOrders(q.queryKey)) {
        if (phoneOrders && phoneOrders.at > at) continue;
        if (phoneOrders) delete out[phoneOrders.name];
        phoneOrders = { name, at };
        data = firstPage(data as Pages);
      }
      out[name] = { ...stamp, data };
      if (q.queryKey[0] === CALENDAR_ENTITY) calendar = name;
    }
    let json = JSON.stringify(out);
    if (json.length > MAX_BYTES && calendar) {
      delete out[calendar];
      json = JSON.stringify(out);
    }
    if (json.length > MAX_BYTES) return;
    localStorage.setItem(`${NS_PREFIX}v2:${session}:${company}`, json);
  } catch {
  }
}

function hydrate(qc: QueryClient): void {
  painted = undefined;
  if (!sessionFp()) {
    clearQuerySnapshots();
    return;
  }
  try {
    const keep = sessionPrefix();
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith(NS_PREFIX) && !k.startsWith(keep)) localStorage.removeItem(k);
    }
    const raw = localStorage.getItem(snapKey());
    if (!raw) return;
    const stamps = new Map<string, Stamp>();
    painted = { qc, stamps };
    for (const [keyStr, { build, at, data }] of Object.entries(JSON.parse(raw) as Snapshot)) {
      if (!(Date.now() - at < MAX_AGE_MS)) continue;
      let key: unknown[];
      try {
        key = JSON.parse(keyStr) as unknown[];
      } catch {
        continue;
      }
      if (!Array.isArray(key) || !isListKey(key)) continue;
      if (build !== BUILD_ID && key[0] !== CALENDAR_ENTITY && !isPhoneOrders(key)) continue;
      stamps.set(keyStr, { build, at });
      qc.setQueryData(key, data, { updatedAt: SAVED_COPY_AT });
    }
  } catch {
  }
}

/**
 * A page broke while it still showed a copy an earlier release saved: the copy may not fit the new code. Throws the
 * copy away and answers true, so the page can be opened again without it.
 */
export function dropCopyOfEarlierRelease(): boolean {
  const stamps = painted?.stamps;
  const isEarlier = (key: readonly unknown[]) => (stamps?.get(JSON.stringify(key))?.build ?? BUILD_ID) !== BUILD_ID;
  if (!painted?.qc.getQueryCache().getAll().some((q) => isSavedCopy(q.state.dataUpdatedAt) && isEarlier(q.queryKey))) return false;
  painted.qc.removeQueries({ predicate: (q) => isSavedCopy(q.state.dataUpdatedAt) });
  painted = undefined;
  clearQuerySnapshots();
  return true;
}

let disposeInstalledPersist: (() => void) | undefined;

/** Wire persistence: hydrate now (before first render) + save on cache changes. */
export function installQueryPersist(qc: QueryClient): () => void {
  disposeInstalledPersist?.();
  if (typeof window === "undefined" || !("localStorage" in window)) return () => {};
  let hydrated = false;
  if (companyBucketIsTrustworthy()) {
    hydrate(qc);
    hydrated = true;
  }
  let installedCompany = activeCompany();
  let installedSession = sessionFp();
  let awaitingCompany = getActiveCompanyId() === null;
  let disposed = false;
  let timer: number | undefined;
  let idleHandle: number | undefined;
  let idleFallback: number | undefined;
  const runSave = () => {
    idleHandle = undefined;
    idleFallback = undefined;
    save(qc, installedCompany, installedSession);
  };
  const scheduleIdleSave = () => {
    if (typeof window.requestIdleCallback === "function") {
      idleHandle = window.requestIdleCallback(runSave, { timeout: IDLE_TIMEOUT_MS });
    } else {
      idleFallback = window.setTimeout(runSave, 0);
    }
  };
  const schedule = () => {
    if (disposed) return;
    if (timer !== undefined || idleHandle !== undefined || idleFallback !== undefined) return;
    timer = window.setTimeout(() => {
      timer = undefined;
      scheduleIdleSave();
    }, DEBOUNCE_MS);
  };
  const unsubscribeCache = qc.getQueryCache().subscribe(schedule);
  const flush = () => {
    if (timer !== undefined) window.clearTimeout(timer);
    if (idleHandle !== undefined && typeof window.cancelIdleCallback === "function") {
      window.cancelIdleCallback(idleHandle);
    }
    if (idleFallback !== undefined) window.clearTimeout(idleFallback);
    timer = undefined;
    idleHandle = undefined;
    idleFallback = undefined;
    save(qc, installedCompany, installedSession);
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") flush();
  };
  window.addEventListener("pagehide", flush);
  window.addEventListener("visibilitychange", onVisibilityChange);

  const unsubscribeAuth = subscribeAuthTokenChange((_token, source) => {
    cancelPending();
    if (!pageKeepsRows(source === "storage")) {
      qc.removeQueries({
        predicate: (query) => isListKey(query.queryKey as readonly unknown[]),
      });
    }
    installedSession = sessionFp();
    installedCompany = activeCompany();
    awaitingCompany = getActiveCompanyId() === null;
    hydrated = hydrated && !awaitingCompany;
    if (!installedSession) clearQuerySnapshots();
  });

  const unsubscribeCompany = subscribeActiveCompany(() => {
    if (!awaitingCompany) return;
    if (getActiveCompanyId() === null) return;
    awaitingCompany = false;
    cancelPending();
    installedCompany = activeCompany();
    if (!hydrated) {
      hydrate(qc);
      hydrated = true;
    }
  });

  function cancelPending(): void {
    if (timer !== undefined) window.clearTimeout(timer);
    if (idleHandle !== undefined && typeof window.cancelIdleCallback === "function") {
      window.cancelIdleCallback(idleHandle);
    }
    if (idleFallback !== undefined) window.clearTimeout(idleFallback);
    timer = undefined;
    idleHandle = undefined;
    idleFallback = undefined;
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelPending();
    unsubscribeCache();
    unsubscribeAuth();
    unsubscribeCompany();
    window.removeEventListener("pagehide", flush);
    window.removeEventListener("visibilitychange", onVisibilityChange);
    if (disposeInstalledPersist === dispose) disposeInstalledPersist = undefined;
  };
  disposeInstalledPersist = dispose;
  return dispose;
}
