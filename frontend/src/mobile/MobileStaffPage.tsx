import { StaffRoutes } from "../App";
import { PullToRefresh, PullToRefreshGuardProvider } from "../components/PullToRefresh";

export function MobileStaffPage({ title, onBack }: { title: string; onBack: () => void }) {
  return (
    <div className="hz-staff-page fixed inset-0 flex flex-col bg-surface pt-[env(safe-area-inset-top)]">
      <main className="paper-grain thin-scroll min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-border bg-surface/95 px-2 backdrop-blur-sm">
          <button type="button" onClick={onBack} className="flex h-11 shrink-0 items-center gap-1 rounded-md px-2 text-[13px] font-semibold text-primary active:bg-bg">
            <span aria-hidden className="text-[20px] leading-none">‹</span> Back
          </button>
          <div className="min-w-0 flex-1 truncate pr-2 text-right text-[12px] font-semibold text-ink-muted">{title}</div>
        </div>
        <PullToRefreshGuardProvider>
          <PullToRefresh className="w-full px-3 pt-4 pb-[calc(5rem+env(safe-area-inset-bottom))]">
            <StaffRoutes />
          </PullToRefresh>
        </PullToRefreshGuardProvider>
      </main>
    </div>
  );
}
