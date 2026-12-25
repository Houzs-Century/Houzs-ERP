import { useEffect, type CSSProperties } from "react";

export const requestParam = (params: URLSearchParams): number | null => Number(params.get("request")) || null;

export const focusCard = (on: boolean): CSSProperties => (on ? { outline: "2px solid var(--brand)" } : {});

/** Scrolls the request a notice pointed at into view once its list is there. */
export function useRowInView(id: number | null | undefined, ready: boolean): void {
  useEffect(() => {
    if (id == null || !ready) return;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- jsdom has no scrollIntoView
    document.querySelector(`[data-request-id="${id}"]`)?.scrollIntoView?.({ block: "center" });
  }, [id, ready]);
}
