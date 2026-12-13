import { bindingChipOf, type BindingKindValue } from "../lib/bindingKind";
import { cn } from "../lib/utils";

/** Dark "PO" chip = hard binding; light "Stock" chip = soft binding. Renders
 *  nothing for a line without a binding. Phone twin: BindingChipMobile. */
export function BindingChip({ kind, bindingRef, className }: { kind: BindingKindValue; bindingRef: string | null | undefined; className?: string }) {
  const chip = bindingChipOf(kind, bindingRef);
  if (!chip) return null;
  return (
    <span
      title={chip.title}
      aria-label={chip.title}
      data-binding-kind={chip.kind}
      className={cn(
        "inline-block rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase tracking-wider",
        chip.kind === "po" ? "bg-ink text-surface" : "border border-border bg-surface-2 text-ink-secondary",
        className,
      )}
    >
      {chip.label}
    </span>
  );
}
