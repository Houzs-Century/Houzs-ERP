import type { ComponentType } from "react";

/**
 * The list of every page, named once at start-up (main.tsx). A release renames each program file whose content or
 * whose named files changed, so a shared file that named the pages renamed every screen when one page changed, and
 * everybody downloaded them all again. Shared code asks here instead of importing the list.
 */
export type PageTable = {
  StaffRoutes: ComponentType;
  chunks: () => Promise<Record<string, () => Promise<unknown>>>;
};

let table: PageTable | null = null;

export function setPageTable(next: PageTable): void {
  table = next;
}

export function pageTable(): PageTable {
  if (!table) throw new Error("setPageTable runs in main.tsx before anything is drawn");
  return table;
}
