import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { GripVertical, RefreshCw } from "lucide-react";
import { mayLoadByItself } from "../hooks/useNewVersionOnPageChange";
import { useDialogOptional } from "../hooks/useDialog";
import { askThenReload } from "../lib/askBeforeReload";

export const LATER_MS = 30 * 60_000;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * The pill NewVersionBanner shows. It can be dragged anywhere on screen (mouse or
 * touch) so it never sits on top of the field the operator is working in. The
 * move lasts until reload. Later hides only the message it was pressed on.
 */
export function VersionBar(
  { updateReady, version, chunkFailed }: { updateReady: boolean; version: string | null; chunkFailed: boolean },
) {
  const dialog = useDialogOptional();
  const [later, setLater] = useState<"update" | "chunk" | null>(null);
  useEffect(() => {
    if (!later) return;
    // eslint-disable-next-line houzs/no-imperative-timers -- the half hour of Later; cleared in this cleanup
    const id = window.setTimeout(() => setLater(null), LATER_MS);
    return () => window.clearTimeout(id);
  }, [later]);
  const [reloading, setReloading] = useState(false);
  const [offset, setOffset] = useState([0, 0]);
  const drag = useRef<
    [grabX: number, grabY: number, minX: number, maxX: number, minY: number, maxY: number] | null
  >(null);
  const putOff = chunkFailed ? later === "chunk" : later !== null;
  if (putOff || (!updateReady && !chunkFailed)) return null;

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
      data-update-bar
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
          onClick={() => setLater(chunkFailed ? "chunk" : "update")}
          className="shrink-0 rounded-full px-1.5 py-1.5 text-[11px] font-semibold text-ink-muted hover:text-white"
        >
          Later
        </button>
      </div>
    </div>
  );
}
