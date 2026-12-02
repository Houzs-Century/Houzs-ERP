import { useGrnRackOptions } from "../vendor/scm/lib/grn-line-rack";

/** Phone twin of LineRackSelect: the rack a stock-in line's goods go onto
 *  (owner 2026-12-02). Same options hook as desktop; optional. */
export function MobileLineRackSelect({ warehouseId, value, onChange, ariaLabel }: {
  warehouseId: string | null | undefined;
  value: string | null;
  onChange: (rackId: string | null) => void;
  ariaLabel: string;
}) {
  const racksQ = useGrnRackOptions(warehouseId ?? undefined);
  return (
    <select
      className="cal-sel"
      style={{ marginTop: 8, fontSize: 13 }}
      aria-label={ariaLabel}
      value={value ?? ""}
      onChange={(e) => onChange(e.target.value || null)}
      disabled={!warehouseId || racksQ.options.length === 0}
    >
      <option value="">
        {!warehouseId ? "Pick the warehouse first"
          : racksQ.isLoading ? "Loading racks…"
          : racksQ.options.length === 0 ? "No racks in this warehouse"
          : "Rack (optional)"}
      </option>
      {racksQ.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}
