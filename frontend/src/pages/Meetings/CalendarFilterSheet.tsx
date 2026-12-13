import type { ReactNode } from "react";
import { X } from "lucide-react";

type CalendarFilterSheetProps = {
  isShown: boolean;
  onClose: () => void;
  query: string;
  onQueryChange: (value: string) => void;
  children: ReactNode;
};

export function CalendarFilterSheet({ isShown, onClose, query, onQueryChange, children }: CalendarFilterSheetProps) {
  if (!isShown) return null;
  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/40 animate-[sheet-fade-in_200ms_ease-out] motion-reduce:animate-none lg:hidden" onClick={onClose} />
      <aside role="dialog" aria-label="Calendar filters"
        className="fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col gap-3.5 overflow-auto overscroll-contain rounded-t-2xl bg-surface p-4 pt-2 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-2xl animate-[sheet-in_220ms_cubic-bezier(0.2,0,0,1)] motion-reduce:animate-none lg:!hidden">
        <div className="-mx-4 flex flex-col px-4">
          <span className="mx-auto mb-1 h-1 w-10 rounded-full bg-border" aria-hidden="true" />
          <div className="flex items-center justify-between">
            <h2 className="text-[16px] font-semibold text-ink">Filters</h2>
            <button type="button" aria-label="Close filters" className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={onClose}><X size={20} /></button>
          </div>
        </div>
        <input aria-label="Search meetings" placeholder="Search meetings" className="h-11 w-full flex-none rounded-full border border-border bg-surface-2 px-4 text-[16px] sm:hidden" value={query} onChange={(event) => onQueryChange(event.target.value)} />
        {children}
      </aside>
    </>
  );
}
