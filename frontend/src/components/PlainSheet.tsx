import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEscapeLayer } from "../lib/escapeStack";
import { cn } from "../lib/utils";

/** The look shared by the account, report and chat-rules screens: a bottom sheet on a phone, a centred card of at
 *  most 440px on anything wider. */
export const MAIN_BUTTON =
  "flex min-h-[54px] w-full items-center justify-center rounded-2xl px-4 py-2 text-[17px] font-semibold disabled:opacity-50";
export const PRIMARY_BUTTON = `${MAIN_BUTTON} bg-primary text-white hover:bg-primary-ink dark:hover:bg-primary`;
export const DANGER_BUTTON = `${MAIN_BUTTON} bg-err text-white dark:text-bg`;
export const QUIET_BUTTON =
  "flex min-h-[48px] w-full items-center justify-center rounded-2xl px-4 text-[16px] font-semibold text-ink hover:bg-surface-2";

const TONES = { primary: "bg-primary-soft text-primary dark:text-primary-ink", danger: "bg-err-bg text-err" };

export function IconTile({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  return (
    <div aria-hidden className={cn("mb-4 flex h-14 w-14 shrink-0 items-center justify-center rounded-[18px]", TONES[tone])}>
      {children}
    </div>
  );
}

export const SheetTitle = ({ children }: { children: ReactNode }) => (
  <h2 className="text-[23px] font-bold leading-tight text-ink">{children}</h2>
);

const FOCUSABLE = "button:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href]";

/** `onBackdrop` is what a press beside the card does; null leaves the sheet open. Escape always calls `onClose`. */
export function PlainSheet({
  label,
  onClose,
  onBackdrop,
  children,
}: {
  label: string;
  onClose: () => void;
  onBackdrop: (() => void) | null;
  children: ReactNode;
}) {
  useEscapeLayer(onClose, true);
  const card = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement);
  useEffect(() => {
    const from = opener.current;
    return () => {
      queueMicrotask(() => {
        if (!card.current && from instanceof HTMLElement && from.isConnected) from.focus();
      });
    };
  }, []);

  function keepTabInside(e: KeyboardEvent) {
    if (e.key !== "Tab") return;
    const all = Array.from(card.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    const edge = e.shiftKey ? all[0] : all[all.length - 1];
    if (document.activeElement !== edge) return;
    e.preventDefault();
    (e.shiftKey ? all[all.length - 1] : all[0]).focus();
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[300] flex items-end justify-center bg-ink/40 pt-[calc(env(safe-area-inset-top)+12px)] dark:bg-black/60 sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onBackdrop?.();
      }}
    >
      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onKeyDown={keepTabInside}
        className="max-h-full w-full overflow-y-auto overscroll-contain rounded-t-[26px] bg-surface px-6 pb-[calc(env(safe-area-inset-bottom)+20px)] pt-3 text-left text-ink shadow-slab motion-safe:animate-modal-in sm:max-w-[440px] sm:rounded-[26px] sm:pb-5 sm:pt-6"
      >
        <div aria-hidden className="mx-auto mb-5 h-[5px] w-10 rounded-full bg-border-strong sm:hidden" />
        {children}
      </div>
    </div>,
    document.body,
  );
}
