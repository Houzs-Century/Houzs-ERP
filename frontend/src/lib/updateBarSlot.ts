import { useSyncExternalStore } from "react";

let slot: HTMLElement | null = null;
const listeners = new Set<() => void>();

/** A phone screen with bottom tabs hands the "Update ready" card a place above them, so it covers neither them nor a button. */
export function setUpdateBarSlot(node: HTMLElement | null): void {
  slot = node;
  listeners.forEach((tell) => tell());
}

function subscribe(tell: () => void): () => void {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
  };
}

export const useUpdateBarSlot = (): HTMLElement | null => useSyncExternalStore(subscribe, () => slot);
