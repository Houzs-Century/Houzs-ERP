import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useLocation } from "react-router-dom";
import { GripVertical, RefreshCw } from "lucide-react";
import { useVersionCheck } from "../hooks/useVersionCheck";
import { mayLoadByItself, useNewVersionOnPageChange } from "../hooks/useNewVersionOnPageChange";
import { useDialogOptional } from "../hooks/useDialog";
import { askThenReload } from "../lib/askBeforeReload";
import { chunkFailureSnapshot, subscribeChunkFailure } from "../lib/staleBuild";

export const LATER_MS = 30 * 60_000;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * NewVersionBanner — a non-blocking "this tab is behind the deploy" prompt.
 *
 * It has TWO triggers, and they are not the same event:
 *   • useVersionCheck — a poll noticed a newer build is live. Nothing has broken
 *     yet; this is the pre-warning.
 *   • lib/staleBuild — a dynamic import ALREADY failed. Something the operator
 *     clicked did not work, and every one of the 55 `await import()` handlers
 *     (print a PO, export a grid) fails silently into a toast with no way out
 *     but this. See that file's header for why one listener covers all of them.
 * The second one gets stronger copy, because the operator is not being offered
 * an upgrade — they are being told why the button they pressed did nothing.
 *
 * MOUNTED ONCE, in main.tsx's RootApp, NOT in App.tsx. AuthGate renders
 * MobileApp INSTEAD of App, so a mount inside App() reached the desktop shell
 * only and every mobile screen got no warning at all — half the product, and the
 * half used in the field. Mounting beside AuthGate covers both surfaces from one
 * site. It stays OUTSIDE the public surfaces (survey, portal, reset) on purpose:
 * those are single-screen flows, and there is no reason to poll on them.
 *
 * The banner itself reloads only on a click, and asks first when work would be
 * lost. A tab two hours old also takes the new version by itself when the person
 * is free (hooks/useNewVersionOnPageChange.ts). (The other automatic reload in
 * this area is lib/chunkActionRecovery.ts, for a PRINT with no unsaved work on
 * screen; when it declines, this banner is what the operator gets, and its
 * button reopens that print after the reload.)
 *
 * The pill can be dragged anywhere on screen (mouse or touch) so it never sits
 * on top of the field the operator is working in. The move lasts until reload.
 *
 * useLocation is read HERE and not in App(): App creates the element tree for
 * 137 lazy routes on every render, and subscribing it to the location would
 * re-run all of that on every navigation. This banner is a leaf, so the
 * subscription costs one re-render of one pill. On the phone layout most screens
 * change without changing the address, so the page-change moment rarely fires
 * there; the other two moments do.
 */
export function NewVersionBanner() {
  const { pathname } = useLocation();
  const { updateReady, version } = useVersionCheck({ routeKey: pathname });
  useNewVersionOnPageChange({ updateReady, version, pathname });
  const dialog = useDialogOptional();
  const [later, setLater] = useState(false);
  useEffect(() => {
    if (!later) return;
    // eslint-disable-next-line houzs/no-imperative-timers -- the half hour of Later; cleared in this cleanup
    const id = window.setTimeout(() => setLater(false), LATER_MS);
    return () => window.clearTimeout(id);
  }, [later]);
  const chunkFailed = useSyncExternalStore(
    subscribeChunkFailure,
    chunkFailureSnapshot,
    chunkFailureSnapshot,
  );
  const [reloading, setReloading] = useState(false);
  const [offset, setOffset] = useState([0, 0]);
  const drag = useRef<
    [grabX: number, grabY: number, minX: number, maxX: number, minY: number, maxY: number] | null
  >(null);
  if (later || (!updateReady && !chunkFailed)) return null;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const r = e.currentTarget.getBoundingClientRect();
    const [x, y] = offset;
    drag.current = [
      e.clientX - x,
      e.clientY - y,
      x - r.left,
      x + innerWidth - r.right,
      y - r.top,
      y + innerHeight - r.bottom,
    ];
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (d) setOffset([clamp(e.clientX - d[0], d[2], d[3]), clamp(e.clientY - d[1], d[4], d[5])]);
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  const reload = () => {
    setReloading(true);
    void askThenReload(dialog).then((left) => {
      if (!left) setReloading(false);
    });
  };

  return (
    <div
      className="pointer-events-none fixed bottom-[calc(env(safe-area-inset-bottom)+90px)] left-1/2 z-[100] w-[calc(100vw-1.5rem)] max-w-[calc(100vw-1.5rem)] -translate-x-1/2 text-[12.5px] text-white sm:w-auto lg:bottom-6"
      role="status"
      aria-live="polite"
    >
      <div
        title="Drag to move"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        style={{ transform: `translate(${offset[0]}px,${offset[1]}px)` }}
        className="pointer-events-auto flex cursor-grab touch-none select-none items-center gap-3 rounded-2xl bg-ink px-4 py-2.5 shadow-slab active:cursor-grabbing sm:rounded-full sm:pl-2.5 sm:pr-3"
      >
        <GripVertical size={14} className="shrink-0 text-ink-muted" aria-hidden />
        <span className="relative flex h-2 w-2 shrink-0">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
        </span>
        <span className="min-w-0 leading-snug">
          {chunkFailed
            ? "This tab is on an older version. Refresh to finish that action."
            : mayLoadByItself(version)
              ? "A newer version is ready. It will load by itself when you are free."
              : "A newer version is ready."}
        </span>
        <button
          type="button"
          onClick={reload}
          disabled={reloading}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-primary px-3 py-1.5 text-[11px] font-bold text-white hover:bg-primary-ink disabled:opacity-80"
        >
          <RefreshCw size={14} strokeWidth={2} className={reloading ? "animate-spin" : ""} />
          {reloading ? "Refreshing…" : "Refresh now"}
        </button>
        <button
          type="button"
          onClick={() => setLater(true)}
          className="shrink-0 rounded-full px-1.5 py-1.5 text-[11px] font-semibold text-ink-muted hover:text-white"
        >
          Later
        </button>
      </div>
    </div>
  );
}
