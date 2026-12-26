import { lazy, useEffect, useRef, useState } from "react";
import { Bell } from "lucide-react";
import { cn } from "../lib/utils";
import { LazySlot } from "./LazySlot";
import { useNotificationGroups } from "../hooks/useNotificationGroups";

const BellPopover = lazy(() => import("./NotificationBellPopover"));

interface Props {
  collapsed: boolean;
  direction?: "up" | "down";
  align?: "start" | "end";
  tone?: "sidebar" | "navbar";
}

/**
 * Notification bell: ONE entry point for announcements, machine notices and
 * project activity, in two groups. The red number counts To do only (owner
 * 2026-12-27); updates never raise it.
 */
export function NotificationBell({
  collapsed,
  direction = "down",
  align = "start",
  tone = "sidebar",
}: Props) {
  const groups = useNotificationGroups();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const todoCount = groups.todo.length;
  const countLabel = todoCount > 99 ? "99+" : String(todoCount);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((o) => !o)}
        aria-label={`Notifications${todoCount ? ` · ${countLabel} to do` : ""}`}
        title="Notifications"
        className={cn(
          "relative inline-flex items-center rounded-md transition-colors",
          // Navbar tone: the same boxed tile as PresenceButton (owner
          // 2026-07-27, "通知button要和who online button UI 一样") — bordered
          // rest state, petrol-soft when its popover is open.
          tone === "navbar"
            ? open
              ? "border border-primary bg-primary-soft text-primary-ink focus:outline-none focus:ring-2 focus:ring-primary/40"
              : "border border-border bg-surface text-ink-secondary hover:border-border-strong hover:bg-surface-dim focus:outline-none focus:ring-2 focus:ring-primary/40"
            : "text-sidebar-ink-muted hover:bg-sidebar-hover hover:text-accent",
          collapsed ? "h-9 w-9 justify-center" : "h-9 w-full gap-2 px-3"
        )}
      >
        <Bell size={16} />
        {!collapsed && (
          <span className="flex-1 text-left text-[12px] font-medium">
            Notifications
          </span>
        )}
        {/* Always the NUMBER. The top navbar carried a quiet 2b dot until
            2026-09-02, when amendment approvals started landing here: a dot
            tells you something arrived, a count tells you how much is waiting
            for your signature, and that difference is the reason the channel
            exists. Owner: "需要有红色号码 notice". */}
        {todoCount > 0 && (
          <span
            className={cn(
              "flex items-center justify-center rounded-full bg-err font-mono text-[9px] font-bold text-white shadow-sm",
              collapsed
                ? "absolute right-1.5 top-1.5 h-4 min-w-[16px] px-1"
                : "h-4 min-w-[18px] px-1"
            )}
          >
            {countLabel}
          </span>
        )}
      </button>

      {open && (
        <LazySlot resetKey="notification-bell" fallback={null}>
        <BellPopover
          groups={groups}
          onNavigate={() => setOpen(false)}
          direction={direction}
          align={align}
        />
        </LazySlot>
      )}
    </div>
  );
}
