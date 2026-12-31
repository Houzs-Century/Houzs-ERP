/* Service worker registration and the newer-version signal (layout P17). A
 * new build installs in the background and WAITS; updater.ts says when the
 * page may take it. Selling is never interrupted and pending sales live in
 * IndexedDB, untouched by a reload. Dev never registers a worker. */
import { countsAsTouch, createUpdater, screenInUse, type Screen, type Worker } from "./updater";

declare const __POS_VERSION__: string;
export const APP_VERSION: string = typeof __POS_VERSION__ === "string" ? __POS_VERSION__ : "dev";

/** What only the app knows: sales not yet sent, and saves on their way. */
export type PwaProbe = { pendingSales: () => Promise<number>; working: () => boolean };

let probe: PwaProbe = { pendingSales: () => Promise.resolve(0), working: () => false };
let registration: ServiceWorkerRegistration | null = null;
const typed = new Set<HTMLElement>();

/** A worker that does not answer within 2 s has no name. */
function versionOf(waiting: Worker | null): Promise<string | null> {
  const worker = waiting ?? navigator.serviceWorker.controller;
  if (!worker) return Promise.resolve(null);
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const none = setTimeout(() => resolve(null), 2000);
    channel.port1.onmessage = (e) => { clearTimeout(none); channel.port1.close(); resolve(typeof e.data === "string" ? e.data : null); };
    worker.postMessage({ type: "VERSION" }, [channel.port2]);
  });
}

const updater = createUpdater({
  now: () => Date.now(),
  ageMs: () => Date.now() - performance.timeOrigin,
  visible: () => !document.hidden,
  session: () => sessionStorage,
  local: () => localStorage,
  pendingSales: () => probe.pendingSales(),
  working: () => probe.working(),
  inUse: () => screenInUse(document, typed),
  versionOf,
  check: () => { registration?.update().catch(() => {}); },
  reload: () => window.location.reload(),
});

export function onUpdateAvailable(fn: (waiting: boolean) => void): () => void {
  return updater.subscribe(() => fn(updater.newer()));
}
/** True once a newer version has waited a day: the sell screen then asks to be signed out. */
export function onUpdateOverdue(fn: (overdue: boolean) => void): () => void {
  return updater.subscribe(() => fn(updater.newerForADay()));
}
export const setUpdateScreen = (screen: Screen): void => { void updater.onScreen(screen); };
export const updateWouldLose = (): Promise<boolean> => updater.unfinished();
/** "Refresh now": the waiting build takes over and the page reloads. */
export const applyUpdate = (): void => updater.restartNow();

export function registerPwa(app: PwaProbe): void {
  probe = app;
  if (!("serviceWorker" in navigator)) return;
  if (import.meta.env.DEV) {
    navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister())).catch(() => {});
    return;
  }
  const hand = () => updater.onHand();
  for (const ev of ["pointerdown", "keydown", "touchstart", "wheel", "scroll"]) window.addEventListener(ev, hand, { capture: true, passive: true });
  window.addEventListener("input", (e) => { updater.onHand(); if (e.target instanceof HTMLElement) typed.add(e.target); }, true);
  const touch = (e: Event) => { if (e.target instanceof Element && countsAsTouch(e.type, e.target)) updater.onTouch(); };
  for (const ev of ["click", "input", "change", "paste", "drop", "keydown"]) window.addEventListener(ev, touch, true);
  document.addEventListener("visibilitychange", () => void updater.onVisibility());
  setInterval(() => { for (const el of typed) if (!el.isConnected) typed.delete(el); void updater.tick(); }, 30_000);
  window.addEventListener("load", () => {
    // The first worker a device gets also claims the page; that is not an update.
    let controlled = navigator.serviceWorker.controller !== null;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (controlled) updater.onControllerChange();
      controlled = true;
    });
    navigator.serviceWorker
      .register("/sw.js")
      .then((reg) => {
        registration = reg;
        void updater.onWaiting(reg.active ? reg.waiting : null);
        reg.addEventListener("updatefound", () => {
          const sw = reg.installing;
          if (!sw) return;
          sw.addEventListener("statechange", () => {
            if (sw.state === "installed" && navigator.serviceWorker.controller) void updater.onWaiting(reg.waiting ?? sw);
          });
        });
      })
      .catch(() => {});
  });
}

export function checkForUpdate(): void {
  navigator.serviceWorker?.getRegistration().then((r) => r?.update().catch(() => {})).catch(() => {});
}

/* ── Install on this device (the Install button, like the ERP's) ─────────
 * Chrome fires beforeinstallprompt once the app qualifies; we keep the event
 * and the Install button calls prompt() on it. Listening starts at module
 * load so the event is never missed. Hidden once the app runs installed. */
type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
let installEvent: InstallPromptEvent | null = null;
const installListeners = new Set<(can: boolean) => void>();
const tellInstall = () => { for (const fn of installListeners) fn(installEvent !== null); };

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvent = e as InstallPromptEvent; tellInstall(); });
  window.addEventListener("appinstalled", () => { installEvent = null; tellInstall(); });
}

/** Running as the installed app (own window), not in a browser tab. */
export const isStandalone = (): boolean =>
  typeof window !== "undefined" && (window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);

export function onInstallAvailable(fn: (can: boolean) => void): () => void {
  installListeners.add(fn);
  fn(installEvent !== null);
  return () => installListeners.delete(fn);
}

/** Open the browser's own Install box; true when the user accepted. */
export async function promptInstall(): Promise<boolean> {
  const e = installEvent;
  if (!e) return false;
  await e.prompt();
  const choice = await e.userChoice;
  if (choice.outcome === "accepted") { installEvent = null; tellInstall(); return true; }
  return false;
}
