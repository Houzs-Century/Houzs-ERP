import { useSyncExternalStore } from "react";
import type { DataTableViewHandle } from "./dataTableTypes";

const handles = new Map<string, DataTableViewHandle>();
const listeners = new Set<() => void>();

/** Pass as a table's `viewBridge`: the Views bar reads the handle from here, so
 *  the page between them does not re-render on every sort or column drag. */
export function publishViewHandle(handle: DataTableViewHandle): void {
  handles.set(handle.tableKey, handle);
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useViewHandle(tableKey: string): DataTableViewHandle | null {
  return useSyncExternalStore(
    subscribe,
    () => handles.get(tableKey) ?? null,
    () => null,
  );
}

export function __resetViewHandlesForTest(): void {
  handles.clear();
}
