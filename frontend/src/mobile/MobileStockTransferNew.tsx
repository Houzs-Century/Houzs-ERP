import { useMemo, useState } from "react";
import { lineIdentity } from "@2990s/shared";
import { todayMyt } from "../vendor/scm/lib/dates";
import { useWarehouses } from "../vendor/scm/lib/inventory-queries";
import {
  useInventoryBuckets,
  useCreateStockTransfer,
} from "../vendor/scm/lib/stock-queries";
import { useNotify } from "../vendor/scm/components/NotifyDialog";
import { useConfirm } from "../vendor/scm/components/ConfirmDialog";
import { FreshMount } from "../lib/freshMount";
import { useIdempotencyKey } from "../lib/idempotency";
import { MobileSkuPicker, type PickedSku } from "./MobileSkuPicker";
import { DateField } from "../vendor/scm/components/DateField";
import { variantKeyLabel } from "../vendor/scm/lib/variant-key-label";
import { transferBucketOptions } from "../vendor/scm/lib/transfer-bucket-options";
import { MobileLineRackSelect } from "./MobileLineRackSelect";

/* ------------------------------------------------------------------ *
 * Mobile New Stock Transfer — From -> To (must differ) + date + notes,
 * item lines with a SKU picker + a per-line VARIANT BUCKET picker (the
 * exact stock, with on-hand qty, the transfer moves — owner 2026-07-20).
 * Same shape as desktop StockTransferNew. Reuses the vendored
 * useCreateStockTransfer + useInventoryBuckets; no backend change.
 * ------------------------------------------------------------------ */

type LineDraft = { _key: string; itemCode: string; productName: string; variantKey?: string; qty: number; notes?: string; rackId?: string | null };

const humanizeVariantKey = (k: string): string => variantKeyLabel(k, "(unclassified)");

const UNPICKED = "__UNPICKED__";

// One transfer line. Owns its OWN inventory-bucket query so each line offers only
// its SKU's real variant buckets (with on-hand qty) at the From warehouse — the
// operator moves the exact bucket, keeping stock + MRP accurate (owner 2026-07-20).
function MobileTransferLine({
  line, fromWarehouseId, toWarehouseId, setVariant, setQty, setNotes, setRack, removeLine,
}: {
  line: LineDraft;
  fromWarehouseId: string;
  toWarehouseId: string;
  setRack: (key: string, rackId: string | null) => void;
  setVariant: (key: string, variantKey: string | undefined) => void;
  setQty: (key: string, qty: number) => void;
  setNotes: (key: string, notes: string) => void;
  removeLine: (key: string) => void;
}) {
  const bucketsQ = useInventoryBuckets(line.itemCode || null, fromWarehouseId || null);
  const variantBuckets = useMemo(
    () => transferBucketOptions(bucketsQ.data ?? [], null, line.variantKey),
    [bucketsQ.data, line.variantKey],
  );
  const avail = line.variantKey === undefined || !bucketsQ.data
    ? undefined
    : variantBuckets.find((v) => v.variantKey === line.variantKey)?.qty;
  const over = avail != null && line.qty > avail;

  return (
    <div className="st-line">
      <div className="lh">
        <div>
          <div className="sku">{lineIdentity({ code: line.itemCode, description: line.productName }).primary}</div>
        </div>
        <button className="x" onClick={() => removeLine(line._key)} aria-label="Remove line">×</button>
      </div>
      <select
        className="cal-sel"
        style={{ marginTop: 8, fontSize: 13 }}
        value={line.variantKey === undefined ? UNPICKED : line.variantKey}
        onChange={(e) => setVariant(line._key, e.target.value === UNPICKED ? undefined : e.target.value)}
        disabled={!fromWarehouseId || !line.itemCode}
      >
        <option value={UNPICKED} disabled>
          {!fromWarehouseId ? "Pick source first"
            : bucketsQ.isLoading ? "Loading…"
            : variantBuckets.length === 0 ? "No stock at source"
            : "Pick variant / bucket…"}
        </option>
        {variantBuckets.map((v) => (
          <option key={v.variantKey || "__plain__"} value={v.variantKey}>
            {humanizeVariantKey(v.variantKey)} — {v.qty} avail
          </option>
        ))}
      </select>
      {/* The picked bucket in full: buckets often differ only at the end of the
          label, which the closed select cuts off (owner 2026-10-06). */}
      {line.variantKey !== undefined && (
        <div style={{ marginTop: 4, fontSize: 11, color: "var(--fg-muted)", overflowWrap: "anywhere" }}>
          {humanizeVariantKey(line.variantKey)}
        </div>
      )}
      <div className="qtyrow">
        <div className="stepper">
          <button onClick={() => setQty(line._key, line.qty - 1)} aria-label="Decrease">−</button>
          <span className="q tnum">{line.qty}</span>
          <button onClick={() => setQty(line._key, line.qty + 1)} aria-label="Increase">+</button>
        </div>
        <span className={`avail${over ? " over" : ""} tnum`}>
          {!fromWarehouseId ? "pick source"
            : line.variantKey === undefined ? "pick bucket"
            : avail == null ? "avail —"
            : `avail ${avail}`}
        </span>
      </div>
      <MobileLineRackSelect
        warehouseId={toWarehouseId || null}
        value={line.rackId ?? null}
        onChange={(rackId) => setRack(line._key, rackId)}
        ariaLabel={`Rack at the destination for ${line.itemCode}`}
      />
      <input
        className="cal-sel"
        style={{ marginTop: 8, fontSize: 13 }}
        value={line.notes ?? ""}
        onChange={(e) => setNotes(line._key, e.target.value)}
        placeholder="Remarks (optional) — shown as Description 2"
      />
    </div>
  );
}

