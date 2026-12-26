import { useEffect, useRef } from "react";
import { Search, X } from "lucide-react";

export const NAV_PICK_ID = "sidebar-search-pick";

export function SidebarSearch({ collapsed, typed, onType, onStep, onOpen, onExpand }: {
  collapsed: boolean;
  typed: string;
  onType: (typed: string) => void;
  onStep: (by: 1 | -1) => void;
  onOpen: () => void;
  onExpand: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const focusOnExpand = useRef(false);

  useEffect(() => {
    if (collapsed || !focusOnExpand.current) return;
    focusOnExpand.current = false;
    inputRef.current?.focus();
  }, [collapsed]);

  if (collapsed) {
    return (
      <div className="px-3 pt-3">
        <button
          type="button"
          onClick={() => {
            focusOnExpand.current = true;
            onExpand();
          }}
          aria-label="Find a page"
          title="Find a page"
          className="flex w-full items-center justify-center rounded-md px-2 py-2 text-sidebar-ink-muted transition-colors hover:bg-sidebar-hover hover:text-sidebar-ink"
        >
          <Search size={15} />
        </button>
      </div>
    );
  }

  return (
    <div className="relative px-3 pt-3">
      <Search size={13} className="pointer-events-none absolute left-[22px] top-[22px] text-sidebar-ink-muted" />
      <input
        ref={inputRef}
        type="text"
        role="searchbox"
        value={typed}
        onChange={(e) => onType(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Escape" && typed) {
            e.preventDefault();
            onType("");
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            onStep(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter") {
            e.preventDefault();
            onOpen();
          }
        }}
        placeholder="Find a page"
        aria-label="Find a page"
        aria-activedescendant={typed.trim() ? NAV_PICK_ID : undefined}
        autoComplete="off"
        spellCheck={false}
        className="h-8 w-full rounded-md border border-sidebar-border bg-sidebar-hover pl-7 pr-7 text-[12.5px] text-sidebar-ink outline-none placeholder:text-sidebar-ink-muted focus:border-accent"
      />
      {typed && (
        <button
          type="button"
          onClick={() => {
            onType("");
            inputRef.current?.focus();
          }}
          aria-label="Clear"
          className="absolute right-[14px] top-[14px] inline-flex h-7 w-7 items-center justify-center rounded text-sidebar-ink-muted hover:text-sidebar-ink"
        >
          <X size={13} />
        </button>
      )}
    </div>
  );
}
