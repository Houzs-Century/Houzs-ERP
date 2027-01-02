import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { RefreshCw, X } from "lucide-react";
import { useDialogOptional } from "../hooks/useDialog";
import { askThenReload } from "../lib/askBeforeReload";
import { useUpdateBarSlot } from "../lib/updateBarSlot";
import { isTouchDevice } from "../mobile/useIsMobile";
import { cn } from "../lib/utils";

export const LATER_MS = 30 * 60_000;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/**
 * The card NewVersionBanner shows. Below the computer width it sits above the
 * bottom tabs, or in its own row at the bottom of the screen. From that width it
 * floats and can be dragged off whatever it sits on; the move lasts until reload.
 * Later hides only the message it was pressed on; a phone or tablet has it only
 * on the broken-tab message.
 */
export function VersionBar(
  { updateReady, chunkFailed }: { updateReady: boolean; chunkFailed: boolean },
) {
  const dialog = useDialogOptional();
  const slot = useUpdateBarSlot();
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

  const card = (
    <div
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
        className="mx-auto flex w-full max-w-[440px] flex-wrap items-center gap-2.5 rounded-[20px] border border-border bg-surface py-2.5 pl-3 pr-2.5 text-ink shadow-slab max-lg:!transform-none lg:pointer-events-auto lg:w-max lg:cursor-grab lg:touch-none lg:select-none lg:active:cursor-grabbing"
      >
        <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary-soft max-[359px]:h-9 max-[359px]:w-9 text-primary dark:text-primary-ink">
          <RefreshCw size={20} strokeWidth={1.8} className={reloading ? "motion-safe:animate-spin" : ""} />
        </span>
        <span className={cn("flex-1 text-[15px] font-semibold leading-snug", chunkFailed ? "min-w-[150px] lg:max-w-[300px]" : "whitespace-nowrap")}>
          {chunkFailed ? "This tab is on an older version. Refresh to finish that action." : "Update ready"}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={reload}
            disabled={reloading}
            className="min-h-[44px] rounded-[13px] bg-primary-soft px-3 text-[15px] min-[360px]:px-4 font-semibold text-primary-ink disabled:opacity-70"
          >
            {reloading ? "Updating…" : chunkFailed ? "Refresh now" : "Update now"}
          </button>
          {(chunkFailed || !isTouchDevice()) && (
            <button
              type="button"
              aria-label="Later"
              onClick={() => setLater(chunkFailed ? "chunk" : "update")}
              className="flex h-11 w-9 items-center justify-center rounded-xl text-ink-secondary hover:bg-surface-2"
            >
              <X size={18} aria-hidden />
            </button>
          )}
        </span>
      </div>
    </div>
  );
  return slot ? createPortal(card, slot) : card;
}
