
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { cn } from "../lib/utils";
import { useEscapeLayer } from "../lib/escapeStack";
import { useSmallViewport } from "../hooks/useSmallViewport";

function clampWidth(w: number, min: number, max: number): number {
  const viewportCap = typeof window !== "undefined" ? window.innerWidth - 80 : max;
  return Math.min(Math.max(w, min), Math.min(max, viewportCap));
}

export function ResizableDrawer({
  onClose,
  title,
  subtitle,
  headerActions,
  footer,
  children,
  storageKey,
  defaultWidth = 560,
  minWidth = 420,
  maxWidth = 1040,
  ariaLabel,
}: {
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  headerActions?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  storageKey: string;
  defaultWidth?: number;
  minWidth?: number;
  maxWidth?: number;
  ariaLabel?: string;
}) {
  const [width, setWidth] = useState<number>(() => {
    if (typeof window === "undefined") return defaultWidth;
    const saved = Number(window.localStorage.getItem(storageKey));
    return clampWidth(Number.isFinite(saved) && saved > 0 ? saved : defaultWidth, minWidth, maxWidth);
  });
  const small = useSmallViewport();
  const dragRef = useRef<{ startX: number; startW: number } | null>(null);

  const onPointerMove = useCallback(
    (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      setWidth(clampWidth(d.startW + (d.startX - e.clientX), minWidth, maxWidth));
    },
    [minWidth, maxWidth],
  );

  const endDrag = useCallback(() => {
    if (!dragRef.current) return;
    dragRef.current = null;
    document.body.style.userSelect = "";
    document.body.style.cursor = "";
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", endDrag);
    setWidth((w) => {
      try { window.localStorage.setItem(storageKey, String(Math.round(w))); } catch { }
      return w;
    });
  }, [onPointerMove, storageKey]);

  const startDrag = (e: ReactPointerEvent) => {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startW: width };
    document.body.style.userSelect = "none";
    document.body.style.cursor = "col-resize";
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", endDrag);
  };

  useEscapeLayer(onClose, true);

  useEffect(
    () => () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", endDrag);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
    },
    [onPointerMove, endDrag],
  );

  return (
    <>
      <div
        aria-hidden
        onClick={onClose}
        className="fixed inset-0 z-[90] bg-ink/30 transition-opacity duration-200"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        style={{ width: small ? "100%" : width }}
        className="fixed right-0 top-0 z-[91] flex h-full max-w-full flex-col border-border bg-surface shadow-slab sm:border-l"
      >
        {!small && <div
          onPointerDown={startDrag}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize drawer"
          title="Drag to resize"
          className="group absolute left-0 top-0 z-10 flex h-full w-2 cursor-col-resize items-center justify-center hover:bg-primary/15 active:bg-primary/25"
        >
          <div className="h-8 w-[3px] rounded-full bg-border-strong transition-colors group-hover:bg-primary" />
        </div>}

        <div className="flex min-h-[60px] shrink-0 items-center gap-1 bg-sidebar px-2 pt-[env(safe-area-inset-top)] text-sidebar-ink sm:gap-3 sm:px-5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center text-sidebar-ink-muted hover:text-sidebar-ink sm:h-auto sm:w-auto"
          >
            <X size={18} />
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-bold tracking-wide">{title}</div>
            {subtitle && <div className="mt-0.5 truncate text-[11px] text-sidebar-ink-muted">{subtitle}</div>}
          </div>
          {headerActions}
        </div>

        <div className="flex-1 overflow-y-auto pb-[env(safe-area-inset-bottom)] sm:pb-0">{children}</div>

        {footer && <div className="shrink-0 border-t border-border bg-surface px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:py-3">{footer}</div>}
      </aside>
    </>
  );
}
