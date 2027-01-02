import { useMemo, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { adjustmentReasonLabel, formatVariantKey } from "@2990s/shared";
import { fmtSen } from "../lib/scm";
import { formatDate } from "../lib/utils";
import { warehouseLabel } from "../vendor/scm/lib/warehouse-label";
import {
  useInventoryMovements,
  useInventoryProductBreakdown,
  useInventoryReservations,
  useWarehouses,
  buildStockBreakdown,
  lotAssignedQty,
  lotFreeQty,
  lotIsDeadStock,
  isMakeToOrderCategory,
  type InventoryMovement,
  type InventoryReservation,
} from "../vendor/scm/lib/inventory-queries";
import { signedQty, withRunningBalance } from "../vendor/scm/lib/running-balance";
import { PhoneRetry, readStateOf } from "./PhoneRetry";
import { IconTile, PRIMARY_BUTTON, SheetTitle } from "../components/PlainSheet";


const TYPE_PILL: Record<InventoryMovement["movement_type"], { cls: string; label: (m: InventoryMovement) => string }> = {
  IN: { cls: "in", label: (m) => `IN${m.source_doc_type ? ` · ${m.source_doc_type}` : ""}` },
  OUT: { cls: "out", label: (m) => `OUT${m.source_doc_type ? ` · ${m.source_doc_type}` : ""}` },
  ADJUSTMENT: { cls: "adj", label: () => "ADJ" },
  TRANSFER: { cls: "tr", label: () => "TRANSFER" },
};

function LotCard({ l, consignment, first }: { l: InventoryReservation; consignment: boolean; first: boolean }) {
  const attrs = formatVariantKey(l.variant_key, l.fabric_supplier_code);
  const value = (l.qty_remaining ?? 0) * (l.unit_cost_sen ?? 0);
  // MRP-derived assigned/free split (owner 2026-07-25) — a lot is ASSIGNED iff MRP
  // allocates on-hand stock to an SO; free (un-assigned) OWNED stock is a dead-
  // stock candidate, abnormal for make-to-order (SOFA/BEDFRAME). Null-safe.
  const assigned = lotAssignedQty(l);
  const free = lotFreeQty(l);
  const claims = l.mrp_assigned_to ?? [];
  const mto = l.make_to_order ?? isMakeToOrderCategory(l.category);
  const deadStock = !consignment && lotIsDeadStock(l);
  const statusLabel = assigned > 0 && free > 0
    ? `${assigned} assigned · ${free} free`
    : assigned > 0
      ? `${assigned} assigned`
      : `${free} free`;
  const statusColor = assigned > 0 && free === 0
    ? "var(--green, #2b8a3e)"
    : deadStock && mto
      ? "var(--red, #c0392b)"
      : "var(--amber, #a06a00)";
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 2,
        padding: "8px 2px",
        borderTop: first ? "none" : "1px solid var(--line2)",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 800, color: "var(--ink)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {warehouseLabel({ code: l.warehouse_code, name: l.warehouse_name }) ?? "—"}
          {consignment && (
            <span
              style={{
                marginLeft: 6,
                fontSize: 9,
                fontWeight: 800,
                letterSpacing: 0.3,
                color: "var(--amber, #a06a00)",
                background: "var(--amber-bg, rgba(255,176,32,.16))",
                borderRadius: 4,
                padding: "1px 5px",
                verticalAlign: "middle",
              }}
            >
              CONSIGNMENT
            </span>
          )}
        </span>
        <span className="tnum" style={{ fontSize: 13, fontWeight: 800, color: "var(--ink)", flex: "none" }}>
          {consignment ? "—" : value > 0 ? fmtSen(value) : "—"}
        </span>
      </div>

      {attrs && (
        <span style={{ fontSize: 10.5, fontWeight: 600, color: "var(--mut)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {attrs}
        </span>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 10.5, color: "var(--mut)" }}>
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
          {l.origin_label || l.origin_doc_no || l.source_doc_no || "—"}
          {l.source_po_no ? ` · from ${l.source_po_no}` : ""}
          {(l.origin_via ?? []).length > 0 ? ` · via ${(l.origin_via ?? []).join(", ")}` : ""}
          {l.received_at ? ` · ${formatDate(l.received_at)}` : ""}
        </span>
        <span className="tnum" style={{ flex: "none" }}>
          {l.qty_remaining} · {fmtSen(l.unit_cost_sen)}
        </span>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 10.5 }}>
        <span style={{ fontWeight: 800, color: statusColor, flex: "none" }}>
          {statusLabel}{deadStock && mto ? " · dead" : ""}
        </span>
        <span style={{ color: "var(--mut)", textAlign: "right", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>
          {claims.length === 0
            ? "no order"
            : claims
                .map((x) => `${x.doc_no} ·${x.qty}${x.delivery_date ? ` (${formatDate(x.delivery_date)})` : ""}`)
                .join(", ")}
        </span>
      </div>
    </div>
  );
}

function NotLoaded({ q, text }: { q: Parameters<typeof readStateOf>[0]; text: string }) {
  const read = readStateOf(q);
  return (
    <div style={{ textAlign: "center", color: "var(--mut2)", fontSize: 12, padding: "20px 0" }}>
      {read.loading ? "Loading…" : <PhoneRetry text={text} retrying={read.retrying} onRetry={() => void q.refetch()} />}
    </div>
  );
}

export function MobileStockCard({
  itemCode,
  productName,
  canTransfer,
  onBack,
  onNewTransfer,
}: {
  itemCode: string;
  productName: string | null;
  canTransfer: boolean;
  onBack: () => void;
  onNewTransfer: () => void;
}) {
  const [warehouseId, setWarehouseId] = useState<string | undefined>(undefined);

  const warehousesQ = useWarehouses();
  const reservationsQ = useInventoryReservations({ itemCode, warehouseId });
  const movementsQ = useInventoryMovements({ itemCode, warehouseId });
  const balances = useInventoryProductBreakdown(itemCode).data?.balances;

  const warehouses = warehousesQ.data ?? [];
  const whName = (id: string) => {
    const w = warehouses.find((x) => x.id === id);
    return w ? w.code : "—";
  };
  const selectedWh = warehouseId ? warehouses.find((w) => w.id === warehouseId) ?? null : null;

  const lotsRead = readStateOf(reservationsQ);
  const movesRead = readStateOf(movementsQ);
  const lotsFailed = !reservationsQ.data && !lotsRead.loading;
  const movesFailed = !movementsQ.data && !movesRead.loading;
  const retrying = lotsRead.retrying || movesRead.retrying;
  const retry = () => {
    void reservationsQ.refetch();
    if (movesFailed) void movementsQ.refetch();
  };

  const bd = useMemo(() => buildStockBreakdown(reservationsQ.data), [reservationsQ.data]);

  const rows = useMemo(
    () => withRunningBalance(movementsQ.data ?? [], balances, itemCode, warehouseId ?? null),
    [movementsQ.data, balances, itemCode, warehouseId],
  );

  return (
    <div className="hz-m" style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <button className="back" onClick={onBack}>
            <span className="chev">‹</span> Inventory
          </button>
          <span className="eyebrow">Stock Card · {itemCode}</span>
        </div>
        <div className="hdr-row" style={{ marginTop: 2 }}>
          <div className="scr-title">{productName || itemCode}</div>
        </div>
      </header>

      <div className="hz-scroll" style={{ flex: 1, overflowY: "auto", padding: 14, paddingBottom: 40, display: "flex", flexDirection: "column", gap: 12 }}>
        {lotsFailed ? (
          <div role="alert" className="flex shrink-0 flex-col rounded-2xl border border-border bg-surface p-5">
            <IconTile tone="danger"><TriangleAlert size={28} strokeWidth={1.8} /></IconTile>
            <SheetTitle>Stock did not load</SheetTitle>
            <p className="mt-2 text-[15px] leading-snug text-ink-secondary">The quantity is not known. It is not zero.</p>
            <button type="button" className={`mt-4 ${PRIMARY_BUTTON}`} disabled={retrying} onClick={retry}>
              {retrying ? "Trying again…" : "Try again"}
            </button>
          </div>
        ) : (
        <div className="sc-hero">
          <div className="l">On hand (owned) · {selectedWh ? selectedWh.code : "all warehouses"}</div>
          <div className="v tnum">{reservationsQ.data ? <>{bd.ownedQty} <span className="u">units</span></> : "—"}</div>
          {/* Owner 2026-07-25 — assigned/free split from the ONE MRP engine. Free
              (un-assigned) owned stock is the dead-stock slice. */}
          <div style={{ marginTop: 6, fontSize: 11, fontWeight: 700, opacity: 0.9 }}>
            {reservationsQ.data
              ? <><span className="tnum">{bd.ownedAssignedQty}</span> assigned · <span className="tnum">{bd.ownedFreeQty}</span> free</>
              : "Loading…"}
          </div>
          {bd.consignmentQty > 0 && (
            <div style={{ marginTop: 6, fontSize: 11, fontWeight: 700, opacity: 0.85 }}>
              Consignment (not owned) · <span className="tnum">{bd.consignmentQty}</span> units
            </div>
          )}
          <div
            style={{
              marginTop: 7,
              paddingTop: 7,
              borderTop: "1px solid rgba(255,255,255,.18)",
              fontSize: 11,
              fontWeight: 700,
              opacity: 0.85,
            }}
          >
            Owned value · <span className="tnum">{reservationsQ.data ? fmtSen(bd.ownedValueSen) : "—"}</span>
          </div>
        </div>
        )}

        {warehouses.length > 0 && (
          <div className="chips" style={{ flexShrink: 0 }}>
            <button
              type="button"
              className={`chip${!warehouseId ? " on" : ""}`}
              onClick={() => setWarehouseId(undefined)}
            >
              All warehouses
            </button>
            {warehouses.map((w) => (
              <button
                key={w.id}
                type="button"
                className={`chip${warehouseId === w.id ? " on" : ""}`}
                onClick={() => setWarehouseId(w.id)}
              >
                {w.code}
              </button>
            ))}
          </div>
        )}

        {!lotsFailed && (
          <>
        <div className="sc-sl"><span className="t">Stock lots · oldest first</span><span className="ln" /></div>
        {!reservationsQ.data ? (
          <div style={{ textAlign: "center", color: "var(--mut2)", fontSize: 12, padding: "20px 0" }}>Loading…</div>
        ) : bd.ownedLots.length === 0 && bd.consignmentLots.length === 0 ? (
          <div className="empty"><div className="empty-t">No open lots for this SKU.</div></div>
        ) : (
          <>
            {bd.ownedLots.length > 0 && (
              <div className="card" style={{ padding: "3px 12px" }}>
                {bd.ownedLots.map((l, i) => (
                  <LotCard key={l.id ?? `own|${l.warehouse_id}|${l.variant_key}|${l.batch_no ?? ""}|${i}`} l={l} consignment={false} first={i === 0} />
                ))}
              </div>
            )}
            {bd.consignmentLots.length > 0 && (
              <>
                <div className="sc-sl"><span className="t">Consignment · not owned, excluded from value</span><span className="ln" /></div>
                <div className="card" style={{ padding: "3px 12px" }}>
                  {bd.consignmentLots.map((l, i) => (
                    <LotCard key={l.id ?? `con|${l.warehouse_id}|${l.variant_key}|${l.batch_no ?? ""}|${i}`} l={l} consignment first={i === 0} />
                  ))}
                </div>
              </>
            )}
          </>
        )}
          </>
        )}

        {!(lotsFailed && movesFailed) && (
          <>
        <div className="sc-sl"><span className="t">Movements{warehouseId ? " · filtered" : ""}</span><span className="ln" /></div>
        {!movementsQ.data ? (
          <NotLoaded q={movementsQ} text="Couldn't load the movements." />
        ) : rows.length === 0 ? (
          <div className="empty"><div className="empty-t">No movements yet.</div></div>
        ) : (
          <div className="card" style={{ padding: "4px 13px" }}>
            {rows.map((m) => {
              const pill = TYPE_PILL[m.movement_type];
              const sq = signedQty(m);
              return (
                <div key={m.id} className="sc-mv">
                  <span className={`sc-mp ${pill.cls}`}>{pill.label(m)}</span>
                  <div className="md">
                    <div className="dt tnum">{formatDate(m.created_at)}</div>
                    <div className="rf">
                      {m.source_doc_no ||
                        (m.reason_code ? adjustmentReasonLabel(m.reason_code) : "") ||
                        m.notes ||
                        "—"}
                    </div>
                    <div className="rf">
                      {whName(m.warehouse_id)}
                      {m.unit_cost_sen != null && m.unit_cost_sen > 0 ? ` · ${fmtSen(m.unit_cost_sen)}` : ""}
                    </div>
                  </div>
                  <span className={`sc-mq tnum${sq < 0 ? " neg" : ""}`}>{sq > 0 ? `+${sq}` : sq}</span>
                  <span className="sc-mb tnum">{m.runningBalance ?? "—"}</span>
                </div>
              );
            })}
          </div>
        )}
          </>
        )}
      </div>

      {canTransfer && (
        <div className="actbar">
          <button className="btn" onClick={onNewTransfer}>New stock transfer</button>
        </div>
      )}
    </div>
  );
}

export default MobileStockCard;
