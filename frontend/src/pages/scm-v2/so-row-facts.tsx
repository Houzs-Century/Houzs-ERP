import { getBrandingCompanyCode } from "../../lib/branding";
import { brandingToneForCategory, type BrandTone } from "../../lib/brandingTone";
import { resolveSoLocation, type SoLocationSource } from "../../lib/soLocation";
import { cn } from "../../lib/utils";
import { brandingLabel, isPlaceholderBrandText } from "../../vendor/shared/so-branding-label";
import { salesOrderRefOf, type CustomerRefHeader } from "../../../../shared/src/lib/customer-ref";

type BrandedRow = { branding: string | null; first_item_branding: string | null; first_item_category: string | null };

export const refOf = (r: CustomerRefHeader): string => salesOrderRefOf(r) || "—";

// Branding badge tone. Spec: 2990 SOFA = success (green), AKEMI = neutral,
// BEDFRAME = accent, other brands = warning (amber). brandOf's old `|| "—"`
// dashed every sofa; the one shared rule cannot return blank (owner 2026-08-17).
/* The header wins ONLY when it carries a real brand. The book's free-text
   branding field is often a placeholder — "NONE" on 170 imported orders —
   and a placeholder that out-ranks the derived label printed NONE on a
   TRION bedframe (owner 2026-08-31, HC-SO-013402). isPlaceholderBrandText
   is the shared rule; the mobile twin uses the same one. */
export const brandOf = (r: BrandedRow): string => (isPlaceholderBrandText(r.branding) ? "" : (r.branding ?? "").trim())
  || brandingLabel(r.first_item_category, r.first_item_branding, getBrandingCompanyCode());
export const brandTone = (r: Pick<BrandedRow, "first_item_category">): BrandTone => brandingToneForCategory(r.first_item_category);

export function LocationText({ row, className }: { row: SoLocationSource; className?: string }) {
  const { label, isWarehouse } = resolveSoLocation(row);
  if (!label) return <span className={cn("text-ink-secondary", className)}>—</span>;
  if (isWarehouse)
    return <span className={cn("text-ink-secondary", className)}>{label}</span>;
  return (
    <span
      className={cn("italic text-ink-muted", className)}
      title="Unverified location text from this order's header — no warehouse is set on its lines."
    >
      {label}
    </span>
  );
}
