import { SearchableSelect } from "./SearchableSelect";
import { useGrnRackOptions } from "../lib/grn-line-rack";

/** The rack a document line's goods go onto, for every stock-in form (owner
 *  2026-12-02: every place goods enter the warehouse can record a rack, so the
 *  DO can bring the rack out). Optional: empty = no rack. Desktop and phone. */
export function LineRackSelect({ warehouseId, value, onChange, ariaLabel, className, disabled = false }: {
  warehouseId: string | null | undefined;
  value: string | null;
  onChange: (rackId: string | null) => void;
  ariaLabel: string;
  className?: string;
  disabled?: boolean;
}) {
  const racksQ = useGrnRackOptions(warehouseId ?? undefined);
  const placeholder = !warehouseId
    ? "Pick the warehouse first"
    : racksQ.isLoading ? "Loading racks…"
    : racksQ.options.length === 0 ? "No racks in this warehouse" : "Rack (optional)";
  return (
    <SearchableSelect
      className={className}
      value={value ?? ""}
      onChange={(v) => onChange(v || null)}
      disabled={disabled || !warehouseId || racksQ.options.length === 0}
      ariaLabel={ariaLabel}
      title={racksQ.options.find((o) => o.value === value)?.label}
      placeholder={placeholder}
      options={[{ value: "", label: "No rack" }, ...racksQ.options]}
      fitMenu
    />
  );
}
