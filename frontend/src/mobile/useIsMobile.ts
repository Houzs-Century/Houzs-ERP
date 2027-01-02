import { useEffect, useState } from "react";
import { headStartFailed } from "../lib/lazyPage";

/** True on phone / tablet-portrait — on TOUCH DEVICES only. A desktop/laptop
 *  (fine primary pointer, non-mobile UA) stays on the PC version at ANY window
 *  size (owner 2026-07-31: shrinking/snapping the window must not flip the UI
 *  to mobile). Phones/tablets keep the width behaviour: portrait = mobile,
 *  wide landscape = desktop — unchanged.
 *  Override on a desktop browser to preview the mobile app: add `?mobile=1` to
 *  the URL (or `?mobile=0` to force desktop). The choice sticks for the session. */
export function useIsMobile(breakpoint = 1024): boolean {
  const forced = readForcedOverride();
  const touchDevice = typeof window !== "undefined" && isTouchDevice();
  const [mobile, setMobile] = useState(
    () => forced ?? (touchDevice && typeof window !== "undefined" && window.innerWidth < breakpoint),
  );
  useEffect(() => {
    if (forced != null) {
      setMobile(forced);
      return;
    }
    if (!touchDevice) {
      setMobile(false);
      return;
    }
    const onResize = () => setMobile(window.innerWidth < breakpoint);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [breakpoint, forced, touchDevice]);
  return mobile;
}

/** Which SHELL the page shows. It follows the width like useIsMobile, except that
 *  on a touch device the current shell is kept while swapping it would lose work
 *  (./workInProgress); it follows as soon as that work is finished. A mouse
 *  browser and the `?mobile=` override answer exactly as useIsMobile does. */
export function useShellIsMobile(): boolean {
  const live = useIsMobile();
  const holdable = isTouchDevice() && readForcedOverride() == null;
  const [shell, setShell] = useState(live);
  const [work, setWork] = useState<typeof import("./workInProgress") | null>(null);
  useEffect(() => {
    if (!holdable) return;
    let stop: (() => void) | null = null;
    let gone = false;
    void import("./workInProgress").then((loaded) => {
      if (gone) return;
      stop = loaded.watchFields();
      setWork(loaded);
    }).catch(headStartFailed);
    return () => {
      gone = true;
      stop?.();
    };
  }, [holdable]);
  useEffect(() => {
    if (shell === live) return;
    if (!holdable) {
      setShell(live);
      return;
    }
    if (!work) return;
    const follow = () => {
      if (!work.hasWorkInProgress()) setShell(live);
    };
    follow();
    return work.watchForWorkFinished(follow);
  }, [live, shell, holdable, work]);
  return holdable ? shell : live;
}

/** A phone or tablet (an iPad that calls itself a Mac included), as against a computer. */
export function isTouchDevice(): boolean {
  try {
    return (
      window.matchMedia("(pointer: coarse)").matches ||
      /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    );
  } catch {
    return false;
  }
}

function readForcedOverride(): boolean | null {
  if (typeof window === "undefined") return null;
  try {
    const q = new URLSearchParams(window.location.search).get("mobile");
    localStorage.removeItem("hz_force_mobile");
    if (q === "1") sessionStorage.setItem("hz_force_mobile", "1");
    else if (q === "0") sessionStorage.removeItem("hz_force_mobile");
    if (sessionStorage.getItem("hz_force_mobile") === "1") return true;
    if (q === "0") return false;
    return null;
  } catch {
    return null;
  }
}

/** The answer useIsMobile gives on its FIRST render, without a hook — for boot
 *  code in main.tsx that has to pick which shell's chunks to warm before React
 *  mounts. Same inputs, same order as the hook's initial state. */
export function isMobileViewportNow(breakpoint = 1024): boolean {
  if (typeof window === "undefined") return false;
  return readForcedOverride() ?? (isTouchDevice() && window.innerWidth < breakpoint);
}
