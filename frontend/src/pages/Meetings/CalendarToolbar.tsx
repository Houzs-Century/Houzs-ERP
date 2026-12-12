import { ChevronDown, ChevronLeft, ChevronRight, PanelLeft, Search, SlidersHorizontal, X } from "lucide-react";
import { cn } from "./kit";
import { VIEW_LABELS, startOfDay, type CalView } from "../../lib/meetings";
import { MiniMonth } from "./MeetingsCalendar";
import { BTN, PRI } from "./MeetingsDialogs";

type CalendarToolbarProps = {
  view: CalView;
  anchor: number;
  title: string;
  isPanelOpen: boolean;
  onTogglePanel: () => void;
  onBook: () => void;
  onAnchorChange: (timestamp: number) => void;
  onStep: (direction: number) => void;
  isDatePickerOpen: boolean;
  onDatePickerOpenChange: (isOpen: boolean) => void;
  query: string;
  onQueryChange: (value: string) => void;
  isSearchOpen: boolean;
  onSearchOpenChange: (isOpen: boolean) => void;
  isFilterSheetShown: boolean;
  hasActiveFilters: boolean;
  onOpenFilters: () => void;
  onViewChange: (view: string) => void;
};

const SWITCHER_VIEWS = ["day", "week", "month", "list"] as const satisfies readonly CalView[];

export function CalendarToolbar({ view, anchor, title, isPanelOpen, onTogglePanel, onBook, onAnchorChange, onStep, isDatePickerOpen, onDatePickerOpenChange, query, onQueryChange, isSearchOpen, onSearchOpenChange, isFilterSheetShown, hasActiveFilters, onOpenFilters, onViewChange }: CalendarToolbarProps) {
  return (
    <>
      <div className="relative flex items-center gap-1.5 border-b border-border bg-surface px-3 py-2 sm:px-4">
        <button type="button" aria-label={isPanelOpen ? "Hide panel" : "Show panel"} aria-pressed={isPanelOpen} className="hidden h-9 w-9 flex-none items-center justify-center rounded-lg border border-border text-ink-secondary hover:bg-surface-2 lg:inline-flex" onClick={onTogglePanel}><PanelLeft size={16} /></button>
        {!isPanelOpen && <button type="button" onClick={onBook} className={cn(PRI, "hidden lg:inline-flex")}>+ Book a meeting room</button>}
        <button type="button" className={cn(BTN, "hidden sm:inline-flex sm:h-9")} onClick={() => onAnchorChange(startOfDay(Date.now()))}>Today</button>
        <button type="button" aria-label="Previous" className="inline-flex min-h-11 min-w-11 flex-none items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={() => onStep(-1)}><ChevronLeft size={18} /></button>
        <button type="button" aria-label="Next" className="inline-flex min-h-11 min-w-11 flex-none items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={() => onStep(1)}><ChevronRight size={18} /></button>
        <button type="button" aria-haspopup="dialog" aria-expanded={isDatePickerOpen} aria-label="Pick a date" className="ml-1 flex h-11 min-w-0 flex-1 items-center gap-1 sm:flex-initial rounded-lg px-1 text-[16px] font-medium text-ink hover:bg-surface-2 sm:h-9 sm:text-[18px]" onClick={() => onDatePickerOpenChange(!isDatePickerOpen)}>
          <span className="min-w-0 truncate">{title}</span><ChevronDown size={14} className="flex-none" />
        </button>
        {isDatePickerOpen && (
          <>
            <div className="fixed inset-0 z-[39]" onClick={() => onDatePickerOpenChange(false)} />
            <div className="absolute left-2 top-full z-40 mt-1 w-[280px] rounded-2xl border border-border bg-surface p-3 shadow-xl">
              <MiniMonth anchor={anchor} week={view === "week" || view === "workweek"} onPick={(day) => { onAnchorChange(day); onDatePickerOpenChange(false); }} />
              <button type="button" className={cn(BTN, "mt-2 h-11 w-full justify-center sm:hidden")} onClick={() => { onAnchorChange(startOfDay(Date.now())); onDatePickerOpenChange(false); }}>Today</button>
            </div>
          </>
        )}
        <div className="ml-auto flex flex-none items-center gap-2">
          <label className="relative hidden xl:block"><Search size={15} className="absolute left-3 top-2.5 text-ink-muted" />
            <input aria-label="Search meetings" placeholder="Search meetings" className="h-9 w-44 rounded-full border border-border bg-surface-2 pl-8 pr-3 text-[13px] xl:w-56" value={query} onChange={(event) => onQueryChange(event.target.value)} />
          </label>
          <button type="button" aria-label="Filters" aria-expanded={isFilterSheetShown} className="relative inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2 lg:hidden" onClick={onOpenFilters}>
            <SlidersHorizontal size={18} />
            {hasActiveFilters && <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-primary" aria-hidden="true" />}
          </button>
          <button type="button" aria-label="Search meetings" className="hidden min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2 sm:inline-flex sm:min-h-9 sm:min-w-9 xl:hidden" onClick={() => onSearchOpenChange(true)}><Search size={18} /></button>
          <select aria-label="View" value={view} onChange={(event) => onViewChange(event.target.value)} className="h-11 w-[5.5rem] rounded-full border border-border bg-primary-soft pl-3 pr-1 text-[13px] font-semibold text-primary-ink sm:hidden">
            {SWITCHER_VIEWS.map((v) => <option key={v} value={v}>{VIEW_LABELS[v]}</option>)}
          </select>
          <div className="hidden overflow-hidden rounded-full border border-border sm:flex" role="group" aria-label="View">
            {SWITCHER_VIEWS.map((v) => (
              <button key={v} type="button" onClick={() => onViewChange(v)} className={cn("h-9 px-3 text-[13px] font-medium", view === v ? "bg-primary-soft font-semibold text-primary-ink" : "bg-surface text-ink")}>{VIEW_LABELS[v]}</button>
            ))}
          </div>
        </div>
      </div>
      {isSearchOpen && (
        <div className="flex items-center gap-1.5 border-b border-border bg-surface px-3 py-2 xl:hidden">
          <input autoFocus aria-label="Search meetings" placeholder="Search meetings" className="h-11 min-w-0 flex-1 rounded-full border border-border bg-surface-2 px-4 text-[16px]" value={query} onChange={(event) => onQueryChange(event.target.value)} />
          <button type="button" aria-label="Close search" className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full text-ink-secondary hover:bg-surface-2" onClick={() => { onQueryChange(""); onSearchOpenChange(false); }}><X size={18} /></button>
        </div>
      )}
    </>
  );
}
