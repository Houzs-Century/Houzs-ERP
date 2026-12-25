import { useEffect, useRef, useState } from "react";

function sheetMotionOn(sheet: HTMLElement | null): boolean {
  if (!sheet || typeof window.matchMedia !== "function" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  const running = window.getComputedStyle(sheet).animationName;
  return running !== "" && running !== "none";
}

/** Slide-out for a bottom sheet (`.sheet-bd` > `.sheet`): `close` starts it and `onClose` runs when it ends or is cancelled, or at once when motion is off (owner 2026-12-15). */
export function useSheetLeave(onClose: () => void) {
  const sheet = useRef<HTMLDivElement>(null);
  const [closing, setClosing] = useState(false);
  const done = useRef(onClose);
  done.current = onClose;

  useEffect(() => {
    const el = sheet.current;
    if (!closing || !el) return;
    const leave = (e: Event) => { if (e.target === el) done.current(); };
    el.addEventListener("animationend", leave);
    el.addEventListener("animationcancel", leave);
    return () => { el.removeEventListener("animationend", leave); el.removeEventListener("animationcancel", leave); };
  }, [closing]);

  const close = () => { if (sheetMotionOn(sheet.current)) setClosing(true); else onClose(); };
  return { backdropClass: closing ? "sheet-bd closing" : "sheet-bd", close, sheetRef: sheet };
}
