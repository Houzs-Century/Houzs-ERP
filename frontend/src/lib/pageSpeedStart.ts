import { readAuthToken } from "./authToken";

export type EarlyScreen = { name: string; at: number; first: boolean };

let meter: { openPhoneScreen: (name: string) => void } | null = null;
let early: EarlyScreen | null = null;

/**
 * The part of the page-speed meter in the first download; the rest loads after
 * the app, to keep that download small. Call once at boot. No-ops on dev builds
 * and on the pages.dev hosts (staging and previews).
 */
export async function installPageSpeed(o: { phoneShell: () => boolean }): Promise<void> {
  if (!import.meta.env.PROD || window.location.hostname.endsWith(".pages.dev")) return;
  const signedInAtBoot = Boolean(readAuthToken());
  try {
    const app = await import("./pageSpeedApp");
    app.startMeter({ ...o, signedInAtBoot }, early);
    meter = app;
  } catch (e) {
    console.debug("page timings are off", e);
  }
}

/** Call from a layout effect, so it runs before the screen's own reads start. */
export function openPhoneScreen(name: string): void {
  if (meter) meter.openPhoneScreen(name);
  else if (!document.hidden) early = { name, at: performance.now(), first: early === null };
}
