import type { LineWhereNow } from "../../vendor/scm/lib/flow-queries";
import { cn } from "../../lib/utils";
import { coveragePlaceholder, type CoverageState } from "../coverage-state";

/** One chip of a PO line with no allocation slices: where its goods are now. */
export type WhereNowChip = { label: string; qty: number | null; title: string; tone: "held" | "stock" };

/** Pure: the chips for a slice-less PO line (owner 2026-12-01 — never the
 *  order it was bought for once that order is dead or the goods went elsewhere).
 *  SOs holding the goods first; otherwise STOCK at each warehouse the batch sits
 *  in; otherwise plain STOCK for the whole line. `null` = still loading. */
export function whereNowChips(where: LineWhereNow, lineQty: number): WhereNowChip[] | null {
  if (!where) return null;
  if (where.sos.length > 0) {
    return where.sos.map((a) => ({
      label: a.soDocNo,
      qty: a.qty ?? null,
      tone: "held" as const,
      title: a.source === "delivered"
        ? `This line's goods shipped against ${a.soDocNo}`
        : a.source === "reserved"
          ? `This line's goods are on the shelf, held for ${a.soDocNo}`
          : `This line's goods still to come are assigned to ${a.soDocNo}`,
    }));
  }
  if (where.shelf.length > 0) {
    return where.shelf.map((s) => ({
      label: `STOCK (${s.warehouse})`,
      qty: s.qty,
      tone: "stock" as const,
      title: `${s.qty} of this line's goods are free stock in ${s.warehouse} - no order holds them`,
    }));
  }
  return [{ label: "STOCK", qty: lineQty, tone: "stock", title: "No order holds this line's goods" }];
}

export function PoLineWhereNowChip({ where, lineQty, coverage }: { where: LineWhereNow; lineQty: number; coverage: CoverageState }) {
  const placeholder = coveragePlaceholder(coverage);
  if (placeholder) return placeholder;
  const chips = whereNowChips(where, lineQty);
  if (!chips) return coveragePlaceholder("loading");
  return (
    <>
      {chips.map((ch) => (
        <span
          key={ch.label}
          title={ch.title}
          className={cn(
            "rounded border px-1.5 py-0.5 font-mono text-[10.5px]",
            ch.tone === "held"
              ? "border-border-subtle bg-surface-2 font-semibold text-accent-ink"
              : "border-dashed border-border text-ink-secondary",
          )}
        >
          {ch.label}
          {ch.qty != null && <span className="text-ink-muted">{` (qty ${ch.qty})`}</span>}
        </span>
      ))}
    </>
  );
}
