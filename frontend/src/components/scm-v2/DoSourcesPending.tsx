import { coveragePlaceholder, type CoverageState } from "../coverage-state";

/** In place of a delivery order line's Source PO or Rack until it is worked out; nothing once it is. */
export function DoSourcesPending({ state, onRetry }: { state: CoverageState; onRetry: () => void }) {
  const tag = coveragePlaceholder(state);
  if (!tag) return null;
  return (
    <span className="inline-flex items-center gap-1.5">
      {tag}
      {state === "unavailable" && (
        <button type="button" onClick={onRetry} className="text-[11px] font-semibold text-accent-ink underline">
          Try again
        </button>
      )}
    </span>
  );
}
