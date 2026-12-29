// Return state — how a page stood when a document was opened from it, so coming
// BACK finds it the same (owner 2026-12-29, the lines behind a report's figure:
// 点开看是什么，然后退回也是退回从哪里打开): the view picked, the groups open, the
// figure whose lines were read, where the page and its tables were scrolled.
//
// A page holds such a choice with useReturnState instead of useState. Nothing is
// written while it is used: a document link's plain click notes them all, under
// the page's address (noteReturn). Shown again at that address, the page takes
// each once, while fresh; opened from the menu it stands on its defaults.
//
// sessionStorage, per browser tab, like returnScroll.ts. Registered in
// lib/browserStorageRegistry.ts.

import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";

export const RETURN_STATE_KEY = "houzs.returnState.v1";
const FRESH_MS = 30 * 60 * 1000;
const MAX_ENTRIES = 20;
const SETTLE_MS = 30_000;
const SETTLE_FRAMES = 20;
const MOVED_BY_HAND = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

type Spot = { left: number; top: number };
type Place = { main: Spot; boxes: Record<string, Spot> };
type Kept = { set: unknown[] } | { value: unknown };
type Entry = { at: number; values: Record<string, Kept | undefined>; place: Place | null };
type Store = Record<string, Entry | undefined>;

const here = (): string => `${window.location.pathname}${window.location.search}`;
const scroller = (): HTMLElement | null => document.querySelector("main");

function readAll(): Store {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(RETURN_STATE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

function writeAll(all: Store): void {
  try {
    const kept = Object.entries(all)
      .filter((e): e is [string, Entry] => e[1] != null)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_ENTRIES);
    sessionStorage.setItem(RETURN_STATE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
  }
}

const entryHere = (): Entry | null => {
  const e = readAll()[here()];
  return e && Date.now() - Number(e.at) <= FRESH_MS ? e : null;
};

function forget(change: (e: Entry) => Entry): void {
  const all = readAll();
  const e = all[here()];
  if (!e) return;
  const left = change(e);
  if (left.place === null && Object.keys(left.values).length === 0) delete all[here()];
  else all[here()] = left;
  writeAll(all);
}

const live = new Map<string, () => unknown>();

/** useState whose value is noted when a document is opened from the page and given back when the page is shown
    again. `name` is its own on the page; the value is plain data or a Set of it. */
export function useReturnState<T>(name: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    const kept = entryHere()?.values[name];
    if (!kept) return initial;
    return ("set" in kept ? new Set(kept.set) : kept.value) as T;
  });
  const now = useRef(value);
  useEffect(() => { now.current = value; }, [value]);
  useEffect(() => {
    forget((e) => ({ ...e, values: Object.fromEntries(Object.entries(e.values).filter(([k]) => k !== name)) }));
    const read = (): unknown => now.current;
    live.set(name, read);
    return () => { if (live.get(name) === read) live.delete(name); };
  }, [name]);
  return [value, setValue];
}

/** Runs `then` when `key` is no longer what it was — not when the page is first shown, so what came back stays. */
export function useWhenChanged(key: string | number, then: () => void): void {
  const was = useRef(key);
  useEffect(() => {
    if (was.current === key) return;
    was.current = key;
    then();
  });
}

/** Marks a box of the page that scrolls by itself, so the way back finds it scrolled as it was. */
export const returnBox = (name: string): { "data-return-scroll": string } => ({ "data-return-scroll": name });

function boxesShown(): Map<string, HTMLElement> {
  const out = new Map<string, HTMLElement>();
  const seen = new Map<string, number>();
  for (const el of document.querySelectorAll<HTMLElement>("[data-return-scroll]")) {
    const name = el.dataset.returnScroll ?? "";
    const n = seen.get(name) ?? 0;
    seen.set(name, n + 1);
    out.set(`${name}#${n}`, el);
  }
  return out;
}

const spotOf = (el: HTMLElement | null): Spot => ({ left: el?.scrollLeft ?? 0, top: el?.scrollTop ?? 0 });

let leaving = false;

/** Note how the page stands, under its address — called as a document link is clicked, before the route changes. */
export function noteReturn(): void {
  const main = scroller();
  leaving = true;
  const boxes = [...boxesShown()].map(([name, el]) => [name, spotOf(el)] as const).filter(([, at]) => at.left !== 0 || at.top !== 0);
  const values = [...live].map(([name, read]) => {
    const v = read();
    return [name, v instanceof Set ? { set: [...(v as Set<unknown>)] } : { value: v }] as const;
  });
  writeAll({ ...readAll(), [here()]: { at: Date.now(), values: Object.fromEntries(values), place: { main: spotOf(main), boxes: Object.fromEntries(boxes) } } });
}

/** Puts the page, and each box marked in it, back where it was scrolled. Its figures and their lines can still be
    arriving, so the place is given again as the page grows, until the reader moves it. The document opened from it
    shares the page's scroller, and starts at its own top. `page` names the report shown: the General ledger opens
    in the same frame. */
export function useReturnPlace(page: string): void {
  const taken = useRef<{ page: string; place: Place | null } | null>(null);
  useLayoutEffect(() => () => {
    const main = scroller();
    if (leaving && main) main.scrollTop = 0;
    leaving = false;
  }, [page]);
  useEffect(() => {
    if (taken.current?.page !== page) {
      taken.current = { page, place: entryHere()?.place ?? null };
      forget((e) => ({ ...e, place: null }));
    }
    const place = taken.current.place;
    const main = scroller();
    if (!place || !main) return undefined;
    const put = (el: HTMLElement | undefined, at: Spot): void => {
      if (!el) return;
      if (Math.abs(el.scrollTop - at.top) > 1) el.scrollTop = at.top;
      if (Math.abs(el.scrollLeft - at.left) > 1) el.scrollLeft = at.left;
    };
    const until = Date.now() + SETTLE_MS;
    let frame = 0;
    const give = (left: number): void => {
      put(main, place.main);
      const boxes = boxesShown();
      for (const [name, at] of Object.entries(place.boxes)) put(boxes.get(name), at);
      if (left > 0) frame = requestAnimationFrame(() => give(left - 1));
    };
    const again = (): void => {
      if (Date.now() > until) return stop();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => give(SETTLE_FRAMES));
    };
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(again);
    for (const el of main.children) sizes?.observe(el);
    const end = (): void => {
      cancelAnimationFrame(frame);
      sizes?.disconnect();
      for (const t of MOVED_BY_HAND) window.removeEventListener(t, stop, true);
    };
    const stop = (): void => {
      taken.current = { page, place: null };
      end();
    };
    for (const t of MOVED_BY_HAND) window.addEventListener(t, stop, { capture: true, passive: true });
    again();
    return end;
  }, [page]);
}
