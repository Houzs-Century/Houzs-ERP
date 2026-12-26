import { Info } from "lucide-react";

/** The small "i" beside a title that opens what a person should know first. */
export function InfoToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-label="What to know about this page"
      aria-expanded={open}
      onClick={onToggle}
      className="relative ml-1.5 inline-flex h-6 w-6 items-center justify-center rounded-full align-middle text-ink-muted before:absolute before:-inset-2.5 before:content-[''] hover:text-accent"
    >
      <Info size={15} aria-hidden />
    </button>
  );
}
