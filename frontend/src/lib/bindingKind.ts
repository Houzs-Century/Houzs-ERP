// Hard vs soft binding of a Sales Order line's stock (owner 2026-12-02): "Hard
// binding is the top rule. Below it, the 2990 rule applies." The server derives
// the kind (backend lib/hard-bound-batch-binding.ts `bindingKindOf`); this is the
// one place a screen turns it into a chip, desktop and mobile alike.

export type BindingKindValue = "po" | "stock" | null | undefined;

export type BindingFields = {
  binding_kind?: BindingKindValue;
  binding_ref?: string | null;
};

export type BindingChip = { kind: "po" | "stock"; label: "PO" | "Stock"; title: string };

/** "PO" = hard binding (lit by its own purchase order); "Stock" = soft binding
 *  (allocated from pooled stock). Null when the line carries no binding. */
export function bindingChipOf(kind: BindingKindValue, ref: string | null | undefined): BindingChip | null {
  if (kind === "po") return { kind, label: "PO", title: ref ? `Own PO ${ref}` : "Own PO" };
  if (kind === "stock") return { kind, label: "Stock", title: ref ? `From stock, batch ${ref}` : "From stock, no batch" };
  return null;
}
