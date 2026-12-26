import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import type { NotificationGroupsState } from "../hooks/useNotificationGroups";
import { cn } from "../lib/utils";
import { NoticeGroupsView } from "./NoticeGroupsView";

export default function BellPopover({
  groups,
  onNavigate,
  direction,
  align,
}: {
  groups: NotificationGroupsState;
  onNavigate: () => void;
  direction: "up" | "down";
  align: "start" | "end";
}) {
  const { can } = useAuth();
  const all = can("projects.read")
    ? { to: "/notifications", label: "Open all notifications" }
    : { to: "/announcements", label: "Open all announcements" };

  return (
    <div
      className={cn(
        "absolute z-40 flex w-[404px] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-slab",
        "max-h-[min(760px,80vh)]",
        direction === "down" ? "top-full mt-2" : "bottom-full mb-2",
        align === "end" ? "right-0" : "left-0"
      )}
    >
      <div className="shrink-0 border-b border-border px-[15px] py-3 text-[13.5px] font-[680] text-ink">Notifications</div>
      <div className="thin-scroll flex min-h-0 flex-1 flex-col overflow-y-auto">
        <NoticeGroupsView groups={groups} preview onNavigate={onNavigate} />
      </div>
      <div className="flex shrink-0 justify-center border-t border-border bg-surface-2 px-[15px] py-2.5">
        <Link to={all.to} onClick={onNavigate} className="text-[11.5px] font-[650] text-primary hover:underline">
          {all.label}
        </Link>
      </div>
    </div>
  );
}