let seq = 0;
const newKey = () => `l${seq++}`;

type MobileStockTransferNewProps = {
  onBack: () => void;
  onCreated?: () => void;
};

export function MobileStockTransferNew(props: MobileStockTransferNewProps) {
  return <FreshMount>{(startNew) => <MobileStockTransferForm {...props} onStartNew={startNew} />}</FreshMount>;
}

function MobileStockTransferForm({
  onBack,
  onCreated,
  onStartNew,
}: MobileStockTransferNewProps & { onStartNew: () => void }) {
  const notify = useNotify();
  const confirm = useConfirm();
  const create = useCreateStockTransfer();
  const idemKey = useIdempotencyKey();
  const warehouses = useWarehouses();

  const [fromWarehouseId, setFromWarehouseId] = useState("");
  const [toWarehouseId, setToWarehouseId] = useState("");
  const [transferDate, setTransferDate] = useState(() => todayMyt());
  const [notes, setNotes] = useState("");
  const [needsDelivery, setNeedsDelivery] = useState<boolean | null>(null);
  const [lines, setLines] = useState<LineDraft[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);


  const whList = warehouses.data ?? [];
  const sameWarehouse = Boolean(fromWarehouseId && toWarehouseId && fromWarehouseId === toWarehouseId);
  const validLines = lines.filter((l) => l.itemCode.trim() && l.qty > 0 && l.variantKey !== undefined);
  const needsBucket = lines.some((l) => l.itemCode.trim() && l.qty > 0 && l.variantKey === undefined);
  const canCreate =
    !!fromWarehouseId && !!toWarehouseId && !sameWarehouse && !!transferDate && needsDelivery !== null &&
    validLines.length > 0 && !needsBucket && !create.isPending;

  const addSku = (sku: PickedSku) => {
    setPickerOpen(false);
    setLines((prev) => [...prev, { _key: newKey(), itemCode: sku.itemCode, productName: sku.name, qty: 1 }]);
  };
  const setVariant = (key: string, variantKey: string | undefined) =>
    setLines((prev) => prev.map((l) => (l._key === key ? { ...l, variantKey } : l)));
  const setQty = (key: string, qty: number) =>
    setLines((prev) => prev.map((l) => (l._key === key ? { ...l, qty: Math.max(1, qty) } : l)));
  const setLineNotes = (key: string, notes: string) =>
    setLines((prev) => prev.map((l) => (l._key === key ? { ...l, notes } : l)));
  const setLineRack = (key: string, rackId: string | null) =>
    setLines((prev) => prev.map((l) => (l._key === key ? { ...l, rackId } : l)));
  const removeLine = (key: string) => setLines((prev) => prev.filter((l) => l._key !== key));

  const submit = () => {
    if (!canCreate) return;
    create.mutate(
      {
        idempotencyKey: idemKey,
        needsDelivery,
        fromWarehouseId,
        toWarehouseId,
        transferDate,
        notes: notes.trim() || undefined,
        items: validLines.map((l) => ({ itemCode: l.itemCode, productName: l.productName, variantKey: l.variantKey, qty: l.qty, notes: l.notes?.trim() || undefined, rackId: l.rackId ?? null })),
      },
      {
        onSuccess: (r) => {
          void (async () => {
            const another = await confirm({
              title: `Stock transfer ${r.transferNo} created`,
              body: "The stock has moved. Start another transfer?",
              confirmLabel: "New stock transfer",
              cancelLabel: "Done",
            });
            if (another) onStartNew();
            else if (onCreated) onCreated();
            else onBack();
          })();
        },
        onError: (e) =>
          void notify({ title: e instanceof Error ? e.message : "Couldn't create the transfer.", tone: "error" }),
      },
    );
  };

  return (
    <div className="hz-m" style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--app-bg)" }}>
      <header className="hdr">
        <div className="hdr-row">
          <button className="back" onClick={onBack}><span className="chev">‹</span> Back</button>
          <span className="eyebrow">Warehouse · Move stock</span>
        </div>
        <div className="hdr-row" style={{ marginTop: 2 }}>
          <div className="scr-title">New Stock Transfer</div>
        </div>
      </header>

      <div className="hz-scroll" style={{ flex: 1, overflowY: "auto", padding: 14, paddingBottom: 40, display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="st-whrow">
          <div className="st-fld">
            <span className="st-fl">From</span>
            <select className="cal-sel" value={fromWarehouseId} onChange={(e) => { setFromWarehouseId(e.target.value); setLines((prev) => prev.map((l) => ({ ...l, variantKey: undefined }))); }}>
              <option value="">Select…</option>
              {whList.map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}
            </select>
          </div>
          <div className="st-arrow">→</div>
          <div className="st-fld">
            <span className="st-fl">To</span>
            <select className="cal-sel" value={toWarehouseId} onChange={(e) => { setToWarehouseId(e.target.value); setLines((prev) => prev.map((l) => ({ ...l, rackId: null }))); }}>
              <option value="">Select…</option>
              {whList.map((w) => <option key={w.id} value={w.id}>{w.code}</option>)}
            </select>
          </div>
        </div>
        {sameWarehouse && <div className="st-warn">From and To must be different warehouses.</div>}

        <div className="st-whrow">
          <div className="st-fld">
            <span className="st-fl">Date</span>
            <DateField fullWidth className="cal-sel" value={transferDate} onChange={(iso) => setTransferDate(iso)}/>
          </div>
          <div className="st-fld">
            <span className="st-fl">Notes</span>
            <input className="cal-sel" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </div>
        </div>

        <div className="st-fld">
          <span className="st-fl">Needs lorry *</span>
          <select
            className="cal-sel"
            aria-label="Needs lorry"
            value={needsDelivery === null ? "" : needsDelivery ? "yes" : "no"}
            onChange={(e) => setNeedsDelivery(e.target.value === "" ? null : e.target.value === "yes")}
          >
            <option value="">Choose...</option>
            <option value="yes">Yes - Logistic arranges a lorry</option>
            <option value="no">No - no lorry needed</option>
          </select>
        </div>

        <div className="sc-sl"><span className="t">Items</span><span className="ln" /></div>
        {lines.map((l) => (
          <MobileTransferLine
            key={l._key}
            line={l}
            fromWarehouseId={fromWarehouseId}
            toWarehouseId={toWarehouseId}
            setRack={setLineRack}
            setVariant={setVariant}
            setQty={setQty}
            setNotes={setLineNotes}
            removeLine={removeLine}
          />
        ))}

        {needsBucket && (
          <div className="st-warn">
            Pick the variant bucket on every line — that is the exact stock (fabric / height / special) the transfer moves.
          </div>
        )}

        <button className="st-addln" onClick={() => setPickerOpen(true)}>+ Add item</button>
      </div>

      <div className="actbar">
        <button className="btn" disabled={!canCreate} style={{ opacity: canCreate ? 1 : 0.5 }} onClick={submit}>
          {create.isPending ? "Creating…" : "Create transfer"}
        </button>
      </div>

      {pickerOpen && (
        <MobileSkuPicker serviceOnly={false} onPick={addSku} onClose={() => setPickerOpen(false)} />
      )}
    </div>
  );
}

export default MobileStockTransferNew;
