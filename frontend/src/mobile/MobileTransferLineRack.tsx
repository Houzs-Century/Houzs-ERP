import { useUpdateStockTransferNotes } from "../vendor/scm/lib/stock-queries";
import { MobileLineRackSelect } from "./MobileLineRackSelect";

type Row = Record<string, unknown>;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const rackOf = (l: Row): string | null => (typeof l.rack_id === "string" && l.rack_id ? l.rack_id : null);

/** The rack at the destination of one stock-transfer line, on the phone's
 *  transfer detail; renders nothing for any other module. On a POSTED transfer
 *  a pick saves at once through the same PATCH the desktop Save uses, sending
 *  every line unchanged but this one's rack, so no stock or cost moves. */
export function MobileTransferLineRack({ moduleKey, header, line, lines, onSaved }: {
  moduleKey: string;
  header: Row | null;
  line: Row;
  lines: ReadonlyArray<Row>;
  onSaved: () => void;
}) {
  const save = useUpdateStockTransferNotes();
  if (moduleKey !== "stock-transfers" || !header) return null;
  const posted = str(header.status).toUpperCase() === "POSTED";
  const label = str(line.rack_label) || "No rack";
  const pick = (rackId: string | null) => {
    if (rackId === rackOf(line)) return;
    save.mutate({
      id: str(header.id),
      items: lines.map((l) => ({
        itemCode: str(l.item_code),
        productName: str(l.product_name) || undefined,
        variantKey: str(l.variant_key),
        qty: Number(l.qty),
        notes: str(l.notes) || undefined,
        rackId: l.id === line.id ? rackId : rackOf(l),
      })),
    }, { onSuccess: onSaved });
  };
  return (
    <div style={{ marginTop: 6, fontSize: 11.5, color: "var(--hz-c-ink-soft)" }}>
      <div>Rack at destination: {label}</div>
      {posted && (
        <MobileLineRackSelect
          warehouseId={str(header.to_warehouse_id) || null}
          value={rackOf(line)}
          onChange={pick}
          ariaLabel={`Rack at the destination for ${str(line.item_code)}`}
        />
      )}
      {save.isPending && <div>Saving{"…"}</div>}
    </div>
  );
}
