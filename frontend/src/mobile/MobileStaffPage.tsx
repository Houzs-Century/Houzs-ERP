import { useState } from "react";
import { pageTable } from "../lib/pageTable";
import { PhoneFrameContext, type FrameHead } from "./phoneFrame";
import { PullToRefresh, PullToRefreshGuardProvider } from "../components/PullToRefresh";

export function MobileStaffPage({ title, onBack }: { title: string; onBack: () => void }) {
  const { StaffRoutes } = pageTable();
  const [head, setHead] = useState<FrameHead | null>(null);
  return (
    <div className="hz-staff-page fixed inset-0 flex flex-col bg-surface pt-[env(safe-area-inset-top)]">
      <main className="paper-grain thin-scroll min-w-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-border bg-surface/95 px-2 backdrop-blur-sm">
          <button type="button" onClick={head?.back ?? onBack} className="flex h-11 shrink-0 items-center gap-1 rounded-md px-2 text-[13px] font-semibold text-primary active:bg-bg">
            <span aria-hidden className="text-[20px] leading-none">‹</span> Back
          </button>
          <h1 className="min-w-0 flex-1 truncate pr-2 font-display text-[15px] font-extrabold text-ink">{head?.title ?? title}</h1>
        </div>
        <PullToRefreshGuardProvider>
          <PullToRefresh className="w-full px-3 pt-4 pb-[calc(5rem+env(safe-area-inset-bottom))]">
            <PhoneFrameContext.Provider value={setHead}>
              <div className="[&_[data-phone-title]]:hidden">
                <StaffRoutes />
              </div>
            </PhoneFrameContext.Provider>
          </PullToRefresh>
        </PullToRefreshGuardProvider>
      </main>
    </div>
  );
}
