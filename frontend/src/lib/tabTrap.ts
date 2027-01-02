import { useEffect, type RefObject } from "react";

export const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const openPanels: RefObject<HTMLElement | null>[] = [];

const tabStopsAt = (el: HTMLElement, panel: HTMLElement) =>
  !(el instanceof HTMLInputElement) || el.type !== "radio" || el.checked ||
  !Array.from(panel.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked')).some((r) => r.name === el.name);

/** Keeps Tab and Shift+Tab inside the window opened last, so the page behind it cannot take the keyboard. */
export function useTabTrap(panelRef: RefObject<HTMLElement | null>, open: boolean): void {
  useEffect(() => {
    if (!open) return;
    openPanels.push(panelRef);
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Tab" && panelRef.current && openPanels[openPanels.length - 1] === panelRef) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null && tabStopsAt(el, panelRef.current!));
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement as HTMLElement | null;
        const insidePanel = !!(active && panelRef.current.contains(active));
        if (e.shiftKey) {
          if (!insidePanel || active === first) {
            e.preventDefault();
            last.focus();
          }
        } else {
          if (!insidePanel || active === last) {
            e.preventDefault();
            first.focus();
          }
        }
      }
    };
    window.addEventListener("keydown", handler);
    return () => {
      openPanels.splice(openPanels.lastIndexOf(panelRef), 1);
      window.removeEventListener("keydown", handler);
    };
  }, [open, panelRef]);
}
