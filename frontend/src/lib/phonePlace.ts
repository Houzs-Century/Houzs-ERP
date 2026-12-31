import { useEffect } from "react";
import { PHONE_PLACE_KEY as KEY } from "./storageIdentity";

const FRESH_FOR_MS = 5 * 60_000;

/** The tab and screen of the phone layout, which live in memory only. */
export type PhonePlace = { tab: string; screen: { t: string } };

export function savePhonePlace(place: PhonePlace, path: string, owner: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ ...place, path, owner, at: Date.now() }));
  } catch {
  }
}

/** The place this person and company wrote for this address a moment ago, or null. Does not remove it. */
export function readPhonePlace(path: string, owner: string): PhonePlace | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as Partial<PhonePlace & { path: string; owner: string; at: number }> | null;
    if (!saved || saved.path !== path || saved.owner !== owner || !(Date.now() - Number(saved.at) <= FRESH_FOR_MS)) return null;
    if (typeof saved.tab !== "string" || typeof saved.screen?.t !== "string") return null;
    return { tab: saved.tab, screen: saved.screen };
  } catch {
    return null;
  }
}

export function clearPhonePlace(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
  }
}

/** "view": a screen that cannot be rebuilt from ids. "job": a form or scan part way through. */
export type InMemory = "view" | "job";
const held: Record<InMemory, number> = { view: 0, job: 0 };

/** Say that what is on screen could not be put back after a reload, while `active`. */
export function useInMemoryOnly(active: boolean, kind: InMemory): void {
  useEffect(() => {
    if (!active) return;
    held[kind] += 1;
    return () => {
      held[kind] -= 1;
    };
  }, [active, kind]);
}

export function inMemoryOnly(kind: InMemory): boolean {
  return held[kind] > 0;
}
