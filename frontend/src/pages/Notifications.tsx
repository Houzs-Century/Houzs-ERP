import { RotateCcw } from "lucide-react";
import { NoticeGroupsView } from "../components/NoticeGroupsView";
import { useNotificationGroups } from "../hooks/useNotificationGroups";

const stayHere = () => {};

/** Every notice of the reader in the bell's two groups, with nothing cut short. */
export function Notifications() {
  const groups = useNotificationGroups();
  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-5">
      <header className="flex items-center justify-between gap-3">
        <h1 className="font-display text-[18px] font-extrabold leading-tight text-ink">Notifications</h1>
        <button
          type="button"
          onClick={groups.reload}
          aria-label="Refresh notifications"
          className="inline-flex h-9 w-9 items-center justify-center rounded-md border border-border bg-surface text-ink-muted transition-colors hover:border-accent/40 hover:text-accent"
        >
          <RotateCcw size={15} />
        </button>
      </header>
      <div className="flex flex-col overflow-hidden rounded-lg border border-border bg-surface shadow-stone">
        <NoticeGroupsView groups={groups} preview={false} onNavigate={stayHere} />
      </div>
    </div>
  );
}
