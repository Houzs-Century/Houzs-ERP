import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUTH_TOKEN_KEY, clearAuthToken, writeAuthToken } from "./authToken";
import {
  ACTIVE_COMPANY_BY_USER_KEY,
  adoptActiveCompanyForUser,
  getActiveCompanyId,
  releaseActiveCompanyBinding,
  setActiveCompanyId,
} from "./activeCompany";
import { dropCopyOfEarlierRelease, installQueryPersist, isSavedCopy } from "./query-persist";
import { todayMyt } from "../vendor/scm/lib/dates";
import { holdRequests, releaseRequests, setPageOpen } from "./sessionHold";

const originalRequestIdle = Object.getOwnPropertyDescriptor(window, "requestIdleCallback");
const originalCancelIdle = Object.getOwnPropertyDescriptor(window, "cancelIdleCallback");
const originalVisibilityState = Object.getOwnPropertyDescriptor(document, "visibilityState");
let disposePersist: (() => void) | undefined;

function install(qc: QueryClient): void {
  disposePersist = installQueryPersist(qc);
}

function snapshotKeys(): string[] {
  return Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index))
    .filter((key): key is string => key?.startsWith("houzs-rq-snapshot:") === true);
}

afterEach(() => {
  releaseRequests();
  setPageOpen(false);
  disposePersist?.();
  disposePersist = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  releaseActiveCompanyBinding();
  if (originalRequestIdle) Object.defineProperty(window, "requestIdleCallback", originalRequestIdle);
  else delete (window as { requestIdleCallback?: Window["requestIdleCallback"] }).requestIdleCallback;
  if (originalCancelIdle) Object.defineProperty(window, "cancelIdleCallback", originalCancelIdle);
  else delete (window as { cancelIdleCallback?: Window["cancelIdleCallback"] }).cancelIdleCallback;
  if (originalVisibilityState) Object.defineProperty(document, "visibilityState", originalVisibilityState);
});

describe("the lists a page is showing when the session ends", () => {
  const list = ["mfg-sales-orders", "all"];

  it.each([
    ["stay while the same person signs in again", true, true],
    ["go when the token changes for any other reason", false, false],
  ])("%s", (_name, held, kept) => {
    writeAuthToken("first-session", true);
    const qc = new QueryClient();
    install(qc);
    qc.setQueryData(list, [{ id: "ZZTEST-SO" }]);
    if (held) holdRequests();
    clearAuthToken();
    writeAuthToken("second-session", true);
    releaseRequests();
    expect(qc.getQueryData(list) !== undefined).toBe(kept);
  });

  it("another tab signs in: the rows stay on the page, and are stored for nobody until it is the same person", () => {
    writeAuthToken("first-session", true);
    setActiveCompanyId(7);
    const qc = new QueryClient();
    install(qc);
    setPageOpen(true);
    qc.setQueryData(list, [{ id: "FIRST-USER-SO" }]);
    localStorage.setItem(AUTH_TOKEN_KEY, "second-session");
    window.dispatchEvent(new StorageEvent("storage", { key: AUTH_TOKEN_KEY, newValue: "second-session", storageArea: localStorage }));
    holdRequests();
    const stored = () => {
      window.dispatchEvent(new Event("pagehide"));
      return snapshotKeys().map((key) => localStorage.getItem(key) ?? "").join("");
    };

    expect(qc.getQueryData(list)).toBeTruthy();
    expect(stored()).not.toContain("FIRST-USER-SO");
    releaseRequests();
    expect(stored()).toContain("FIRST-USER-SO");
  });
});

describe("query snapshot scheduling", () => {
  it("defers the large stringify/write until the browser is idle", () => {
    vi.useFakeTimers();
    localStorage.setItem(AUTH_TOKEN_KEY, "session-token");
    setActiveCompanyId(7);
    const idleCallbacks: IdleRequestCallback[] = [];
    Object.defineProperty(window, "requestIdleCallback", {
      configurable: true,
      value: vi.fn((callback: IdleRequestCallback) => {
        idleCallbacks.push(callback);
        return idleCallbacks.length;
      }),
    });
    Object.defineProperty(window, "cancelIdleCallback", {
      configurable: true,
      value: vi.fn(),
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const qc = new QueryClient();
    install(qc);
    setItem.mockClear();

    qc.setQueryData(["mfg-sales-orders", "all"], [{ id: "SO-1" }]);
    vi.advanceTimersByTime(1_200);

    expect(idleCallbacks).toHaveLength(1);
    expect(setItem.mock.calls.some(([key]) => String(key).startsWith("houzs-rq-snapshot:"))).toBe(false);

    idleCallbacks[0]({ didTimeout: false, timeRemaining: () => 10 });
    expect(setItem.mock.calls.some(([key]) => String(key).startsWith("houzs-rq-snapshot:"))).toBe(true);
  });

  it.each(["pagehide", "visibilitychange"] as const)(
    "does not flush the old company cache into the new company on %s",
    (eventName) => {
      vi.useFakeTimers();
      localStorage.setItem(AUTH_TOKEN_KEY, "company-switch-session");
      setActiveCompanyId(7);
      const qc = new QueryClient();
      install(qc);
      qc.setQueryData(["mfg-sales-orders", "all"], [{ id: "OLD-COMPANY-SO" }]);

      setActiveCompanyId(8);
      if (eventName === "visibilitychange") {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
      }
      window.dispatchEvent(new Event(eventName));

      expect(snapshotKeys().some((key) => key.endsWith(":8"))).toBe(false);
      expect(
        snapshotKeys().some((key) =>
          localStorage.getItem(key)?.includes("OLD-COMPANY-SO"),
        ),
      ).toBe(false);
    },
  );

  it("binds a QueryClient installed signed out to an explicit SPA login", () => {
    vi.useFakeTimers();
    const idleCallbacks: IdleRequestCallback[] = [];
    Object.defineProperty(window, "requestIdleCallback", {
      configurable: true,
      value: vi.fn((callback: IdleRequestCallback) => {
        idleCallbacks.push(callback);
        return idleCallbacks.length;
      }),
    });
    Object.defineProperty(window, "cancelIdleCallback", {
      configurable: true,
      value: vi.fn(),
    });
    const qc = new QueryClient();
    install(qc);

    writeAuthToken("fresh-spa-session", true);
    qc.setQueryData(["mfg-sales-orders", "all"], [{ id: "NEW-SESSION-SO" }]);
    vi.advanceTimersByTime(1_200);
    expect(idleCallbacks).toHaveLength(1);
    idleCallbacks[0]({ didTimeout: false, timeRemaining: () => 10 });

    const key = snapshotKeys().find((candidate) => candidate.endsWith(":0"));
    expect(key).toBeTruthy();
    expect(localStorage.getItem(key!)).toContain("NEW-SESSION-SO");
  });

  it("reinstalling disposes the old cache and global listener wiring", () => {
    vi.useFakeTimers();
    localStorage.setItem(AUTH_TOKEN_KEY, "session-token");
    setActiveCompanyId(7);
    const removeEventListener = vi.spyOn(window, "removeEventListener");
    const oldClient = new QueryClient();
    const oldDispose = installQueryPersist(oldClient);
    const nextClient = new QueryClient();
    disposePersist = installQueryPersist(nextClient);

    expect(removeEventListener.mock.calls.some(([type]) => type === "pagehide")).toBe(true);
    expect(removeEventListener.mock.calls.some(([type]) => type === "visibilitychange")).toBe(true);

    oldClient.setQueryData(["mfg-sales-orders", "all"], [{ id: "OLD-WIRING-SO" }]);
    nextClient.setQueryData(["mfg-sales-orders", "all"], [{ id: "CURRENT-WIRING-SO" }]);
    window.dispatchEvent(new Event("pagehide"));

    const values = snapshotKeys().map((key) => localStorage.getItem(key) ?? "").join("\n");
    expect(values).toContain("CURRENT-WIRING-SO");
    expect(values).not.toContain("OLD-WIRING-SO");
    expect(() => oldDispose()).not.toThrow();
  });

  it("waits for the tenant instead of hydrating another company's snapshot", () => {
    vi.useFakeTimers();
    localStorage.setItem(AUTH_TOKEN_KEY, "cold-open-session");

    const seed = new QueryClient();
    const disposeSeed = installQueryPersist(seed);
    seed.setQueryData(["mfg-sales-orders", "all"], [{ id: "DEFAULT-COMPANY-SO" }]);
    window.dispatchEvent(new Event("pagehide"));
    disposeSeed();
    const defaultKey = snapshotKeys().find((key) => key.endsWith(":0"));
    expect(defaultKey).toBeTruthy();

    localStorage.setItem(ACTIVE_COMPANY_BY_USER_KEY, JSON.stringify({ u42: 7 }));
    sessionStorage.clear();
    releaseActiveCompanyBinding();

    const qc = new QueryClient();
    install(qc);
    expect(qc.getQueryData(["mfg-sales-orders", "all"])).toBeUndefined();

    adoptActiveCompanyForUser(42);
    expect(getActiveCompanyId()).toBe(7);
    expect(qc.getQueryData(["mfg-sales-orders", "all"])).toBeUndefined();
    qc.setQueryData(["mfg-sales-orders", "all"], [{ id: "COMPANY-7-SO" }]);
    window.dispatchEvent(new Event("pagehide"));

    const companyKey = snapshotKeys().find((key) => key.endsWith(":7"));
    expect(companyKey).toBeTruthy();
    expect(localStorage.getItem(companyKey!)).toContain("COMPANY-7-SO");
    expect(localStorage.getItem(companyKey!)).not.toContain("DEFAULT-COMPANY-SO");
  });

  it("drops old list rows when another tab replaces the remembered session", () => {
    vi.useFakeTimers();
    localStorage.setItem(AUTH_TOKEN_KEY, "first-session");
    setActiveCompanyId(7);
    const qc = new QueryClient();
    install(qc);
    qc.setQueryData(["mfg-sales-orders", "all"], [{ id: "FIRST-USER-SO" }]);
    expect(qc.getQueryData(["mfg-sales-orders", "all"])).toBeTruthy();

    localStorage.setItem(AUTH_TOKEN_KEY, "second-session");
    window.dispatchEvent(new StorageEvent("storage", {
      key: AUTH_TOKEN_KEY,
      oldValue: "first-session",
      newValue: "second-session",
      storageArea: localStorage,
    }));

    expect(qc.getQueryData(["mfg-sales-orders", "all"])).toBeUndefined();
    qc.setQueryData(["mfg-sales-orders", "all"], [{ id: "SECOND-USER-SO" }]);
    window.dispatchEvent(new Event("pagehide"));
    const values = snapshotKeys().map((key) => localStorage.getItem(key) ?? "").join("\n");
    expect(values).toContain("SECOND-USER-SO");
    expect(values).not.toContain("FIRST-USER-SO");
  });
});

describe("paged list snapshots (HC-0002)", () => {
  function flushNow(qc: QueryClient): Record<string, unknown> {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    window.dispatchEvent(new Event("visibilitychange"));
    const key = snapshotKeys()[0];
    return key ? (JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>) : {};
  }

  it("keeps the first page of a V2 list and leaves later pages out", () => {
    localStorage.setItem(AUTH_TOKEN_KEY, "paged-session");
    setActiveCompanyId(7);
    const qc = new QueryClient();
    install(qc);
    qc.setQueryData(["mfg-sales-orders-paged", 0, 50, "", "", ""], { salesOrders: [{ doc_no: "SO-P0" }] });
    qc.setQueryData(["mfg-sales-orders-paged", 1, 50, "", "", ""], { salesOrders: [{ doc_no: "SO-P1" }] });
    qc.setQueryData(["grns-paged", 0, 50, "", "", ""], { grns: [{ id: "GRN-P0" }] });

    const saved = JSON.stringify(flushNow(qc));
    expect(saved).toContain("SO-P0");
    expect(saved).toContain("GRN-P0");
    expect(saved).not.toContain("SO-P1");
  });

  it("paints the saved first page on the next cold open, stamped stale", () => {
    localStorage.setItem(AUTH_TOKEN_KEY, "paged-session");
    setActiveCompanyId(7);
    const first = new QueryClient();
    install(first);
    first.setQueryData(["mfg-delivery-orders-paged", 0, 50, "", "", ""], { deliveryOrders: [{ id: "DO-P0" }] });
    flushNow(first);
    disposePersist?.();

    const next = new QueryClient();
    install(next);
    const key = ["mfg-delivery-orders-paged", 0, 50, "", "", ""];
    expect(next.getQueryData(key)).toEqual({ deliveryOrders: [{ id: "DO-P0" }] });
    expect(next.getQueryState(key)?.dataUpdatedAt).toBe(1);
  });

  it("still never keeps a payments ledger under a paged entity", () => {
    localStorage.setItem(AUTH_TOKEN_KEY, "paged-session");
    setActiveCompanyId(7);
    const qc = new QueryClient();
    install(qc);
    qc.setQueryData(["mfg-sales-orders-paged", 0, "payments"], [{ amount: 1 }]);
    qc.setQueryData(["mfg-sales-orders-paged", 0, 50, "", "", ""], { salesOrders: [] });

    expect(Object.keys(flushNow(qc)).some((k) => k.includes("payments"))).toBe(false);
  });
});

describe("the phone calendar's saved month", () => {
  const month = todayMyt().slice(0, 7);
  const thisMonth = ["mobile-calendar", `${month}-01`, `${month}-28`];
  const otherMonth = ["mobile-calendar", "2020-01-01", "2020-01-31"];
  const list = ["mfg-sales-orders", "all"];
  const openAgain = () => {
    window.dispatchEvent(new Event("pagehide"));
    disposePersist?.();
    const next = new QueryClient();
    install(next);
    return next;
  };

  it("keeps the month it opens on, asks for it again, and keeps no other month", () => {
    writeAuthToken("first-session", true);
    setActiveCompanyId(7);
    const qc = new QueryClient();
    install(qc);
    qc.setQueryData(thisMonth, { projects: [{ id: 1 }], tasks: [] });
    qc.setQueryData(otherMonth, { projects: [{ id: 2 }], tasks: [] });
    const next = openAgain();
    expect(next.getQueryData(thisMonth)).toEqual({ projects: [{ id: 1 }], tasks: [] });
    expect(next.getQueryState(thisMonth)?.dataUpdatedAt).toBe(1);
    expect(next.getQueryData(otherMonth)).toBeUndefined();
  });

  it("another person on the same phone does not see it", () => {
    writeAuthToken("first-session", true);
    setActiveCompanyId(7);
    const qc = new QueryClient();
    install(qc);
    qc.setQueryData(thisMonth, { projects: [{ id: 1 }], tasks: [] });
    window.dispatchEvent(new Event("pagehide"));
    writeAuthToken("second-session", true);
    const next = openAgain();
    expect(next.getQueryData(thisMonth)).toBeUndefined();
  });

  it("a month too big to keep is left out, and the lists are still kept", () => {
    writeAuthToken("first-session", true);
    setActiveCompanyId(7);
    const qc = new QueryClient();
    install(qc);
    qc.setQueryData(list, [{ id: "ZZTEST-SO" }]);
    qc.setQueryData(thisMonth, { projects: [{ name: "x".repeat(1_600_000) }], tasks: [] });
    const next = openAgain();
    expect(next.getQueryData(list)).toEqual([{ id: "ZZTEST-SO" }]);
    expect(next.getQueryData(thisMonth)).toBeUndefined();
  });
});

describe("the copy of the last visit", () => {
  const orders = (status: string, range = "all", search = "") => ["mobile-so-list-paged", status, range, search, ""];
  const pages = (...docs: string[]) => ({ pages: docs.map((doc_no) => ({ salesOrders: [{ doc_no }], total: 90 })), pageParams: docs.map((_, i) => i) });
  const openAgain = () => {
    window.dispatchEvent(new Event("pagehide"));
    disposePersist?.();
    const next = new QueryClient();
    install(next);
    return next;
  };
  const start = () => {
    writeAuthToken("first-session", true);
    setActiveCompanyId(7);
    const qc = new QueryClient();
    install(qc);
    return qc;
  };
  const rewrite = (change: (copy: { build: string; at: number }) => void) => {
    const [key] = snapshotKeys();
    const lists = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, { build: string; at: number }>;
    Object.values(lists).forEach(change);
    localStorage.setItem(key, JSON.stringify(lists));
  };

  it("keeps the first page of the phone's orders, for the view opened last, and never a search", () => {
    const qc = start();
    qc.setQueryData(orders("all"), pages("SO-1", "SO-2"), { updatedAt: 1000 });
    qc.setQueryData(orders("draft"), pages("SO-9"), { updatedAt: 900 });
    qc.setQueryData(orders("all", "today"), pages("SO-3"), { updatedAt: 2000 });
    qc.setQueryData(orders("all", "all", "tan"), pages("SO-4"), { updatedAt: 3000 });
    const next = openAgain();
    expect(next.getQueryData(orders("all"))).toEqual(pages("SO-1"));
    expect(isSavedCopy(next.getQueryState(orders("all"))?.dataUpdatedAt ?? 0)).toBe(true);
    expect(next.getQueryCache().getAll()).toHaveLength(1);
  });

  it("is still there after a release, and gone after three days", () => {
    const qc = start();
    qc.setQueryData(orders("all"), pages("SO-1"));
    qc.setQueryData(["mfg-sales-orders", "all"], [{ id: "ZZTEST-SO" }]);
    window.dispatchEvent(new Event("pagehide"));
    rewrite((copy) => { copy.build = "earlier"; });
    disposePersist?.();
    const next = new QueryClient();
    install(next);
    expect(next.getQueryData(orders("all"))).toEqual(pages("SO-1"));
    expect(next.getQueryData(["mfg-sales-orders", "all"])).toBeUndefined();

    window.dispatchEvent(new Event("pagehide"));
    rewrite((copy) => { expect(copy.build).toBe("earlier"); copy.at -= 3 * 24 * 60 * 60_000; });
    disposePersist?.();
    const last = new QueryClient();
    install(last);
    expect(last.getQueryData(orders("all"))).toBeUndefined();
  });

  it("is thrown away when the page breaks on a copy an earlier release saved, and only then", () => {
    const qc = start();
    qc.setQueryData(orders("all"), pages("SO-1"));
    expect(dropCopyOfEarlierRelease()).toBe(false);
    const same = openAgain();
    expect(dropCopyOfEarlierRelease()).toBe(false);
    expect(same.getQueryData(orders("all"))).toEqual(pages("SO-1"));

    window.dispatchEvent(new Event("pagehide"));
    rewrite((copy) => { copy.build = "earlier"; });
    disposePersist?.();
    const next = new QueryClient();
    install(next);
    expect(dropCopyOfEarlierRelease()).toBe(true);
    window.dispatchEvent(new Event("pagehide"));
    expect(JSON.stringify(Object.values({ ...localStorage }))).not.toContain("SO-1");
    expect(dropCopyOfEarlierRelease()).toBe(false);
  });

  it("does not count as the cause once the fresh answer is on the page", () => {
    const qc = start();
    qc.setQueryData(orders("all"), pages("SO-1"));
    window.dispatchEvent(new Event("pagehide"));
    rewrite((copy) => { copy.build = "earlier"; });
    disposePersist?.();
    const next = new QueryClient();
    install(next);
    next.setQueryData(orders("all"), pages("SO-1"));
    expect(dropCopyOfEarlierRelease()).toBe(false);
  });
});
